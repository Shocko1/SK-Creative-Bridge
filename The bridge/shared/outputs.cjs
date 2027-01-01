'use strict';
const fs=require('node:fs'),path=require('node:path');
const {hash,atomic,clean}=require('../Pr/src/store.cjs'),jobs=require('./workspace.cjs'),policy=require('./policy.cjs');
const {seconds}=require('../Pr/src/markers.cjs');
const outputFields=['sha256','projectGuid','itemGuid','eligible','identical','sourceUnchanged','tabRestored','classification','coverage','windowCount','frameSlips','failures','createdLayerId','solutionSha256','frameCount','mode','requiresReview','sequenceId','activeSequenceId','projectPath','projectId','documentId','revision','previewRevision','afterRevision','startTicks','endTicks','itemId','binId','compId','layerId','checkpointId','outputPath','jobId','name','id','start','end','duration','nodeId','pid','coldLaunchFocusFree','alreadyRunning','minimized','openFocusFree','appendEnd','lastClipEnd','guid','timeTicks'];
function scalar(result,key){
 const v=result[key]??result.item?.[key]??result.sequence?.[key]??result.project?.[key]??result.target?.[key];
 if(['string','number','boolean'].includes(typeof v))return v;
 if(key==='compId')return result.composition?.id;
 if(key==='layerId'&&result.layerIds?.length===1)return result.layerIds[0];
 if(key==='itemId'||key==='binId')return result.item?.id;
}
function brief(result){
 const data={};
 for(const key of [...outputFields,'keyCount','groupCount','batchCount','intervalCount','reductionDb','retained','matches','integratedLufs','truePeakDbtp','rangeLu','silent','belowGate','sampleRate','channels','streamIndex','status','code','stage','job','verified','replayed','saved','reportPath','totalItems','nextOffset','closed','restoredPath','state','jobStatus','lastApplied','lastSaved','clipCount','verifiedClips','changed','persistence','dirty','stalled','hostProgress','phase','hooksReleased','focusFree','foregroundAtEnd','foregroundKind','blockingDialog','dispatched','preview','hostChecked','total','count','warning','elapsedMs','issuePath','connectionError','batchStatus','encoderTarget','mediaExport','identity','appVersion','cancellable','readiness']){
  const v=scalar(result,key);
  if(v!==undefined&&typeof v!=='object')data[key]=typeof v==='string'&&v.length>1200?v.slice(0,1200):v;
 }
 if(Array.isArray(result.items))data.items=result.items.length;
 if(result.verification&&result.intended)data.previewEvidence={level:result.verification,
  action:result.intended.action,count:result.intended.count,cues:result.intended.cueCount};
 if(Array.isArray(result.frames)){
  data.frames=result.frames.length;
  data.decoded=result.receipts?.filter(f=>f.decoded).length;
  if(result.frames.length===1)data.outputPath=result.frames[0].outputPath;
 }
 if(result.connection)data.connected=!!result.connection.connected;
 if(result.value&&['number','boolean','string'].includes(typeof result.value.stored))data.value=String(result.value.stored).slice(0,240);
 if(result.saveEvidence?.after?.sha256)data.savedRevision=result.saveEvidence.after.sha256;
 if(result.observationError?.code)data.observationError=result.observationError.code;
 if(result.errors?.length)data.exceptions=result.errors.length;
 return clean(data);
}
function frames(target,raw,op,phase){
 const p={...raw};
 if(p.frames!==undefined&&(p.timeTicks!==undefined||p.outputPath!==undefined))throw Error('CHOOSE_FRAME_OR_BATCH');
 if(!p.frames){
  const at=seconds(p.timeTicks);
  delete p.timeTicks;
  let outputPath=p.outputPath;delete p.outputPath;
  if(!outputPath){
   const project=policy.allowed(target.projectPath,'export');
   const root=jobs.job(project,{requireGrant:true});
   const folder=jobs.safe(root,'SK Temporary','Frames');
   if(phase==='apply')fs.mkdirSync(folder,{recursive:true});
   // During preview, validate permissions against the existing job without making a directory.
   outputPath=path.join(phase==='apply'?folder:root,'frame-'+hash(op).slice(0,24)+'.png');
   if(!policy.inside(policy.scratch,project))p.outputRoot=root;
  }
  p.frames=[{seconds:at,outputPath}];
 }
 p.frames=p.frames.map(f=>{
  if(f.timeTicks===undefined)return f;
  if(f.seconds!==undefined)throw Error('AMBIGUOUS_FRAME_TIME');
  const {timeTicks,...rest}=f;
  return {...rest,seconds:seconds(timeTicks)};
 });
 if(!p.frames.length||p.frames.some(f=>!Number.isFinite(f.seconds)||f.seconds<0||typeof f.outputPath!=='string'||!f.outputPath.toLowerCase().endsWith('.png')))throw Error('INVALID_FRAME_BATCH');
 p.width=p.width??640;p.height=p.height??360;
 return p;
}
function detailed(result,op,target){
 const data=clean(result);
 const bytes=Buffer.byteLength(JSON.stringify(data));
 if(bytes<150*1024)return data;
 // Never write detailed read results to a directory with read-only access.
 if(target?.projectPath){
  try{
   let project;
   for(const mode of ['edit','export'])try{project=policy.allowed(target.projectPath,mode);break}catch{}
   if(project){
    const root=jobs.job(project,{requireGrant:true,create:true});
    const file=jobs.safe(root,'SK Logs','Reports','Details',hash([op,data])+'.json');
    if(!fs.existsSync(file))atomic(file,data);
    return {...brief(data),bytes,detailPath:file,hint:'Read the relevant section locally or request a smaller page.'};
   }
  }catch{}
 }
 return {...brief(data),bytes,warning:'DETAIL_TOO_LARGE',hint:'Use offset and limit to request a smaller page.'};
}
function summary(row){
 const hints={MARKER_NOT_FOUND:'Check the exact name with pr.markers.list.',MARKER_NAME_AMBIGUOUS:'More than one marker matches. Choose a unique marker before extracting a frame.',
  TRANSPORT_LOST_AFTER_SEND:'Inspect the original operation ID before any retry.',RECOVERY_REQUIRED:'Reconcile the existing operation before another write.',
  ATTACHED_ONLY_WINDOW_CHANGE:'Nothing sent. Keep this ID. Once a possible interruption is authorized, recheck the live target and use resumeWithWindows or --resume-with-windows.',
  ATTACHED_ONLY_NOT_READY:'Check the editor session, minimized window and foreground. Resume this operation when ready.',
  QUIET_START_REQUIRES_RUNNING_EDITOR:'Nothing launched. Resume the same request when the intended editor is running and minimized.',
  QUIET_WINDOW_REQUIRED:'Nothing sent. Check the editor identity, foreground and dialogs before resuming.',
  DESKTOP_FULLSCREEN_OR_PRESENTING:'Nothing sent. Wait until the game or presentation ends, then resume the same operation.',
  DESKTOP_UNVERIFIED:'Nothing sent. Check the interactive desktop before resuming.',
  DESKTOP_IN_USE:'This step was not sent. Resume the same plan when the desktop is idle.',
  EDITOR_NOT_MINIMIZED_OR_BLOCKED:'Inspect the current window. Resume the same plan when the editor is minimized without a dialog.',
  STEP_OUTPUT_MISSING:'Inspect the source step. The dependent action was not sent.'};
 return {status:row.status,operationId:row.operationId,phase:row.phase,count:row.count,stage:row.stage,code:row.code,
  ...(row.history?{history:require('./operation-history.cjs').status(row)}:{}),
  last:row.steps.at(-1),afterRevision:row.afterRevision,updatedAt:row.updatedAt,progress:row.progress,problem:row.problem,
  hint:hints[row.code],...(row.windowWarning?{windowWarning:row.windowWarning}:{}),...(row.pages>1?{pages:row.pages,part:row.part}:{}),...(row.estimated?{estimated:row.estimated}:{})};
}
module.exports={scalar,outputFields,brief,frames,detailed,summary};
