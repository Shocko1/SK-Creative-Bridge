'use strict';
const {Store,read,hash}=require('../Pr/src/store.cjs');
const {snapshot}=require('../Pr/src/persistence.cjs');
const policy=require('./policy.cjs');
const {brief}=require('./outputs.cjs');
function batchProgress(current){
 if(current.action!=='pr.batch.insert')return null;
 const {id,target,requestHash}=current;
 policy.allowed(target.projectPath,'read');
 const store=new Store(policy.root,{useJobPaths:true}),file=store.journal(target,id,false);
 const record=read(file);
 if(!record||record.fingerprint!==requestHash)return null;
 const lastApplied=record.lastApplied??-1,lastSaved=record.lastSaved??-1;
 return {operationId:id,stage:record.stage,completed:record.status==='complete',lastApplied,lastSaved,
   appliedClips:lastApplied+1,savedClips:lastSaved+1,requestedClips:record.prepared?.clips?.length,
   waitingForReceipt:record.pendingIndex!=null,updatedAt:require('node:fs').statSync(file).mtimeMs};
}
async function resumeAppend(io,row,target,steps){
 const cur=row.current;
 if(!cur||cur.action!=='pr.batch.insert'||cur.step!==steps[row.count]?.id||row.phase!=='apply'||
    !['error','uncertain','interrupted','applying'].includes(row.status)||!target.documentId||
    steps.some(s=>s.action!=='pr.batch.insert'||s.input?.destination?.kind!=='append'||s.input.audio||s.input.markers))
  throw Error('RECONCILE_BEFORE_RESUME');
 const progress=batchProgress(cur);
 if(!progress||progress.completed||progress.waitingForReceipt||progress.appliedClips<1||
    !['appliedInMemory','saved'].includes(progress.stage))throw Error('RECONCILE_BEFORE_RESUME');
 const state=await io.state('pr');
 if(!state.connected||state.readiness==='busy'||!state.sessionId||
    ['documentId','sequenceId','projectPath'].some(k=>!target[k]||state[k]!==target[k]||cur.target[k]!==target[k]))
  throw Error('RESUME_TARGET_MISMATCH');
 return {current:cur,sessionId:state.sessionId,guard:{documentId:target.documentId,savedRevision:row.steps.findLast(s=>s.savedRevision)?.savedRevision}};
}
function isTransition(action){
 return /^pr\.(audio-transition\.(add|remove)|precision\.(add|update|remove)-transition)$/.test(action);
}
const nativeKinds={
 'pr.markers.add':'sequence-marker','pr.markers.change':'marker-change','pr.linked.cut':'linked-razor',
 'pr.captions.insert':'captions','pr.effects.add':'effects','pr.effects.set':'effects','pr.effects.remove':'effects',
 'pr.edit.set':'edit','pr.geometry.trim':'geometry','pr.tracks.move':'tracks','pr.control.apply':'control',
 'pr.timeline.place':'place','pr.items.remove':'timeline-item-remove','pr.items.ripple-delete':'ripple-delete',
 'pr.items.clone-video':'native-clone-video','pr.project.save':'project-save','pr.sequence.create-empty':'project-empty-sequence',
 'pr.project.rename-item':'project-rename-item','pr.project.move-item':'project-move-item',
 'pr.project.create-bin':'project-create-bin','pr.project.import-comp':'project-import-comp'
};
function kindFor(action){
 if(action.startsWith('pr.precision.')||action==='pr.audio.duck-audio')return 'precision-edit';
 if(action==='pr.audio-transition.add'||action==='pr.audio-transition.remove')return 'native-audio-transition';
 if(action.startsWith('pr.library.'))return 'project-library';
 if(action.startsWith('pr.advanced.'))return 'pr-advanced';
 return nativeKinds[action];
}
function captionHashes(p){
 const fs=require('node:fs'),crypto=require('node:crypto');
 const digest=(file,max)=>{
  const actual=policy.allowed(file,'read');
  if(!fs.statSync(actual).isFile()||fs.statSync(actual).size>max)throw Error('INVALID_CAPTION_ARTIFACT');
  return crypto.createHash('sha256').update(fs.readFileSync(actual)).digest('hex');
 };
 return {contentHash:digest(p.sourcePath,1048576),reviewHash:digest(p.reviewPath,16777216)};
}
function matches(record,current,expected){
 if(!record||record.status!=='complete'||expected&&record.kind!==expected||
    record.operationId&&record.operationId!==current.id)return false;
 if(expected==='captions'||expected==='effects'){
  const {request}=record;
  if(record.stage!=='savedVerified'||!request||request.operationId!==current.id||hash(request)!==current.requestHash)
   return false;
  if(expected==='captions'){
   const {contentHash,reviewHash,review}=record;
   if(!record.result?.ok||!review||!current.captionHashes||contentHash!==current.captionHashes.contentHash||
      reviewHash!==current.captionHashes.reviewHash||record.fingerprint!==hash({request,contentHash,reviewHash,review}))return false;
   const live=captionHashes(request);
   if(contentHash!==live.contentHash||reviewHash!==live.reviewHash)throw Error('CAPTION_REVIEW_CHANGED');
   return true;
  }
  if(!record.receipt||request.action!==current.action.split('.').pop())return false;
 }
 return record.fingerprint===current.requestHash;
}
function reconcileNative(current){
 const {target,action,id,requestHash}=current;
 const expected=kindFor(action);
 if(!expected&&action!=='pr.batch.insert')return null;
 policy.allowed(target.projectPath,'read');
 const store=new Store(policy.root,{useJobPaths:true});
 const key=/^pr\.(library|project)\./.test(action)||action==='pr.sequence.create-empty'?{...target,sequenceId:'project-panel'}:target;
 const record=read(store.journal(key,id,false));
 if(!matches(record,current,expected))return null;
 const evidence=record.saveEvidence||record.result?.saveEvidence;
 const disk=evidence?.after;
 if(!disk?.sha256)return null;
 if(snapshot(target.projectPath).sha256!==disk.sha256)throw Error('PROJECT_DISK_CHANGED');
 if(record.kind==='sequence-marker'&&record.marker)return {status:'success',verified:true,saved:true,operationId:id,...record.marker,saveEvidence:record.saveEvidence};
 if(record.kind==='linked-razor'&&action==='pr.linked.cut')return {status:'success',verified:true,saved:true,operationId:id,saveEvidence:record.saveEvidence};
 if(expected&&expected!=='sequence-marker'){
  const details=record.result||record.receipt||{};
  return {...brief(details),status:'success',verified:true,saved:true,operationId:id,
    checkpointId:record.checkpointId||details.checkpointId,afterRevision:record.afterRevision??details.afterRevision,
    saveEvidence:evidence,changed:record.changes?.length??details.changed};
 }
 if(action==='pr.batch.insert'&&record.lastApplied===record.lastSaved&&record.lastSaved===record.receipts?.length-1){
  const last=record.receipts.at(-1);
  return {status:'success',verified:true,saved:true,operationId:id,clipCount:record.receipts.length,
   lastClipEnd:last.actualVideoEnd,appendEnd:last.appendEnd??last.actualVideoEnd,saveEvidence:record.saveEvidence};
 }
 return null;
}
function acknowledge(ledger,p,current,receipt){
 const fresh=ledger.get(p);
 if(fresh.current?.id!==current.id||fresh.current?.requestHash!==current.requestHash)return fresh;
 if(receipt.operationId!==current.id||!receipt.verified||receipt.status!=='success')return fresh;
 const next={step:current.step,operationId:current.id,action:current.action,...brief(receipt)};
 if(fresh.steps.some(step=>step.operationId===current.id))throw Error('RECOVERY_REQUIRED');
 fresh.steps.push(next);
 fresh.count++;
 if(current.access==='edit'){
  fresh.progress??={edits:0,clips:0,cuts:0,transitions:0};
  fresh.progress.edits++;
  fresh.progress.clips+=receipt.clipCount||0;
  if(current.action==='pr.linked.cut')fresh.progress.cuts++;
  if(isTransition(current.action))fresh.progress.transitions++;
  if(receipt.saved)fresh.progress.lastSavedStep=current.step;
 }
 if(receipt.afterRevision!=null)fresh.afterRevision=receipt.afterRevision;
 fresh.status=(fresh.stepCount??(fresh.stage==='single'?1:Infinity))===fresh.count?'success':'partial';
 delete fresh.current;delete fresh.problem;delete fresh.code;
 ledger.commit(fresh);
 return fresh;
}
function continuation(row,target){
 const saved=row.steps.findLast(s=>s.savedRevision);
 if(saved&&target.projectPath&&/\.prproj$/i.test(target.projectPath)){
  policy.allowed(target.projectPath,'read');
  if(snapshot(target.projectPath).sha256!==saved.savedRevision)throw Error('PROJECT_DISK_CHANGED');
 }
 return hash(row.steps.map(s=>s.step));
}
module.exports={isTransition,resumeAppend,reconcileNative,batchProgress,acknowledge,continuation,captionHashes};
