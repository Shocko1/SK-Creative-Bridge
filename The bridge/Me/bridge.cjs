'use strict';
const fs=require('fs'),path=require('path');
const {randomBytes}=require('crypto');
const {atomic,read,hash}=require('../Pr/src/store.cjs');
const {probeFile}=require('../Pr/src/media.cjs');
const production=require('../Pr/src/export.cjs');
const delivery=require('./delivery.cjs');
const media=require('./media.cjs');
const {presets,fingerprint}=require('./presets.cjs');
const observing=new Map(),scheduled=new Map(),submitting=new Set();
const terminal=['complete','failed','canceled','interrupted'];
const timeoutMs={submitting:60000,submitted:120000,queued:1800000,rendering:900000,verifying:1800000,ready:60000};
const call=(host,action,p={})=>host('mediaEncoder',{action,...p});
const equalPath=(a,b)=>typeof a==='string'&&path.resolve(a).toLowerCase()===path.resolve(b).toLowerCase();
function stalled(j,now=Date.now()){return now-j.lastProgressAt>(timeoutMs[j.status]||300000);}
async function response(j,replayed=false,root,probe){
 const base={...(j.source?.composition?{enqueueOnly:j.request.enqueueOnly!==false,direct:j.direct}:{}),...(j.mode==='exporter'?{identity:'encoderWrapper'}:{}),operationId:j.request.operationId,jobId:j.jobId??null,monitorId:j.monitorId,phase:j.status,cancellable:false,
  replayed,source:j.source,presetSha256:j.presetSha256,lastProgressAt:j.lastProgressAt,warning:j.warning};
 if(j.status==='complete'){
  if(!await delivery.intact(j))return {...base,status:'error',code:'EXPORT_OUTPUT_CHANGED'};
  try{await delivery.refreshContract(j,root,probe);}
  catch(e){return {...base,status:'error',code:e.code||e.message,details:e.details};}
  return {...base,status:'success',outputPath:j.outputPath,verified:true,sha256:j.sha256,...j.media,...j.report,sidecarFolder:j.sidecarFolder};
 }
 if(terminal.includes(j.status))return {...base,status:'error',code:j.code,message:j.message,details:j.details,recoveryOutputPath:j.renderPath};
 return {...base,status:'pending',hostProgress:j.progress??undefined,stalled:stalled(j),observationError:j.observationError};
}
function finish(store,file,j,status,code,message){
 Object.assign(j,{status,code,message,lastProgressAt:Date.now()});
 atomic(file,j);
 if(status!=='interrupted')delivery.release(store,j);
}
function terminalReceipt(phase){return ['completed','failed','canceled'].includes(phase);}
function identify(receipt,j){
 if(!receipt||!receipt.ok)throw Error(receipt?.code||'INVALID_AME_HOST_RECEIPT');
 if(receipt.sessionId!==j.source.sessionId||receipt.monitorId!==j.monitorId||
    !equalPath(receipt.outputPath,j.renderPath)||typeof receipt.jobId!=='string'||!receipt.jobId||
    (j.jobId&&j.jobId!==receipt.jobId))throw Error('AME_RECEIPT_MISMATCH');
 if(!Number.isFinite(receipt.duration)||receipt.duration<=0||!Number.isFinite(receipt.fps)||receipt.fps<=0)throw Error('INVALID_AME_HOST_RECEIPT');
 if(receipt.rangeRestored!==true)throw Error('EXPORT_RANGE_RESTORE_FAILED');
 j.jobId=receipt.jobId;
 j.rendered={duration:receipt.duration,fps:receipt.fps,rangeRestored:true};
}
async function poll(host,key,j){
 let timer;
 try{
  const deadline=new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('AME_OBSERVATION_TIMEOUT')),15000);timer.unref?.();});
  const r=await Promise.race([call(host,j.mode==='exporter'?'media-status':'status',key),deadline]);
  if(j.mode!=='exporter'||!r?.ok)return r;
  try{return media.bind(j,r)}catch(e){
   // Preserve bounded diagnostics even when the host's output list is rejected.
   if(r.sessionId===j.source?.sessionId&&r.monitorId===j.monitorId&&r.jobId===j.monitorId&&terminalReceipt(r.phase))
    j.encoderReceipt={events:r.eventResults,outputs:r.outputCount,batch:r.batchStatus,phase:r.phase};
   return {ok:false,terminalError:true,code:e.code||e.message}
  }
 }finally{clearTimeout(timer);}
}
function connectionError(file,j,error){
 const code=error.code||error.message||'AME_CONNECTION_UNAVAILABLE';
 if(j.observationError?.code!==code){
  j.observationError={code,since:Date.now()};
  atomic(file,j);
 }
}
async function observe(store,file,j,host,probe){
 if(terminal.includes(j.status)||submitting.has(file))return j;
 const key={monitorId:j.monitorId,jobId:j.jobId,sessionId:j.source?.sessionId};
 if(!key.sessionId){finish(store,file,j,'interrupted','AME_SESSION_UNKNOWN');return j;}
 if(!['ready','verifying'].includes(j.status)){
  let receipt;
  try{receipt=await poll(host,key,j);}catch(e){connectionError(file,j,e);return j;}
  if(receipt?.terminalError){finish(store,file,j,'interrupted',receipt.code);return j;}
  if(!receipt?.ok&&!['AME_JOB_RECEIPT_LOST','AME_SESSION_CHANGED'].includes(receipt?.code)){
   connectionError(file,j,Error(receipt?.code||'AME_STATUS_UNAVAILABLE'));return j;
  }
  try{identify(receipt,j);}catch(e){finish(store,file,j,'interrupted',e.message);return j;}
  const reconnected=!!j.observationError;
  delete j.observationError;
  if(j.mode==='exporter'&&terminalReceipt(receipt.phase))j.encoderReceipt={events:receipt.eventResults,outputs:receipt.outputCount,batch:receipt.batchStatus};
  if(receipt.phase==='failed'){finish(store,file,j,'failed','AME_RENDER_FAILED',receipt.message);}
  else if(receipt.phase==='canceled'){finish(store,file,j,'canceled','AME_RENDER_CANCELED',receipt.message);}
  else if(receipt.phase==='completed'){
   if(receipt.resultPath&&!equalPath(receipt.resultPath,j.renderPath)){
    finish(store,file,j,'failed','AME_COMPLETION_OUTPUT_MISMATCH');return j;
   }
   j.rendered.completionPath=receipt.resultPath||null;
   j.lastProgressAt=Date.now();
   j.status='verifying';
  }else if(['submitted','queued','rendering'].includes(receipt.phase)){
   if(j.status!==receipt.phase||j.progress!==receipt.progress){
    Object.assign(j,{status:receipt.phase,progress:receipt.progress,lastProgressAt:Date.now()});
    atomic(file,j);
   }else if(reconnected)atomic(file,j);
   return j;
  }else{connectionError(file,j,Error('AME_PHASE_UNRECOGNIZED'));return j;}
 }
 if(['ready','verifying'].includes(j.status)){
  try{
   if(j.mode==='exporter'&&j.status!=='ready'&&await delivery.sha(j.source.composition?j.request.target.projectPath:j.request.sourcePath)!==j.source.sha256)throw Error('MEDIA_SOURCE_CHANGED');
   await delivery.deliver(store,file,j,probe);
  }
  catch(e){
   if(e.recoverable){j.observationError={code:e.message,since:Date.now()};return j;}
   j.details=e.details;finish(store,file,j,'failed',e.code||e.message);
  }
 }
 if(terminal.includes(j.status)){
  try{await call(host,j.mode==='exporter'?'media-forget':'forget',{...key,jobId:j.jobId});}catch{} // A local receipt remains authoritative.
 }
 return j;
}
function check(store,file,host,probe){
 if(!observing.has(file)){
  const work=observe(store,file,read(file),host,probe).finally(()=>observing.delete(file));
  observing.set(file,work);
 }
 return observing.get(file);
}
function schedule(store,file,host,probe,delay=2000){
 if(scheduled.has(file))return;
 const timer=setTimeout(async()=>{
  scheduled.delete(file);
  try{
   const j=await check(store,file,host,probe);
   if(!terminal.includes(j.status))schedule(store,file,host,probe,
    j.observationError||stalled(j)?Math.min(60000,delay*2):j.status==='queued'?5000:2000);
  }catch(e){
   if(e.code!=='ENOENT'&&fs.existsSync(file))schedule(store,file,host,probe,60000);
  }
 },delay);
 timer.unref?.();
 scheduled.set(file,timer);
}
// Only journals in this store's identity-scoped layout can reattach to a live session.
function resume(store,host,probe=probeFile){
 if(store.recorder)store=store.recorder('me');
 const roots=store.operationRoots?store.operationRoots('me'):[path.join(store.runtime,'operations')];
 let count=0;
 const folders=dir=>fs.readdirSync(dir,{withFileTypes:true}).filter(x=>x.isDirectory()&&/^[a-f0-9]{24}$/.test(x.name)).map(x=>path.join(dir,x.name));
 for(const root of roots)if(fs.existsSync(root))for(const project of folders(root))for(const seq of folders(project))for(const entry of fs.readdirSync(seq,{withFileTypes:true})){
  if(!entry.isFile()||!/^[a-f0-9]{64}\.json$/.test(entry.name))continue;
  const file=path.join(seq,entry.name);
  try{
   const j=read(file);
   if(j?.kind!=='media-encoder-export'||terminal.includes(j.status)||j.fingerprint!==hash(j.request)||
      store.journal(j.request.target,j.request.operationId)!==file)continue;
   if(!scheduled.has(file)){schedule(store,file,host,probe,100+25*count);count++;}
  }catch(e){try{store.error('AME_JOURNAL_UNREADABLE','Could not attach observer',{file,code:e.code});}catch{}}
 }
 return count;
}
async function transcode(store,file,host,p,probe){
 const unlock=store.lock();
 try{
  if(read(file))throw Error('OPERATION_CONFLICT');
  // Reject invalid output paths and missing grants before opening a new encoder.
  // prepare repeats the checks once the process is ready.
  media.preflight(store,p);
   const permit=p.action==='composition'&&p.enqueueOnly===false&&p.dedicated===true&&store.useJobPaths?
     await require('./dedicated.cjs').acquire(store.root,p):null;
   const j=await media.prepare(store,host,p,probe);
  delivery.reserve(store,j);
  submitting.add(file);
  try{
   const receipt=await media.submit(store,file,host,j,permit);
   identify(receipt,j);
   j.status='submitted';j.lastProgressAt=Date.now();atomic(file,j);
  }catch(e){
   if(!fs.existsSync(file)){delivery.release(store,j);throw e;}
   if(['AME_QUEUE_BUSY','AME_INPUT_MISSING','AME_NOT_RUNNING','AME_SESSION_CHANGED','AME_MULTIPLE_SESSIONS','AME_DISCOVERY_UNVERIFIED','AME_VERSION_UNVERIFIED'].includes(e.message)){
    finish(store,file,j,'failed',e.message);return response(j);
   }
   if(['AME_RECEIPT_MISMATCH','AME_COMPLETION_OUTPUT_MISMATCH','AME_OUTPUT_LIST_UNVERIFIED','AME_SUBMISSION_UNCERTAIN'].includes(e.message)){
    finish(store,file,j,'interrupted',e.message);return response(j);
   }
   connectionError(file,j,e);
  }finally{submitting.delete(file)}
  schedule(store,file,host,probe,750);
  return response(j);
 }finally{unlock()}
}
async function enqueue(store,file,host,p,probe){
 const unlock=store.lock();
 try{
  if(read(file))throw Error('OPERATION_CONFLICT');
  if(p.startQueue===true)throw Error('AME_SHARED_QUEUE_UNSAFE');
  const details=await call(host,'capabilities');
  if(!details?.ok)throw Error(details?.code||'AME_PREMIERE_API_UNAVAILABLE');
  const outputPath=production.renderOutput(store.root,p);
  if(fs.existsSync(outputPath))throw Error('EXPORT_OUTPUT_EXISTS');
  const identity=await delivery.preflight(host,p);
  let encoderRunning=false,queue;
  if(store.useJobPaths){
   // Never activate a sleeping editor or start a shared queue.
   const discovery=require('../shared/adobe-discovery.cjs'),editor=discovery.select(discovery.discover(),'me');
   if(!editor.processCheck)throw Error('AME_PROCESS_IDENTITY_UNKNOWN');
   if(!editor.pid)throw Error('AME_LAUNCH_REQUIRED');
   queue=await require('./queue-proof.cjs').observe(host,editor.version);
   encoderRunning=true;
  }
  const monitorId=randomBytes(20).toString('hex');
  const j={kind:'media-encoder-export',status:'submitting',request:p,fingerprint:hash(p),monitorId,outputPath,
   ...identity,lastProgressAt:Date.now()};
  delivery.reserve(store,j);
  try{
   const stage=require('../shared/workspace.cjs').stage(store.useJobPaths?p.target.projectPath:null,outputPath,'ame',store.jobOptions);
   j.renderPath=path.join(stage,path.basename(outputPath));
   fingerprint({...p,presetSha256:j.presetSha256});
   if(queue)j.queue=await require('./queue-proof.cjs').observe(host,queue.version,queue);
   atomic(file,j);
  }catch(e){delivery.release(store,j);throw e;}
  submitting.add(file);
  try{
   let receipt;
   try{
    receipt=await call(host,'submit',{monitorId,encoderRunning,encoderSession:j.queue?.sessionId,target:p.target,sessionId:j.source.sessionId,documentId:j.source.documentId,requireSaved:p.requireSaved!==false,range:p.range,presetPath:p.presetPath,outputPath:j.renderPath});
   }catch(e){
    connectionError(file,j,e);
    schedule(store,file,host,probe);
    return response(j); // Reattach by monitorId even when the submit reply was lost.
   }
   try{identify(receipt,j);}catch(e){finish(store,file,j,'interrupted',e.message);return response(j);}
   j.status='submitted';j.lastProgressAt=Date.now();
   atomic(file,j);schedule(store,file,host,probe);
   return response(j);
  }finally{submitting.delete(file);}
 }finally{unlock();}
}
async function execute(store,host,p,probe=probeFile){
 try{
  if(p?.action==='presets')return await presets(p);
  if(p?.action==='plan-transfer')return require('./transfer.cjs').plan(p);
  if(p?.action==='resume')return {status:'success',attached:resume(store,host,probe)};
  if(p?.action==='encoder-status'){
   const d=await call(host,'encoder-status');
   return d?.ok?{status:'success',...d}:{status:'error',code:d?.code||'AME_STATUS_UNAVAILABLE'};
  }
  if(p?.action==='capabilities'){
   const d=await call(host,'capabilities');
   if(!d?.ok)return {status:'error',code:d?.code||'AME_PREMIERE_API_UNAVAILABLE'};
   // These are adapter modes. No encoder launch, project inspection or permission
   // to start a batch can be inferred from this read. Live preflight remains mandatory.
   const link=require('../shared/compatibility-matrix.json').afterEffects.directComposition;
   const policy=require('../shared/build-matrix.cjs');
   const hostVersion=policy.normalizeBuild(d.version);
   // Some host replies omit the patch. A short prefix can list candidates, never grant a write.
   const candidates=link.verifiedPairs.filter(v=>hostVersion&&(v.premiere===hostVersion||v.premiere.startsWith(hostVersion+'.')));
   const direct=d.bridgeTalk===true&&policy.matchesAny(hostVersion,link.eligibleFamilies);
   const dedicated=direct&&link.dedicatedMode==='verified-closed-start';
   return {status:'success',integration:'premiere-cep-ame',premiereVersion:d.version,sessionId:d.sessionId,
    bridgeTalk:d.bridgeTalk,encoderTarget:d.encoderTarget,backgroundRender:true,perJobProgress:true,cancellable:false,queueStartSupported:false,sharedQueueControls:false,
    presets:true,standaloneUXP:false,directComposition:direct,directEnqueue:direct?'verified-pair-only':false,
    directVerified:false,requiresExactPresetAndBuilds:true,
    dedicatedStartSupported:dedicated,requiresPreflight:true,
    ...(direct?{compositionAction:link.action,verifiedPairs:candidates.map(({afterEffects,mediaEncoder,premiere,format,videoCodec,presetSha256,modes})=>
     ({afterEffects,mediaEncoder,premiere,format,videoCodec,presetSha256,modes})),existingSession:{enqueueOnly:true,automaticStart:false}}:{}),
    ...(dedicated?{dedicatedStart:{dedicated:true,enqueueOnly:false,requires:link.dedicatedEvidence.requires,
     blockedByRunningEncoder:!!d.encoderTarget}}:{})};
  }
  if(!['status','enqueue','cancel','transcode','composition'].includes(p?.action))throw Error('INVALID_AME_ACTION');
  production.validate({...p,action:p.action==='enqueue'?'start':'status'});
  if(p.action==='enqueue'&&p.startQueue!==undefined&&typeof p.startQueue!=='boolean')throw Error('INVALID_AME_QUEUE_POLICY');
  if(store.recorder)store=store.recorder('me');
  const file=store.journal(p.target,p.operationId);
  const previous=read(file);
  if(!previous){
   if(p.action==='transcode'||p.action==='composition')return await transcode(store,file,host,p,probe);
   if(p.action!=='enqueue')throw Error('AME_JOB_NOT_FOUND');
   return await enqueue(store,file,host,p,probe);
  }
  if(previous.kind!=='media-encoder-export'||(['enqueue','transcode','composition'].includes(p.action)&&previous.fingerprint!==hash(p)))throw Error('OPERATION_CONFLICT');
  if(p.action==='cancel')return {status:'error',code:'AME_PER_JOB_CANCEL_UNAVAILABLE',operationId:p.operationId,jobId:previous.jobId??null,cancellable:false};
  const j=await check(store,file,host,probe);
  if(!terminal.includes(j.status))schedule(store,file,host,probe);
  return await response(j,['enqueue','transcode','composition'].includes(p.action),store.root,probe);
 }catch(e){return {status:'error',code:e.code||e.message};}
}
module.exports={execute,resume,stalled};

