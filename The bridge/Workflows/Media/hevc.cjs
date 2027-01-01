'use strict';
// Explicit local derivative. Never enqueue Adobe work or create a build qualification.
const fs=require('node:fs'),path=require('node:path'),{execFile}=require('node:child_process');
const run=require('node:util').promisify(execFile),root=path.resolve(__dirname,'../../..');
const use=require('node:module').createRequire(path.join(root,'The bridge/shared/cli.cjs'));
const jobs=use('./workspace.cjs'),policy=use('./policy.cjs'),delivery=use('../Me/delivery.cjs');
const {Store,hash,read,atomic}=use('../Pr/src/store.cjs'),{probeFile}=use('../Pr/src/media.cjs');
const check=(v,reason)=>{if(!v)throw Error(reason)};
function resolveFile(file,write=false){
 const actual=policy.allowed(file,write?'export':'read',write);
 check(jobs.equal(actual,file)&&jobs.equal(jobs.safe(path.dirname(file),path.basename(file)),file),'UNSAFE_MEDIA_PATH');
 check(!policy.inside(root,file),'EXTERNAL_JOB_REQUIRED');
 return actual;
}
function scope(source,output){
 const input=resolveFile(source),dest=resolveFile(output,true);
 const job=jobs.job(input,{requireGrant:true});
 check(jobs.equal(job,jobs.job(dest,{requireGrant:true}))&&jobs.within(job,input)&&jobs.within(job,dest),'SAME_JOB_REQUIRED');
 for(const file of [input,dest]){
  const first=path.relative(job,file).split(path.sep)[0];
  check(!/^SK (?:Runtime|Checkpoints|Temporary|Logs)$/i.test(first),'DELIVERY_DIRECTORY_REQUIRED');
 }
 check(fs.lstatSync(input).isFile()&&fs.lstatSync(input).nlink===1,'PLAIN_SOURCE_REQUIRED');
 return {input,dest,job};
}
function streams(data){
 const videos=data.streams.filter(s=>s.codec_type==='video'),audios=data.streams.filter(s=>s.codec_type==='audio');
 check(videos.length===1&&audios.length===1&&!videos[0].disposition?.attached_pic,'EXPECTED_ONE_VIDEO_AND_ONE_AUDIO');
 const v=videos[0],a=audios[0],frames=Number(v.nb_frames);
 const [num,den]=String(v.avg_frame_rate).split('/').map(Number),fps=num/den,duration=frames/fps;
 check(Number.isSafeInteger(frames)&&frames>0&&Number.isFinite(fps)&&fps>0&&fps<=240&&
  Math.abs(Number(v.duration)-duration)<1/fps&&Math.abs(Number(a.duration)-duration)<=Math.max(.05,1/fps)&&
  Math.abs(Number(data.format?.duration)-duration)<=Math.max(.05,1/fps),'MEDIA_TIMING_MISMATCH');
 return {v,a,duration,fps,frames};
}
function sourceContract(data){
 const {v,a,duration,fps,frames}=streams(data);
 check(data.format.format_name.split(',').includes('mov')&&String(data.format.tags?.major_brand).trim()==='qt'&&
   v.codec_name==='prores'&&v.codec_tag_string==='apcn'&&/^pcm_/.test(a.codec_name),'PRORES_422_PCM_REQUIRED');
 check(v.width%2===0&&v.height%2===0&&[1,2].includes(a.channels)&&
  ['unknown','progressive',undefined].includes(v.field_order)&&!['smpte2084','arib-std-b67'].includes(v.color_transfer)&&
  v.color_primaries!=='bt2020','UNSUPPORTED_HEVC_SOURCE');
 return {rendered:{duration,fps,frames,requireExactFrames:true},expect:{videoCodec:'hevc',audioCodec:'aac',
  videoStreams:1,audioStreams:1,width:v.width,height:v.height,audioChannels:a.channels,fps}};
}
function validateOutput(data,rendered,expect){
 const {v,frames,duration,a}=streams(data);
 const kinds=data.format.format_name.split(','),brand=String(data.format.tags?.major_brand||'').trim();
 check(kinds.includes('mp4')&&/^(?:iso[m2-9]|mp4[12])$/.test(brand)&&v.codec_tag_string==='hvc1'&&
  v.pix_fmt==='yuv420p'&&Number(a.sample_rate)===48000,'MP4_HEVC_AAC_REQUIRED');
 check(frames===rendered.frames&&Math.abs(rendered.duration-duration)<1/rendered.fps,'EXPORT_FRAME_COUNT_MISMATCH');
 return delivery.checkMedia(data,rendered,expect);
}
function summary(j,file,replayed){
 return {status:'success',verified:true,replayed,engine:'local-ffmpeg-libx265',adobeDirect:false,
  operationId:j.request.operationId,receipt:file,sourceSha256:j.request.sourceSha256,
  outputPath:j.outputPath,sha256:j.sha256,frames:j.contentCheck.framesScanned,...j.media};
}
// Windows releases this private pipe on process exit. A receipt or a persistent
// reservation alone cannot tell us whether the first publisher is still active.
async function withPublisher(dest,task){
 const key='sk-local-hevc-'+jobs.digest(dest);
 const name=process.platform==='win32'?'\\\\.\\pipe\\'+key:'\0'+key;
 const lock=require('node:net').createServer(socket=>socket.destroy());
 await new Promise((ok,no)=>{
  lock.once('error',e=>no(Error(e.code==='EADDRINUSE'?'LOCAL_HEVC_BUSY':'LOCAL_HEVC_LOCK_UNAVAILABLE')));
  lock.listen({path:name,exclusive:true},ok);
 });
 try{return await task()}finally{await new Promise(ok=>lock.close(ok))}
}
const guard='exclusive-publisher-v1';
const claimPath=(store,dest)=>jobs.safe(store.jobOptions.home,'export-reservations',hash(path.resolve(dest).toLowerCase())+'.json');
const plain=f=>{const s=fs.lstatSync(f,{throwIfNoEntry:false});return s?.isFile()&&s.nlink===1};
async function reconcile(store,file,prior,fresh,job){
 const {request,rendered,outputPath:dest,fingerprint}=fresh,input=request.sourcePath;
 const complete=prior.status==='complete';
 const requireMatch=v=>check(v,'LOCAL_HEVC_RECONCILE_FIRST');
 requireMatch(prior.publisher===guard&&(prior.status==='ready'||complete)&&prior.engine===fresh.engine&&
  hash(prior.request)===hash(request)&&hash(prior.source)===hash(fresh.source)&&hash(prior.rendered)===hash(rendered)&&
  prior.outputPath===dest&&typeof prior.renderPath==='string'&&!prior.sidecarFolder&&/^[a-f0-9]{64}$/.test(prior.sha256));
 const stage=path.dirname(prior.renderPath),folder=path.basename(stage);
 requireMatch(/^\.sk-render-[a-zA-Z0-9]{6}$/.test(folder));
 function evidence(){
  const claim=claimPath(store,dest),expected=jobs.exportDirectory(input,dest,store.jobOptions);
  requireMatch(plain(claim)&&read(claim)?.owner===fingerprint&&plain(file)&&hash(read(file))===hash(prior));
  requireMatch(jobs.equal(scope(input,dest).job,job)&&jobs.equal(path.dirname(stage),expected));
  requireMatch(jobs.safe(job,'SK Temporary','Exports',folder,path.basename(dest))===prior.renderPath);
  const stat=f=>fs.lstatSync(f,{throwIfNoEntry:false,bigint:true});
  const output=stat(dest),render=stat(prior.renderPath);
  requireMatch((output||(!complete&&render))&&(complete||stat(stage)?.isDirectory()));
  if(stat(stage))requireMatch(fs.readdirSync(stage).length===(render?1:0));
  for(const st of [output,render].filter(Boolean)){
   requireMatch(st.isFile()&&st.nlink===(output&&render?2n:1n)&&
    String(st.dev)+':'+String(st.ino)===prior.fileId&&Number(st.size)===prior.bytes);
  }
  return output?dest:prior.renderPath;
 }
 const candidate=evidence();
 check(await delivery.sha(candidate)===prior.sha256,'EXPORT_OUTPUT_CHANGED');
 const media=validateOutput(await probeFile(root,candidate),rendered,request.expect);
 const scan=await delivery.decode(root,candidate,media);
 requireMatch(scan.framesScanned===rendered.frames&&hash(prior.media)===hash(media)&&hash(prior.contentCheck)===hash(scan));
 check(await delivery.sha(input)===request.sourceSha256,'MEDIA_SOURCE_CHANGED');
 check(await delivery.sha(candidate)===prior.sha256,'EXPORT_OUTPUT_CHANGED');
 requireMatch(evidence()===candidate);
 // Pass only fields reconstructed from validated evidence to the publisher.
 const recovered={...fresh,status:prior.status,renderPath:prior.renderPath,bytes:prior.bytes,fileId:prior.fileId,
  media,contentCheck:scan,sha256:prior.sha256};
 if(complete)delivery.release(store,recovered);
 else await delivery.deliver(store,file,recovered);
 check(!fs.existsSync(claimPath(store,dest)),'EXPORT_RESERVATION_CLEANUP_FAILED');
 return {...summary(recovered,file,true),reconciled:true};
}
async function convert(source,checksum,output){
 check(typeof source==='string'&&/\.mov$/i.test(source)&&typeof output==='string'&&/\.mp4$/i.test(output),'MOV_TO_MP4_REQUIRED');
 check(typeof checksum==='string'&&/^[a-f0-9]{64}$/i.test(checksum),'SOURCE_SHA256_REQUIRED');
 const {input,dest,job}=scope(source,output),sourceSha256=checksum.toLowerCase();
 return withPublisher(dest,()=>publish(input,dest,job,sourceSha256));
}
async function publish(input,dest,job,sourceSha256){
 const fingerprint=hash(['local-hevc-v1',jobs.digest(input),sourceSha256,jobs.digest(dest)]);
 const file=jobs.runtime(job,'me','local-hevc',fingerprint+'.json');
 const store=new Store(root,{useJobPaths:true}).recorder('me');
 check(await delivery.sha(input)===sourceSha256,'SOURCE_SHA256_MISMATCH');
 const prior=read(file);
 if(prior){
  check(prior.kind==='local-hevc'&&prior.fingerprint===fingerprint&&jobs.equal(prior.outputPath,dest)&&
    prior.request.sourceSha256===sourceSha256,'LOCAL_HEVC_RECEIPT_MISMATCH');
  if(prior.status==='complete'&&(prior.publisher!==guard||!fs.existsSync(claimPath(store,dest)))){
   check(await delivery.intact(prior),'EXPORT_OUTPUT_CHANGED');
   return summary(prior,file,true);
  }
  check(prior.publisher===guard&&['ready','complete'].includes(prior.status),'LOCAL_HEVC_RECONCILE_FIRST');
 }else check(!fs.existsSync(dest),'EXPORT_OUTPUT_EXISTS');
 const {rendered,expect}=sourceContract(await probeFile(root,input));
 const tools=read(path.join(root,'Tools','tools.json')),ffmpeg=path.resolve(root,tools.ffmpeg);
 check(jobs.within(path.join(root,'Tools','In use'),ffmpeg)&&fs.statSync(ffmpeg).isFile(),'INVALID_FFMPEG_TOOL');
 const request={action:'local-hevc',operationId:'hevc-'+fingerprint.slice(0,24),target:{projectPath:input,sequenceId:'local-hevc'},
  sourcePath:input,sourceSha256,outputPath:dest,expect};
 const j={kind:'local-hevc',status:'encoding',request,outputPath:dest,source:{type:'prores-422',sha256:sourceSha256},
  rendered,fingerprint,engine:'local-ffmpeg-libx265',publisher:guard};
 if(prior)return reconcile(store,file,prior,j,job);
 delivery.reserve(store,j);
 try{
  check(!fs.existsSync(dest)&&!fs.existsSync(file),'EXPORT_OUTPUT_EXISTS');
  const stage=jobs.stage(input,dest,'render',store.jobOptions);
  j.renderPath=path.join(stage,path.basename(dest));
  fs.mkdirSync(path.dirname(file),{recursive:true});
  fs.writeFileSync(file,JSON.stringify(j),{flag:'wx',mode:0o600});
  const args=['-v','error','-xerror','-nostdin','-n','-i',input,'-map','0:V:0','-map','0:a:0','-map_metadata','-1','-map_chapters','-1',
    '-fps_mode','passthrough','-c:v','libx265','-preset','medium','-crf','20','-pix_fmt','yuv420p','-tag:v','hvc1',
    '-x265-params','pools=2:frame-threads=2:log-level=error','-c:a','aac','-ar','48000','-b:a','192k','-movflags','+faststart',j.renderPath];
  try{await run(ffmpeg,args,{windowsHide:true,maxBuffer:1024*1024});}
  catch(e){throw Error(e.code==='ENOENT'?'FFMPEG_UNAVAILABLE':'HEVC_ENCODE_FAILED')}
  check(jobs.equal(scope(input,dest).job,job)&&await delivery.sha(input)===sourceSha256,'MEDIA_SOURCE_CHANGED');
  validateOutput(await probeFile(root,j.renderPath),rendered,expect);
  await delivery.deliver(store,file,j);
  return summary(j,file,false);
 }catch(e){
  if(j.renderPath&&['encoding','verifying'].includes(j.status)&&read(file)?.fingerprint===fingerprint)
   atomic(file,{...j,status:'failed',code:e.code||e.message});
  throw e;
 }finally{
  if(j.status!=='complete'&&j.status!=='ready')delivery.release(store,j);
 }
}
if(require.main===module){
 const args=process.argv.slice(2);
 Promise.resolve().then(()=>{check(args.length===3,'USAGE_MOV_SHA256_MP4');return convert(...args)})
  .then(r=>console.log(JSON.stringify(r)))
  .catch(e=>{console.error(JSON.stringify({status:'error',code:e.code||e.message}));process.exitCode=1});
}
module.exports={convert,sourceContract,validateOutput};
