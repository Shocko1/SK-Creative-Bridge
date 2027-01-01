'use strict';
// The AME Exporter wrapper is identified independently of Premiere's numeric encoder job IDs.
// It never calls a shared queue transport control. A running batch is a hard stop.
const fs=require('fs'),path=require('path'),crypto=require('crypto');
const {atomic,hash}=require('../Pr/src/store.cjs'),{probeFile}=require('../Pr/src/media.cjs');
const production=require('../Pr/src/export.cjs'),jobs=require('../shared/workspace.cjs');
const {fingerprint}=require('./presets.cjs'),delivery=require('./delivery.cjs');
const deny=code=>{throw Error(code)};
// AME 27 does not always implement app.version. Verify the sole stable live executable
// against the address used by BridgeTalk before allocating a job or writing any output.
function resolveEncoder(session,discovery=require('../shared/adobe-discovery.cjs')){
 const spec=String(session.encoderTarget||'').match(/^ame(?:-(\d+)(?:\.\d+)*)?(?:-[A-Za-z]{2}_[A-Za-z]{2})?$/i);
 if(!spec)deny('AME_VERSION_UNVERIFIED');
 const reported=String(session.appVersion||'').trim();
 if(reported&&!/^(?:undefined|\d+(?:\.\d+){0,3}(?:x\d+)?)$/.test(reported))deny('AME_VERSION_UNVERIFIED');
 const versions=[spec[1],reported.split('.')[0]].filter(s=>s&&s!=='undefined').map(Number);
 if(versions.some(v=>v<26||v!==versions[0]))deny('AME_VERSION_UNVERIFIED');
 const selected=discovery.select(discovery.discover(),'me',versions[0]);
 if(!selected.pid||!selected.processCheck)deny('AME_LAUNCH_REQUIRED');
 const major=Number(String(selected.version).split('.')[0]);
 if(!(major>=26)||versions.some(v=>v!==major))deny('AME_VERSION_UNVERIFIED');
 return selected.version;
}
function validate(p){
 if(p?.action==='composition'){require('./direct.cjs').validate(p);}
 else if(!p?.target||!p.sourcePath||!path.isAbsolute(p.sourcePath)||!/\.(?:mp4|mov|m4v|avi|mxf|mkv|webm|mts|m2ts)$/i.test(p.sourcePath))
  deny('MEDIA_FILE_REQUIRED');
 if(p.startQueue!=null||p.range&&p.range.kind!=='full')deny('AME_SHARED_QUEUE_UNSAFE');
 if(!p.presetSha256||!/^[a-f0-9]{64}$/.test(p.presetSha256))deny('PRESET_HASH_REQUIRED');
 production.validate({...p,range:{kind:'full'},action:'start'});
}
function measured(data){
 const video=data.streams.find(s=>s.codec_type==='video'&&!s.disposition?.attached_pic);
 const [num,den]=String(video?.avg_frame_rate||'0/1').split('/').map(Number);
 const fps=num/den,duration=Number(data.format?.duration);
 if(!Number.isFinite(fps)||fps<=0||!Number.isFinite(duration)||duration<=0)deny('MEDIA_STREAM_UNVERIFIED');
 return {duration,fps,rangeRestored:true};
}
function preflight(store,p){
 validate(p);
 const outputPath=production.renderOutput(store.root,p);
 if(fs.existsSync(outputPath))deny('EXPORT_OUTPUT_EXISTS');
 const direct=p.action==='composition';
 const file=direct?p.target.projectPath:p.sourcePath;
 if(!fs.lstatSync(file).isFile()||!jobs.equal(file,fs.realpathSync(file)))deny('MEDIA_SOURCE_CHANGED');
 if(store.useJobPaths){
  const policy=require('../shared/policy.cjs');
  policy.allowed(file,'read');policy.allowed(p.target.projectPath,'export');policy.allowed(outputPath,'export',true);
 }
 return {file,direct,outputPath};
}
async function prepare(store,host,p,probe=probeFile){
 const {file,direct,outputPath}=preflight(store,p);
 const session=await host('mediaEncoder',{action:'encoder-status'});
 if(!session?.ok||!(direct?session.directLink:session.mediaExport)||!session.sessionId)deny(session?.code||'AME_EXPORTER_UNAVAILABLE');
 if(session.batchStatus!=='stopped')deny('AME_QUEUE_BUSY');
 if(store.useJobPaths){
  session.appVersion=resolveEncoder(session);
  session.queueProof=require('./queue-proof.cjs').verify(session.appVersion);
 }
 const presetSha256=fingerprint(p),monitorId=crypto.randomBytes(20).toString('hex');
 const source={type:'media',sessionId:session.sessionId,sha256:await delivery.sha(file),
  projectSha256:await delivery.sha(p.target.projectPath),version:session.appVersion,target:p.target,queueProof:session.queueProof};
 if(p.sourceSha256&&p.sourceSha256!==source.sha256)deny('MEDIA_SOURCE_CHANGED');
 let rendered;
 if(direct){
  if(!store.useJobPaths)deny('DIRECT_JOB_PROOF_REQUIRED');
  const link=await require('./direct.cjs').prove(p,source.version);
  if(link.sha!==source.sha256||link.sha!==source.projectSha256)deny('AE_SAVED_SNAPSHOT_CHANGED');
  source.composition=link;source.type='ae-composition';
  rendered={duration:link.duration,fps:link.fps,rangeRestored:true};
 }else rendered=measured(await probe(store.root,file));
 return {kind:'media-encoder-export',mode:'exporter',status:'submitting',request:p,fingerprint:hash(p),
  monitorId,source,rendered,outputPath,presetSha256,lastProgressAt:Date.now()};
}
function bind(j,r){
 if(!r?.ok)deny(r?.code||'AME_WRAPPER_UNAVAILABLE');
 if(j.source.sessionId!==r.sessionId||r.monitorId!==j.monitorId||r.jobId!==j.monitorId)deny('AME_RECEIPT_MISMATCH');
 if(r.phase==='uncertain')deny('AME_SUBMISSION_UNCERTAIN');
 if(r.eventResults){
  const first=r.eventResults.split(',')[0];
  const phase=first==='Done!'?'completed':first==='Stopped!'?'canceled':'failed';
  if(phase!==r.phase||r.message!==first)deny('AME_WRAPPER_EVENT_MISMATCH');
 }
 if(j.source.composition){
  if(!r.direct||r.direct.guid!==j.source.composition.guid)deny('AME_RECEIPT_MISMATCH');
  j.direct=r.direct;
 }
 const result={...r,outputPath:j.renderPath,...j.rendered};
 if(r.phase==='completed'){
  const file=r.outputCount===2?delivery.mxfPair(j,r):r.resultPath,dir=path.dirname(j.renderPath);
  if(r.outputCount!==2&&(r.outputCount!==1||j.mxfSidecar||!file||!path.isAbsolute(file)))deny('AME_OUTPUT_LIST_UNVERIFIED');
  if(!jobs.equal(fs.realpathSync(path.dirname(file)),dir)||!jobs.equal(path.dirname(file),dir)||
     !fs.lstatSync(file).isFile()||!jobs.equal(file,fs.realpathSync(file))||
     path.extname(file).toLowerCase()!==path.extname(j.renderPath).toLowerCase())deny('AME_COMPLETION_OUTPUT_MISMATCH');
  if(!jobs.equal(file,j.renderPath)){
   // A differently named media file must still belong to our private stage.
   if(fs.existsSync(j.renderPath))deny('AME_COMPLETION_OUTPUT_MISMATCH');
   j.reservedStagePath=j.renderPath;
   j.renderPath=j.encoderGeneratedPath=file;
  }
  result.outputPath=result.resultPath=j.renderPath;
 }
 return result;
}
async function submit(store,file,host,j,permit){
 const p=j.request;
 const link=j.source.composition;
 const stage=jobs.stage(store.useJobPaths?p.target.projectPath:null,j.outputPath,'ame',store.jobOptions);
 j.renderPath=path.join(stage,path.basename(j.outputPath));
 if(link)await require('./direct.cjs').verify(j);
 if(await delivery.sha(link?p.target.projectPath:p.sourcePath)!==j.source.sha256||await delivery.sha(p.target.projectPath)!==j.source.projectSha256)deny('MEDIA_SOURCE_CHANGED');
 fingerprint({...p,presetSha256:j.presetSha256});
 const session=await host('mediaEncoder',{action:'encoder-status'});
 if(!session.ok||session.sessionId!==j.source.sessionId||session.batchStatus!=='stopped')deny('AME_QUEUE_CHANGED');
 if(store.useJobPaths&&require('./queue-proof.cjs').verify(j.source.version)!==j.source.queueProof)deny('AME_QUEUE_CHANGED');
 const exclusive=link&&p.enqueueOnly===false;
 if(exclusive)await require('./dedicated.cjs').assertExclusive(store.root,permit);
 atomic(file,j);
 const r=await host('mediaEncoder',{exclusive:!!exclusive,action:link?'composition-submit':'media-submit',monitorId:j.monitorId,encoderSession:j.source.sessionId,
    sourcePath:link?p.target.projectPath:p.sourcePath,directory:stage,presetPath:p.presetPath,...(link?{guid:link.guid,format:link.format,extension:path.extname(j.outputPath).toLowerCase()}:{})});
 return bind(j,r);
}
module.exports={preflight,prepare,submit,validate,bind,measured,resolveEncoder};
