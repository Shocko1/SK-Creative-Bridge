'use strict';
// Common verification and crash-safe, no-replace publication for both Premiere routes.
const fs=require('fs'),path=require('path'),crypto=require('crypto');
const {execFile,execFileSync}=require('child_process');
const {promisify}=require('util');
const {atomic,hash,read}=require('../Pr/src/store.cjs');
const {probeFile}=require('../Pr/src/media.cjs');
const {fingerprint}=require('./presets.cjs');
const directFormat=require('./direct-format.cjs');
function stat(file){
 try{return fs.lstatSync(file,{bigint:true});}catch(e){if(e.code==='ENOENT')return null;throw e;}
}
function same(a,b){
 return !!(a?.isFile()&&b?.isFile()&&a.dev===b.dev&&a.ino===b.ino&&a.size===b.size&&a.mtimeNs===b.mtimeNs);
}
// AME may list both the private MXF and its XMP. Only the media file is
// published. Reconstruct the two exact native names from the operation nonce
// instead of trusting a filename or walking paths supplied by the encoder.
function mxfPair(j,receipt=null){
 const fail=()=>{throw Error('AME_OUTPUT_LIST_UNVERIFIED')};
 if(j.mode!=='exporter'||j.request?.action!=='composition'||j.request.format!=='MXF OP1a'||
    j.source?.composition?.format!=='MXF OP1a'||!/^[a-f0-9]{40}$/.test(j.monitorId)||
    path.extname(j.renderPath).toLowerCase()!=='.mxf'||path.extname(j.outputPath).toLowerCase()!=='.mxf')fail();
 const dir=path.dirname(j.renderPath);
 if(!path.isAbsolute(dir)||!/^\.sk-ame-[a-z0-9]+$/i.test(path.basename(dir))||dir!==path.normalize(dir))fail();
 const media=path.join(dir,'SK-DL-'+j.monitorId+'.mxf'),sidecar=media+'.xmp';
 // Fold slash direction and case only on Windows. Never resolve ".." or
 // accept a path alias, stream suffix or a sibling stage.
 const key=p=>process.platform==='win32'?p.replace(/\//g,'\\').toLowerCase():p;
 if(receipt){
  const files=receipt.outputPaths;
  if(receipt.outputCount!==2||!Array.isArray(files)||files.length!==2||receipt.resultPath!==files[0]||
    typeof files[0]!=='string'||typeof files[1]!=='string')fail();
  const names=new Set(files.map(key));
  if(!names.has(key(media))||!names.has(key(sidecar)))fail();
 }else if(key(j.renderPath)!==key(media)||!j.mxfSidecar)fail();
 try{
  if(!fs.lstatSync(dir).isDirectory()||key(fs.realpathSync.native(dir))!==key(dir)||fs.readdirSync(dir).length!==2)fail();
  const ids=[media,sidecar].map(file=>{
   const s=stat(file);
   if(!s?.isFile()||s.nlink!==1n||!s.size||key(fs.realpathSync.native(file))!==key(file))fail();
   return [s.dev,s.ino,s.size,s.mtimeNs].map(String);
  });
  const identity=hash(ids);
  if(j.mxfSidecar&&(j.mxfSidecar.path!==sidecar||j.mxfSidecar.identity!==identity))fail();
  j.mxfSidecar={path:sidecar,identity};
  return media;
 }catch{fail()}
}
async function sha(file){
 const before=stat(file);
 if(!before?.isFile()||!before.size)throw Error('EXPORT_OUTPUT_EMPTY');
 const h=crypto.createHash('sha256');
 if(before.size<1024*1024)h.update(fs.readFileSync(file));
 else for await(const chunk of fs.createReadStream(file,{highWaterMark:1024*1024}))h.update(chunk);
 if(!same(before,stat(file)))throw Error('EXPORT_FILE_CHANGED');
 return h.digest('hex');
}
async function preflight(host,p){
 const details=await host('mediaEncoder',{action:'target',target:p.target});
 if(details?.ok!==true)throw Error(details?.code||'EXPORT_TARGET_UNCONFIRMED');
 if(!details.sessionId)throw Error('EXPORT_SESSION_UNCONFIRMED');
 if(p.requireSaved!==undefined&&typeof p.requireSaved!=='boolean')throw Error('INVALID_SAVE_POLICY');
 if(p.sessionId!==undefined&&p.sessionId!==details.sessionId)throw Error('EXPORT_SESSION_CHANGED');
 if(details.dirty===true&&p.action==='enqueue')throw Error('EXPORT_SAVE_REQUIRED');
 const source={sessionId:details.sessionId,documentId:details.documentId??null,dirty:details.dirty??null,
  version:details.version,target:p.target,projectSha256:await sha(p.target.projectPath)};
 if(p.projectSha256!==undefined&&source.projectSha256!==p.projectSha256)throw Error('EXPORT_PROJECT_CHANGED');
 if(source.dirty!==false)source.warning='SAVED_REVISION_UNCONFIRMED';
 if((p.requireSaved===true||(p.action==='enqueue'&&p.requireSaved!==false))&&source.warning)throw Error(source.warning);
 return {source,presetSha256:fingerprint(p)};
}
// One short-lived output claim shared by Premiere, AE and Media Encoder. The permanent
// export receipt stays with its job. An existing claim from an older build still blocks reuse.
function reservations(store,outputPath){
 const name=hash(path.resolve(outputPath).toLowerCase())+'.json';
 if(!store.useJobPaths)return [path.join(store.runtime,'export-reservations',name)];
 const jobs=require('../shared/workspace.cjs');
 const home=store.jobOptions.home;
 if(!fs.existsSync(home))fs.mkdirSync(home,{recursive:true});
 return [jobs.safe(home,'export-reservations',name),...['Pr','Ae','Me'].map(app=>
  jobs.safe(store.root,'The bridge',app,'runtime','export-reservations',name))];
}
function reserve(store,journal){
 const [file,...legacy]=reservations(store,journal.outputPath);
 if(legacy.some(f=>fs.existsSync(f)))throw Error('EXPORT_OUTPUT_RESERVED');
 fs.mkdirSync(path.dirname(file),{recursive:true});
 try{fs.writeFileSync(file,JSON.stringify({owner:journal.fingerprint}),{flag:'wx',mode:0o600});}
 catch(e){if(e.code==='EEXIST')throw Error('EXPORT_OUTPUT_RESERVED');throw e;}
}
function release(store,journal){
 try{
  for(const file of reservations(store,journal.outputPath)){
   if(read(file)?.owner===journal.fingerprint)fs.unlinkSync(file);
  }
 }catch(e){journal.warning=journal.warning||'EXPORT_RESERVATION_CLEANUP_FAILED';}
}
async function decode(root,input,media=null){
 const config=JSON.parse(fs.readFileSync(path.join(root,'Tools','tools.json'),'utf8').replace(/^\uFEFF/,''));
 const bin=path.resolve(root,config.ffmpeg);
 if(!bin.startsWith(path.resolve(root)+path.sep))throw Error('INVALID_FFMPEG_TOOL');
 const args=['-nostdin','-hide_banner','-v','error','-xerror','-err_detect','explode','-i',input];
 if(!media?.videoStreams){
  try{await promisify(execFile)(bin,[...args,'-map','0:v?','-map','0:a?','-f','null','-'],
    {windowsHide:true,maxBuffer:1024*1024});return {framesScanned:0};}
  catch(e){throw Error(e.code==='ENOENT'?'FFMPEG_UNAVAILABLE':'EXPORT_DECODE_FAILED');}
 }
 // Scan every first-stream video frame, decode remaining streams in the same pass.
 // Keep one tiny RGB thumbnail in RAM. No raw media or thumbnails leave the process.
 const width=112,height=80,frame=Buffer.alloc(width*height*3);
 const {pending}=require('../Pr/src/pending.cjs');
 args.push('-map','0:V:0','-vf','scale=112:80:flags=fast_bilinear','-fps_mode','passthrough',
   '-pix_fmt','rgb24','-threads:v','1','-f','rawvideo','pipe:1');
 if(media.audioStreams||media.videoStreams>1)args.push('-map','0:a?','-map','0:v?','-map','-0:V:0','-f','null','-');
 return new Promise((resolve,reject)=>{
  const child=require('child_process').spawn(bin,args,{windowsHide:true,stdio:['ignore','pipe','ignore']});
  let loaded=0,count=0,suspect=null;
  child.on('error',e=>reject(Error(e.code==='ENOENT'?'FFMPEG_UNAVAILABLE':'EXPORT_DECODE_FAILED')));
  child.stdout.on('error',()=>reject(Error('EXPORT_DECODE_FAILED')));
  child.stdout.on('data',chunk=>{
   let offset=0;
   while(offset<chunk.length){
    const n=Math.min(frame.length-loaded,chunk.length-offset);
    chunk.copy(frame,loaded,offset,offset+n);loaded+=n;offset+=n;
    if(loaded===frame.length){
     if(suspect===null&&pending(frame,width,height,3))suspect=count;
     count++;loaded=0;
    }
   }
  });
  child.on('close',code=>{
   if(code!==0||loaded||!count)return reject(Error('EXPORT_DECODE_FAILED'));
   if(suspect!==null)return reject(Object.assign(Error('EXPORT_MEDIA_PENDING'),{details:{frameIndex:suspect,framesScanned:count}}));
   resolve({framesScanned:count,screen:'premiere-pending-27'});
  });
 });
}
function checkMedia(data,rendered,expect={},directRequest=null){
 const duration=Number(data.format?.duration);
 const video=data.streams.filter(s=>s.codec_type==='video'&&!s.disposition?.attached_pic);
 const audio=data.streams.filter(s=>s.codec_type==='audio');
 const pix=video[0]?.pix_fmt;
 const hasAlpha=pix?/^(yuva|gbrap|rgba|bgra|argb|abgr|ya\d|ayuv)/.test(pix):null;
 const [num,den]=String(video[0]?.avg_frame_rate||'0/1').split('/').map(Number);
 // Only declared tags are evidence. Resolution or the export preset cannot
 // supply a missing transform. Keep untagged deliveries distinguishable.
 const tag=key=>{
  const value=video[0]?.[key];
  return typeof value==='string'&&value&&!['unknown','unspecified','reserved','none'].includes(value)?value:null;
 };
 const observed={duration,videoStreams:video.length,audioStreams:audio.length,
  width:video[0]?.width??null,height:video[0]?.height??null,audioChannels:audio[0]?.channels??null,
  colorSpace:tag('color_space'),colorPrimaries:tag('color_primaries'),colorTransfer:tag('color_transfer'),colorRange:tag('color_range'),
  fps:num>0&&den>0?num/den:null,hasAlpha,videoCodec:video[0]?.codec_name??null,audioCodec:audio[0]?.codec_name??null};
 function mismatch(code){throw Object.assign(Error(code),{details:{expected:{...expect,duration:rendered.duration},observed}});}
 if(directRequest){
  if(!Number.isFinite(rendered.duration)||rendered.duration<=0||!Number.isFinite(rendered.fps)||rendered.fps<=0)
   mismatch('EXPORT_DURATION_UNVERIFIED');
  directFormat.verify(directRequest,data,observed,mismatch);
 }
 if(!Number.isFinite(duration)||duration<=0||Math.abs(duration-rendered.duration)>Math.max(.05,2/rendered.fps))mismatch('EXPORT_DURATION_MISMATCH');
 if(!video.length&&!audio.length)mismatch('EXPORT_STREAMS_MISSING');
 for(const key of Object.keys(expect)){
  if(key==='fps'&&observed.fps&&Math.abs(observed.fps-expect.fps)<0.001)continue;
  if(key.startsWith('color')&&expect[key]!==observed[key])mismatch(observed[key]==null?'EXPORT_COLOR_TAG_MISSING':'EXPORT_COLOR_TAG_MISMATCH');
  if(expect[key]!==observed[key])mismatch(({width:'EXPORT_FRAME_SIZE_MISMATCH',height:'EXPORT_FRAME_SIZE_MISMATCH',
   videoStreams:'EXPORT_VIDEO_STREAM_MISMATCH',audioStreams:'EXPORT_AUDIO_STREAM_MISMATCH',hasAlpha:'EXPORT_ALPHA_MISMATCH',
   audioChannels:'EXPORT_CHANNEL_COUNT_MISMATCH',fps:'EXPORT_FPS_MISMATCH'})[key]||'EXPORT_CODEC_MISMATCH');
 }
 return observed;
}
async function intact(j){
 try{
  if(!j.sha256||!stat(j.outputPath)?.isFile()||fs.realpathSync(path.dirname(j.outputPath))!==path.dirname(j.outputPath))return false;
  return await sha(j.outputPath)===j.sha256;
 }catch{return false;}
}
function directRequest(j){
 return j.source?.composition||j.request.action==='composition'?j.request:null;
}
// A pre-contract ready journal may already have been linked or moved when the
// session ended. Recheck the original file, without dispatching another export.
async function refreshContract(j,root,probe=probeFile){
 const request=directRequest(j);
 if(!request||j.media?.directContract===directFormat.revision)return;
 const file=j.status==='ready'&&stat(j.renderPath)?j.renderPath:j.outputPath;
 const before=stat(file);
 if(!root||!before?.isFile()||!j.sha256)throw Error('EXPORT_FILE_CHANGED');
 const media=checkMedia(await probe(root,file),j.rendered,request.expect,request);
 if(!same(before,stat(file))||await sha(file)!==j.sha256)throw Error('EXPORT_FILE_CHANGED');
 j.media=media;
}
async function deliver(store,file,j,probe=probeFile){
 const stage=path.dirname(j.renderPath),dest=path.dirname(j.outputPath);
 const jobs=require('../shared/workspace.cjs');
 const renamed=j.mode==='exporter'&&j.encoderGeneratedPath===j.renderPath&&j.reservedStagePath&&
   jobs.equal(path.dirname(j.reservedStagePath),stage)&&path.basename(j.reservedStagePath)===path.basename(j.outputPath)&&
   path.extname(j.renderPath).toLowerCase()===path.extname(j.outputPath).toLowerCase();
 const expected=store.useJobPaths?jobs.exportDirectory(j.request.target.projectPath,j.outputPath,store.jobOptions):dest;
 if(!jobs.equal(fs.realpathSync(dest),dest)||(!jobs.equal(path.dirname(stage),dest)&&!jobs.equal(path.dirname(stage),expected))||!jobs.equal(fs.realpathSync(stage),stage)||
    (!renamed&&path.basename(j.outputPath)!==path.basename(j.renderPath))||!/^\.sk-(ame|render)-[a-z0-9]+$/i.test(path.basename(stage)))throw Error('EXPORT_DESTINATION_CHANGED');
 if(j.status!=='ready'){
  j.status='verifying';
  atomic(file,j);
  const before=stat(j.renderPath);
  if(!before?.isFile()||!before.size)throw Error('EXPORT_OUTPUT_EMPTY');
  j.media=checkMedia(await probe(store.root,j.renderPath),j.rendered,j.request.expect,directRequest(j));
  if(probe===probeFile)j.contentCheck=await decode(store.root,j.renderPath,j.media);
  if(j.rendered.requireExactFrames&&j.contentCheck?.framesScanned!==j.rendered.frames)throw Error('EXPORT_FRAME_COUNT_MISMATCH');
  j.sha256=await sha(j.renderPath);
  if(!same(before,stat(j.renderPath)))throw Error('EXPORT_FILE_CHANGED');
  j.bytes=Number(before.size);
  j.fileId=String(before.dev)+':'+String(before.ino);
  if(fs.readdirSync(stage).length>1)j.sidecarFolder=stage;
  j.status='ready';
  atomic(file,j); // durable evidence before the exclusive link
 }else{
  if(stat(j.renderPath)&&await sha(j.renderPath)!==j.sha256)throw Error('EXPORT_FILE_CHANGED');
  await refreshContract(j,store.root,probe);
 }
 const published=stat(j.outputPath);
 if(published){
  if(j.fileId!==String(published.dev)+':'+String(published.ino))throw Error('EXPORT_OUTPUT_EXISTS');
 }else{
  if(j.mxfSidecar)mxfPair(j);
  // A streaming copy can expose a partial file. Fail closed on unsupported filesystems.
  try{fs.linkSync(j.renderPath,j.outputPath);}catch(e){
   if(e.code==='EEXIST')throw Error('EXPORT_OUTPUT_EXISTS');
   if(process.platform!=='win32')throw Error('EXPORT_ATOMIC_LINK_UNAVAILABLE');
   // File.Move on this volume uses exclusive rename semantics, including when hard links are denied.
   try{execFileSync(path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe'),
    ['-NoProfile','-NonInteractive','-Command',"$ErrorActionPreference='Stop'; [System.IO.File]::Move($env:SK_STAGE,$env:SK_DESTINATION)"],
    {windowsHide:true,timeout:15000,stdio:'ignore',env:{...process.env,SK_STAGE:j.renderPath,SK_DESTINATION:j.outputPath}});}
   catch(err){if(!stat(j.outputPath))throw Error('EXPORT_ATOMIC_MOVE_UNAVAILABLE');}
  }
 }
 const finalStat=stat(j.outputPath);
 if(!finalStat||j.fileId!==String(finalStat.dev)+':'+String(finalStat.ino)||!(await intact(j)))throw Error('EXPORT_PUBLICATION_CHANGED');
 j.mtimeMs=fs.statSync(j.outputPath).mtimeMs;
 j.status='complete';
 try{
  j.report=store.report(j.request.target,j.request.operationId,{kind:j.kind,request:j.request,jobId:j.jobId,source:j.source,
   rendered:j.rendered,media:j.media,contentCheck:j.contentCheck,sha256:j.sha256,presetSha256:j.presetSha256,sidecarFolder:j.sidecarFolder});
 }catch(e){j.warning='EXPORT_REPORT_WRITE_FAILED';}
 // If this write fails, the durable 'ready' record and both paths survive for reconciliation.
 try{atomic(file,j);}catch(e){j.status='ready';throw Object.assign(Error('EXPORT_LEDGER_WRITE_PENDING'),{recoverable:true});}
 release(store,j);
 try{if(same(finalStat,stat(j.renderPath)))fs.unlinkSync(j.renderPath);if(!j.sidecarFolder)fs.rmdirSync(stage);}catch{}
}
module.exports={preflight,checkMedia,deliver,reserve,release,decode,sha,intact,refreshContract,mxfPair};

