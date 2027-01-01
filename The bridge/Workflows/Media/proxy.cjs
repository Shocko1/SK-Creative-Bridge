'use strict';
// Local-only proxy builder. Creating a file is independent of changing a master.
const path=require('node:path'),fs=require('node:fs'),crypto=require('node:crypto');
const {spawn,execFile}=require('node:child_process'),{promisify}=require('node:util');
const root=path.resolve(__dirname,'../../..'),use=require('node:module').createRequire(path.join(root,'The bridge/shared/cli.cjs'));
const policy=use('./policy.cjs'),{probeFile,topology}=use('../Pr/src/media.cjs');
function ensure(v,k){if(!v)throw Error(k)}
const eq=(a,b)=>path.relative(path.resolve(a),path.resolve(b))==='';
function tools(box=root){
 const cfg=JSON.parse(fs.readFileSync(path.join(box,'Tools/tools.json'),'utf8').replace(/^\uFEFF/,''));
 return ['ffmpeg','ffprobe'].map(k=>{const f=path.resolve(box,cfg[k]);ensure(policy.inside(path.join(box,'Tools','In use'),f)&&fs.statSync(f).isFile(),'INVALID_TOOL');return f});
}
async function sha(file){
 const h=crypto.createHash('sha256');for await(const b of fs.createReadStream(file))h.update(b);return h.digest('hex');
}
function dimensions(v,den){
 ensure([2,3,4,6,8].includes(den),'INVALID_SCALE');
 const gcd=(a,b)=>b?gcd(b,a%b):a,g=gcd(v.width,v.height);
 const step=Math.max(2,Math.floor(g/(2*den))*2);
 ensure(g>step&&v.width*step/g>=32&&v.height*step/g>=32,'NO_SMALLER_EVEN_ASPECT_MATCH');
 ensure(!v.field_order||['progressive','unknown'].includes(v.field_order),'INTERLACED_PROXY_REQUIRES_APPROVED_PRESET');
 return [v.width*step/g,v.height*step/g];
}
async function timestamps(exe,file){
 // Decoded frames, not packets. Count and hash timestamps at microsecond resolution, including VFR.
 const p=spawn(exe,['-v','error','-threads','2','-select_streams','v:0','-show_frames','-show_entries','frame=best_effort_timestamp_time','-of','default=nw=1:nk=0',file],{windowsHide:true,stdio:['ignore','pipe','pipe']});
 const end=new Promise((ok,no)=>{p.once('error',no);p.once('close',ok)});end.catch(()=>{});
 let errors=false,n=0,last=-Infinity,first,diff=null,vfr=false;
 p.stderr.on('data',()=>errors=true);
 const h=crypto.createHash('sha256');
 try{for await(const line of require('node:readline').createInterface({input:p.stdout})){
  if(!line.startsWith('best_effort_timestamp_time='))continue;
  const us=Math.round(Number(line.split('=')[1])*1e6);
  ensure(Number.isSafeInteger(us)&&us>last,'NONMONOTONIC_PTS');
  if(!n)first=us;
  if(n===1)diff=us-last;
  if(n>1&&Math.abs(us-last-diff)>2)vfr=true;
  n++;last=us;h.update(us+'\n');
 }}catch(e){p.kill();throw e}
 ensure(await end===0&&!errors&&n>0,'VIDEO_DECODE_FAILED');
 return {frames:n,ptsSha256:h.digest('hex'),firstUs:first,lastUs:last,variable:vfr};
}
const layout=v=>v.channel_layout||({1:'mono',2:'stereo'})[v.channels];
const ratio=v=>{const [a,b]=v.avg_frame_rate.split('/').map(Number);return a/b};
const tc=data=>data.streams.find(s=>s.tags?.timecode)?.tags?.timecode||data.format.tags?.timecode||null;
function verifyMedia(src,dst,w,h){
 const {video:[a],tracks:s}=topology(src),{video:[b],tracks:t}=topology(dst);
 ensure(b&&b.width===w&&b.height===h&&b.codec_name==='prores'&&b.codec_tag_string==='apco','UNEXPECTED_PROXY');
 ensure((b.sample_aspect_ratio||'1:1')===(a.sample_aspect_ratio||'1:1')&&Math.abs(ratio(a)-ratio(b))<1e-5,'PROXY_VIDEO_MISMATCH');
 ensure(Math.abs(+dst.format.duration- +src.format.duration)<=.5/ratio(a)+1e-6&&tc(src)===tc(dst),'PROXY_DURATION_OR_TIMECODE_MISMATCH');
 const rotation=x=>x.side_data_list?.find(v=>v.rotation!=null)?.rotation||0;
 ensure(rotation(a)===rotation(b),'PROXY_ORIENTATION_MISMATCH');
 ensure(t.length===s.length&&s.every((v,i)=>v.channels===t[i].channels&&layout(v)===layout(t[i])&&v.sample_rate===t[i].sample_rate&&
 Math.abs(+(v.start_time||0)- +(t[i].start_time||0))<=(1/+v.sample_rate)+.000002&&
 (!v.duration||t[i].duration&&Math.abs(+v.duration- +t[i].duration)<=.5/ratio(a)+1e-6)),'PROXY_AUDIO_MISMATCH');
}
async function generate(box,src,dest,den=2){
 ensure(path.isAbsolute(src)&&path.isAbsolute(dest)&&!eq(src,dest)&&/\.mov$/i.test(dest),'PROXY_MOV_REQUIRED');
 ensure(fs.lstatSync(src).isFile()&&fs.realpathSync(path.dirname(dest))===path.dirname(dest),'LOCAL_INPUT_OUTPUT_REQUIRED');
 const [ff,fp]=tools(box),data=await probeFile(box,src),{video:[v],tracks}=topology(data);
 ensure(v&&ratio(v)>0,'VIDEO_REQUIRED');
 const [width,height]=dimensions(v,den);
 const file=dest+'.sk-proxy.json',sourceHash=await sha(src);
 if(fs.existsSync(dest)){
  ensure(fs.existsSync(file)&&fs.lstatSync(file).isFile()&&fs.lstatSync(dest).isFile(),'OUTPUT_EXISTS');
  const prior=JSON.parse(fs.readFileSync(file,'utf8'));
  ensure(prior.schema===1&&prior.sourceHash===sourceHash&&prior.den===den&&prior.outputHash===await sha(dest)&&eq(prior.sourcePath,src)&&eq(prior.outputPath,dest),'PROXY_CHANGED');
  verifyMedia(data,await probeFile(box,dest),width,height);
  return {...prior,reused:true};
 }
 ensure(!fs.existsSync(file),'PROXY_RECEIPT_EXISTS');
 const timebase=Number(v.time_base?.split('/')[1]);ensure(Number.isInteger(timebase)&&timebase>0&&timebase<=2147483647,'INVALID_TIME_BASE');
 const temp=path.join(path.dirname(dest),'.sk-'+crypto.randomUUID()+'.mov');
 const audio=tracks.flatMap((a,i)=>['-c:a:'+i,/^(aac|alac|pcm_s(16|24|32)le)$/.test(a.codec_name)?'copy':'pcm_s24le']);
 try{
  await promisify(execFile)(ff,['-nostdin','-n','-v','error','-xerror','-noautorotate','-i',src,'-map','0:V:0','-map','0:a?','-map_metadata','0',
    '-vf','scale='+width+':'+height+':flags=lanczos','-pix_fmt','yuv422p10le','-c:v','prores_ks','-profile:v','0','-threads:v','3','-fps_mode','passthrough',
    '-enc_time_base','demux','-video_track_timescale',String(timebase),...audio,...(tc(data)?['-timecode',tc(data)]:[]),temp],{windowsHide:true,maxBuffer:262144});
  verifyMedia(data,await probeFile(box,temp),width,height);
  const original=await timestamps(fp,src),copy=await timestamps(fp,temp);
  ensure(original.ptsSha256===copy.ptsSha256&&original.frames===copy.frames,'PROXY_PTS_MISMATCH');
  ensure(await sha(src)===sourceHash,'PROXY_SOURCE_CHANGED');
  const receipt={schema:1,sourcePath:src,outputPath:dest,sourceHash,outputHash:await sha(temp),den,width,height,channels:tracks.map(layout),...copy};
  // Same-folder publication. Never replace an existing file, even if another worker wins the race.
  fs.linkSync(temp,dest);fs.writeFileSync(file,JSON.stringify(receipt),{flag:'wx'});
  return receipt;
 }finally{try{fs.unlinkSync(temp)}catch(e){if(e.code!=='ENOENT')throw e}}
}
async function run(p){
 const src=policy.allowed(p.sourcePath,'read'),dest=policy.allowed(p.outputPath,'export',true);
 ensure(eq(src,p.sourcePath)&&eq(dest,p.outputPath),'USE_PHYSICAL_MEDIA_PATHS');
 ensure(['preview','create','attach'].includes(p.mode),'PROXY_MODE_REQUIRED');
 if(p.mode==='preview'){
  const srcInfo=await probeFile(root,src),{video:[v],tracks}=topology(srcInfo);
  ensure(v,'VIDEO_REQUIRED');
  return {status:'success',size:dimensions(v,p.den??2),channels:tracks.map(layout),exists:fs.existsSync(dest),timecode:tc(srcInfo)};
 }
 let call,read;
 if(p.mode==='attach'){
  const t=p.target;
  ensure(p.itemGuid&&t?.projectPath&&t.documentId&&t.sessionId&&/^[a-zA-Z0-9_-]{6,90}$/.test(p.operationId||''),'TARGET_REQUIRED');
  const {invoke}=use('./bridge-client.cjs');
  call=async (verb,input,target=t,extra={})=>{
   const r=await invoke('execute',{action:'pr.library.'+verb,target,input,return:'details',...extra});
   if(r.status!=='success')throw Object.assign(Error(r.code||r.status),{receipt:r.operationId});
   return r.result;
  };
  read=async()=>{const g=await call('proxy-status',{itemGuid:p.itemGuid});
   ensure(!g.offline&&!g.external&&eq(g.mediaPath,src)&&(!g.hasProxy?g.canProxy:g.proxyPath&&eq(g.proxyPath,dest)&&fs.existsSync(dest)),'PROXY_MASTER_CHANGED');
   return g;};
  await read();
 }
 const r=await generate(root,src,dest,p.den??2);
 if(p.mode==='create')return {status:'success',...r};
 const prior=await read();
 if(prior.hasProxy)return {status:'success',...r,alreadyAttached:true};
 const input={itemGuid:p.itemGuid,sourcePath:dest};
 const trial=await call('preview-proxy',input);
 ensure(trial.eligible&&trial.source?.sha256===r.sourceHash&&trial.replacement?.sha256===r.outputHash&&trial.revision&&trial.previewRevision,'PROXY_ATTACHMENT_REJECTED');
 await call('attach-proxy',{...input,previewRevision:trial.previewRevision},{...p.target,expectedRevision:trial.revision},
   {operationId:p.operationId,...(p.resume===true?{resume:true}:{})});
 ensure((await read()).hasProxy,'PROXY_READBACK_FAILED');
 return {status:'success',...r,attached:true,operationId:p.operationId};
}
module.exports={sha,generate,run,timestamps,tools,verifyMedia,dimensions};
if(require.main===module)Promise.resolve().then(()=>run(JSON.parse(fs.readFileSync(process.argv[2],'utf8').replace(/^\uFEFF/,'')))).then(x=>console.log(JSON.stringify(x))).catch(e=>{
 console.log(JSON.stringify({status:'error',code:/^[A-Z_0-9]+$/.test(e.message)?e.message:e.code||'PROXY_FAILED',operationId:e.receipt,message:e.stderr?.slice(-300)}));process.exitCode=1;
}).finally(()=>use('./transport.cjs').close());
