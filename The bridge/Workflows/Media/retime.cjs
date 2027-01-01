'use strict';
// Derive one local shot. No Adobe control, media replacement or shell command.
const fs=require('node:fs'),path=require('node:path');
const {promisify}=require('node:util'),exec=promisify(require('node:child_process').execFile);
const root=path.resolve(__dirname,'../../..');
const use=require('node:module').createRequire(path.join(root,'The bridge/shared/cli.cjs'));
const policy=use('./policy.cjs'),{topology}=use('../Pr/src/media.cjs'),{hash}=use('../Pr/src/store.cjs');
const {sha,tools,timestamps}=require('./proxy.cjs');
const SR=48000;
const num=x=>x.toFixed(12).replace(/\.?0+$/,'')||'0';
const valid=(v,code)=>{if(!v)throw Error(code)};
const finite=x=>typeof x==='number'&&Number.isFinite(x);
const close=(a,b,epsilon)=>Math.abs(a-b)<=epsilon;
const localInput=['-protocol_whitelist','file','-format_whitelist','mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,avi,mxf,mpegts'];
async function probe(fp,file){
 const {stdout}=await exec(fp,['-v','error',...localInput,'-show_streams','-show_format','-of','json',file],
  {windowsHide:true,timeout:60000,maxBuffer:2**20});
 return JSON.parse(stdout);
}
function rate(value){
 valid(typeof value==='string'&&/^[1-9][0-9]{0,5}(\/[1-9][0-9]{0,5})?$/.test(value),'INVALID_FRAME_RATE');
 const [a,b=1]=value.split('/').map(Number);
 valid(a/b>=1&&a/b<=240,'INVALID_FRAME_RATE');
 return {n:a,d:b,hz:a/b,ratio:a+'/'+b};
}
function settings(p,data){
 const {video:[v],tracks,layouts}=topology(data);
 valid(v&&v.width>0&&v.width%2===0&&v.height>0&&v.height%2===0,'EVEN_VIDEO_REQUIRED');
 valid(!v.side_data_list?.some(d=>d.rotation)&&(!v.field_order||['progressive','unknown'].includes(v.field_order)),'UPRIGHT_PROGRESSIVE_VIDEO_REQUIRED');
 valid(!['smpte2084','arib-std-b67'].includes(v.color_transfer)&&!/^(yuva|rgba|argb|abgr|bgra|gbrap)/.test(v.pix_fmt||''),'SDR_OPAQUE_VIDEO_REQUIRED');
 valid(tracks.every((a,i)=>['mono','stereo','5.1','5.1(side)'].includes(layouts[i])),'UNSUPPORTED_AUDIO_LAYOUT');
 const duration=Number(v.duration||data.format.duration);
 const start=p.startSeconds??0,hold=p.kind==='hold',ramp=p.kind==='ramp',reverse=p.kind==='reverse';
 valid(['speed','reverse','ramp','hold'].includes(p.kind),'UNKNOWN_RETIME_KIND');
 valid(finite(duration)&&finite(start)&&start>=0&&start<duration,'SOURCE_RANGE_REQUIRED');
 valid(!hold||['endSeconds','rate','endRate','preservePitch'].every(k=>p[k]===undefined),'HOLD_ACCEPTS_START_AND_DURATION');
 valid(hold||p.holdSeconds===undefined,'UNEXPECTED_HOLD');
 valid(ramp||p.endRate===undefined,'UNEXPECTED_END_RATE');
 valid(p.preservePitch===undefined||typeof p.preservePitch==='boolean','INVALID_PITCH_OPTION');
 const fps=rate(p.fps??v.avg_frame_rate),end=hold?Math.min(duration,start+1):p.endSeconds??duration;
 valid(finite(end)&&end>start&&end<=duration+1e-6,'INVALID_SOURCE_RANGE');
 const r0=hold?1:p.rate??(reverse?1:undefined),r1=ramp?p.endRate:r0;
 valid([r0,r1].every(r=>finite(r)&&r>=0.125&&r<=8),'RATE_OUT_OF_RANGE');
 valid(!ramp||Math.abs(r0-r1)>1e-6,'RAMP_REQUIRES_DIFFERENT_RATES');
 const span=end-start,out=hold?p.holdSeconds:2*span/(r0+r1);
 valid(finite(out)&&out>0&&out<=86400,'INVALID_OUTPUT_DURATION');
 const frames=Math.round(out*fps.hz);
 valid(frames>=1,'LESS_THAN_ONE_FRAME');
 const seconds=frames/fps.hz,samples=Math.round(seconds*SR);
 const correction=hold?1:out/seconds;
 const speed=r0*correction,terminal=r1*correction;
 valid([speed,terminal].every(n=>n>=.01&&n<=100),'RANGE_TOO_SHORT_FOR_RATE');
 const frameRate=Number(v.r_frame_rate?.split('/')[0])/Number(v.r_frame_rate?.split('/')[1]);
 valid(!reverse||finite(frameRate)&&frameRate>=1&&frameRate<=240,'REVERSE_REQUIRES_KNOWN_RATE');
 // Bound the decoded video held by FFmpeg's reverse filter. Long ranges
 // become independent backwards chunks rather than one unbounded frame cache.
 const parts=reverse?Math.max(1,Math.ceil(v.width*v.height*4*frameRate*span/(384*1024*1024))):1;
 valid(parts<=frames,'REVERSE_RANGE_TOO_SHORT');
 const audioBytes=tracks.reduce((a,t)=>a+t.channels,0)*SR*span*4;
 valid(!reverse||audioBytes<=512*1024*1024,'SPLIT_REVERSE_AUDIO_RANGE');
 const delay=Number(v.start_time||0)-Number(data.format.start_time||0);
 valid(!tracks.length||Math.abs(delay)<=1/fps.hz,'NONZERO_VIDEO_ORIGIN');
 return {kind:p.kind,start,end,span,fps,frames,seconds,samples,width:v.width,height:v.height,layouts,
  speed,terminal,parts,reverse,hold,ramp,preservePitch:p.preservePitch!==false};
}
function videoGraph(s,frames=s.frames){
 const base='[0:V:0]settb=AVTB,setpts=PTS-STARTPTS,';
 const finish='settb='+s.fps.d+'/'+s.fps.n+',setpts=N[v]';
 if(s.hold)return base+'trim=end_frame=1,tpad=stop_mode=clone:stop='+(frames-1)+','+finish;
 // Constant acceleration in output time. Invert source(t) = v0*t + a*t^2/2.
 const v=num(s.speed),a=num((s.terminal-s.speed)/s.seconds);
 const expr=s.ramp?'2*T/(sqrt(max(0,'+v+'*'+v+'+2*('+a+')*T))+'+v+')/TB':'PTS/'+v;
 return base+(s.reverse?'reverse,':'')+"setpts='"+expr+"',fps=fps="+s.fps.ratio+
  ':start_time=0:round=near:eof_action=pass,tpad=stop_mode=clone:stop='+Math.ceil(s.fps.hz)+
  ',trim=end_frame='+frames+','+finish;
}
function audioGraph(s,index){
 const key='sk'+index;
 const done='atrim=end_sample='+s.samples+',asetpts=N/SR/TB[a'+index+']';
 if(s.hold)return 'anullsrc=r='+SR+':cl='+s.layouts[index]+','+done;
 const source='[0:a:'+index+']aresample='+SR+':async=1:first_pts=0,atrim=end_sample='+Math.round(s.span*SR)+
  ','+(s.reverse?'areverse,':'')+'asetpts=N/SR/TB,';
 let filter='';
 if(s.ramp||!close(s.speed,1,1e-8)){
  const tempoAt=u=>Math.sqrt(s.speed**2+(s.terminal**2-s.speed**2)*u);
  if(s.ramp){
   const count=Math.min(5000,Math.max(2,Math.ceil(s.span/.02)));
   const changes=[];
   for(let i=1;i<count;i++){
    const tempo=num(tempoAt((i+.5)/count));
    changes.push(num(i*s.span/count)+' rubberband@'+key+' tempo '+tempo+
     (s.preservePitch?'':', rubberband@'+key+' pitch '+tempo));
   }
   filter+="asetnsamples=n=480:p=0,asendcmd=c='"+changes.join(';')+"',";
  }
  filter+='rubberband@'+key+'=channels=together:tempo='+num(s.speed)+':pitch='+num(s.preservePitch?1:s.speed)+',';
 }
 return source+filter+'apad=whole_len='+s.samples+','+done;
}
const videoCodec=['-c:v','prores_ks','-profile:v','2','-threads:v','3','-pix_fmt','yuv422p10le','-fps_mode','passthrough','-enc_time_base','filter'];
async function ffmpeg(ff,args,cwd){
 await exec(ff,['-v','error','-xerror','-nostdin','-n','-filter_complex_threads','2',...args],
  {windowsHide:true,maxBuffer:262144,cwd});
}
const input=(src,start,span)=>['-threads','2',...localInput,'-ss',num(start),'-t',num(span),'-i',src];
async function render(ff,s,src,work){
 const parts=[];
 if(s.parts>1){
  for(let i=0;i<s.parts;i++){
   const a=Math.round(i*s.frames/s.parts),b=Math.round((i+1)*s.frames/s.parts);
   const name='part-'+i+'.mov',t=s.end-b*s.span/s.frames;
   await ffmpeg(ff,[...input(src,Math.max(s.start,t),(b-a)*s.span/s.frames),'-filter_complex',videoGraph(s,b-a),
    '-map','[v]','-an',...videoCodec,'-video_track_timescale',String(s.fps.n),name],work);
   parts.push('file '+name+'\nduration '+num((b-a)/s.fps.hz));
  }
  fs.writeFileSync(path.join(work,'parts.ffconcat'),'ffconcat version 1.0\n'+parts.join('\n')+'\n',{flag:'wx'});
 }
 const graph=s.parts===1?[videoGraph(s)]:[];
 const audio=[];
 for(let i=0;i<s.layouts.length;i++){
  graph.push(audioGraph(s,i));audio.push('-map','[a'+i+']');
 }
 if(graph.length)fs.writeFileSync(path.join(work,'filters.txt'),graph.join(';\n'),{flag:'wx'});
 const args=[...input(src,s.start,s.span),...(parts.length?['-f','concat','-safe','1','-i','parts.ffconcat']:[]),
  ...(graph.length?['-/filter_complex','filters.txt']:[]),'-map',parts.length?'1:v:0':'[v]',...audio,
  '-map_metadata','-1','-map_chapters','-1',...(parts.length?['-c:v','copy']:videoCodec),
  '-video_track_timescale',String(s.fps.n),'-c:a','pcm_s24le','-ar',String(SR),'render.mov'];
 await ffmpeg(ff,args,work);
}
async function verify(ff,fp,s,file){
 const data=await probe(fp,file),{video:[v],tracks,layouts}=topology(data);
 valid(v&&v.codec_name==='prores'&&v.width===s.width&&v.height===s.height,'VIDEO_FORMAT_MISMATCH');
 valid(+v.nb_frames===s.frames&&close(+v.duration,s.seconds,.000002)&&close(+v.start_time,0,.000002)&&
  close(rate(v.avg_frame_rate).hz,s.fps.hz,.00001),'VIDEO_TIMING_MISMATCH');
 valid(tracks.length===s.layouts.length&&layouts.every((name,i)=>name===s.layouts[i]),'AUDIO_LAYOUT_MISMATCH');
 for(const a of tracks)valid(a.codec_name==='pcm_s24le'&&+a.sample_rate===SR&&+a.duration_ts===s.samples&&
   a.time_base==='1/'+SR&&close(+a.start_time,0,.000002),'AUDIO_TIMING_MISMATCH');
 const pts=await timestamps(fp,file);
 valid(!pts.variable&&pts.frames===s.frames&&pts.firstUs===0&&
  close(pts.lastUs,(s.frames-1)*1e6/s.fps.hz,1),'VIDEO_TIMESTAMPS_MISMATCH');
 if(tracks.length)await ffmpeg(ff,['-threads','2','-i',file,'-map','0:a','-f','null','-'],path.dirname(file));
 return pts;
}
function unused(file){
 try{fs.lstatSync(file);return false;}catch(e){if(e.code==='ENOENT')return true;throw e;}
}
async function run(p,{box=root,executables}={}){
 valid(p&&typeof p==='object'&&!Array.isArray(p)&&['preview','create'].includes(p.mode),'MODE_REQUIRED');
 for(const k of Object.keys(p))valid(['mode','confirm','kind','sourcePath','outputPath','rate','endRate','startSeconds','endSeconds',
  'holdSeconds','fps','preservePitch'].includes(k),'UNRECOGNIZED_FIELD');
 const src=policy.allowed(p.sourcePath,'read'),dest=policy.allowed(p.outputPath,'export',true);
 valid(path.relative(src,p.sourcePath)===''&&path.relative(dest,p.outputPath)===''&&
  fs.lstatSync(src).isFile()&&path.relative(src,dest)!==''&&/\.mov$/i.test(dest),'NEW_PHYSICAL_MOV_REQUIRED');
 valid(/\.(mov|mp4|m4v|mxf|mkv|webm|avi|m2ts|mts)$/i.test(src),'LOCAL_VIDEO_REQUIRED');
 const [ff,fp]=executables||tools(box);
 const s=settings(p,await probe(fp,src)),sourceHash=await sha(src);
 const planSha256=hash({schema:1,sourcePath:src,sourceHash,outputPath:dest,settings:s});
 const receipt=dest+'.sk-retime.json';
 const summary={planSha256,sourceHash,kind:s.kind,outputPath:dest,startSeconds:s.start,
  ...s.hold?{}:{endSeconds:s.end,rate:s.speed,...s.ramp?{endRate:s.terminal}:{}},
  seconds:s.seconds,frames:s.frames,fps:s.fps.ratio,
  audio:!s.layouts.length?'none':s.hold?'silence':s.reverse?'reversed':'forward',preservePitch:s.preservePitch,samplesPerTrack:s.samples,
  channels:s.layouts,parts:s.parts};
 if(p.mode==='create')valid(p.confirm===planSha256,'RETIME_PLAN_CHANGED');
 if(!unused(dest)||!unused(receipt)){
  valid(!unused(dest)&&!unused(receipt)&&fs.lstatSync(dest).isFile()&&fs.lstatSync(receipt).isFile()&&fs.statSync(receipt).size<=65536,
   'OUTPUT_EXISTS');
  const previous=JSON.parse(fs.readFileSync(receipt,'utf8'));
  valid(previous.planSha256===planSha256&&previous.outputHash===await sha(dest),'OUTPUT_EXISTS');
  return {status:'success',...summary,outputHash:previous.outputHash,reused:true};
 }
 if(p.mode==='preview')return {status:'success',...summary,preview:true};
 const work=fs.mkdtempSync(path.join(path.dirname(dest),'.sk-retime-'));
 const partial=path.join(work,'render.mov');
 try{
  await render(ff,s,src,work);
  const pts=await verify(ff,fp,s,partial);
  const outputHash=await sha(partial);
  valid(await sha(src)===sourceHash,'SOURCE_CHANGED');
  valid(unused(dest)&&unused(receipt),'OUTPUT_EXISTS');
  try{fs.linkSync(partial,dest);}
  catch(e){
   if(!['EPERM','EACCES','ENOTSUP','EXDEV'].includes(e.code))throw e;
   fs.copyFileSync(partial,dest,fs.constants.COPYFILE_EXCL);
  }
  valid(await sha(dest)===outputHash,'PUBLISHED_MEDIA_CHANGED');
  const result={status:'success',...summary,outputHash,ptsSha256:pts.ptsSha256,verified:true};
  fs.writeFileSync(receipt,JSON.stringify(result)+'\n',{flag:'wx'});
  return result;
 }finally{
  valid(path.dirname(work)===path.dirname(dest)&&path.relative(fs.realpathSync.native(work),work)==='','INVALID_WORK_FOLDER');
  for(const name of fs.readdirSync(work))if(/^(?:part-\d+\.mov|render\.mov|filters\.txt|parts\.ffconcat)$/.test(name))fs.unlinkSync(path.join(work,name));
  fs.rmdirSync(work);
 }
}
module.exports={run,settings,videoGraph,audioGraph,verify,render};
if(require.main===module)Promise.resolve().then(()=>{
 valid(process.argv.length===3,'PLAN_REQUIRED');
 const file=policy.allowed(path.resolve(process.argv[2]),'read');
 valid(/\.json$/i.test(file)&&fs.statSync(file).size<=65536,'INVALID_PLAN_FILE');
 return run(JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,'')));
}).then(v=>console.log(JSON.stringify(v))).catch(e=>{
 console.log(JSON.stringify({status:'error',code:/^[A-Z_0-9]+$/.test(e.message)?e.message:e.code||'RETIME_FAILED'}));
 process.exitCode=1;
});
