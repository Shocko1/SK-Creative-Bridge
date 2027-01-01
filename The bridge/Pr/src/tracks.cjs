'use strict';
const {atomic,read,hash}=require('./store.cjs'),{target}=require('./editing.cjs');
const clock=()=>Number(process.hrtime.bigint())/1e6;
function trackIndex(v){return Number.isInteger(v)&&v>=0&&v<=63;}
function validate(p){
 target(p);if(!['inspect','move','move-track','verify-pending'].includes(p.action))throw Error('INVALID_TRACK_ACTION');if(p.action==='inspect')return p;
 if(typeof p.operationId!=='string'||!p.operationId||p.operationId.length>200||typeof p.revision!=='string'||!p.revision)throw Error('INVALID_TRACK_MOVE');
 if(p.action==='verify-pending')return p;
 if(p.action==='move-track'){if(!['video','audio'].includes(p.mediaType)||!trackIndex(p.fromTrack)||!trackIndex(p.toTrack)||p.fromTrack===p.toTrack||p.operations!==undefined)throw Error('INVALID_WHOLE_TRACK_MOVE');return p;}
 if(!Array.isArray(p.operations)||!p.operations.length||p.operations.length>100)throw Error('INVALID_TRACK_MOVE');
 const ids=new Set();for(const op of p.operations){if(op.type==='caption')throw Error('CAPTION_TRACK_MOVE_API_UNAVAILABLE');if(typeof op.nodeId!=='string'||!op.nodeId||ids.has(op.nodeId)||!trackIndex(op.toTrack))throw Error('INVALID_TRACK_MOVE_ITEM');if(Object.keys(op).some(k=>!['nodeId','toTrack'].includes(k)))throw Error('UNKNOWN_TRACK_MOVE_FIELD');ids.add(op.nodeId);}return p;
}
async function execute(store,host,p){let release,file;const started=clock(),timingsMs={};
 const step=async(name,fn)=>{const t=clock();try{return await fn();}finally{timingsMs[name]=Math.round((clock()-t)*100)/100;}};
 try{
  validate(p);release=store.lock();if(p.action==='inspect'){const r=await step('inspect',()=>host('tracksInspect',p));if(!r.ok)throw Error(r.code);r.revision=hash(r.baseline);delete r.baseline;return {status:'success',...r};}
  file=store.journal(p.target,p.operationId);const fingerprint=hash(p),old=read(file);let prepared,replayed=false;
  if(p.action==='verify-pending'){
   if(!old||old.kind!=='tracks'||old.status!=='applying'||!old.prepared)throw Error('NO_PENDING_TRACK_MOVE');
   const current=await step('inspectRecovery',()=>host('tracksInspect',{target:p.target}));if(!current.ok)throw Error(current.code);if(hash(current.baseline)!==p.revision)throw Error('STALE_TIMELINE');
   const checked=await step('verify',()=>host('tracksVerify',{target:p.target,prepared:old.prepared}));if(!checked.ok)throw Object.assign(Error(checked.code),{diagnostics:checked.diagnostics});
   const saved=await step('save',()=>host('save',{target:p.target}));if(!saved.ok)throw Error('SAVE_FAILED');old.saveEvidence=saved.saveEvidence||null;old.status='complete';old.recoveredByVerification=true;atomic(file,old);timingsMs.total=Math.round((clock()-started)*100)/100;
   return {status:'success',operationId:p.operationId,verified:true,recoveredByVerification:true,changed:old.prepared.changes.length,timingsMs,...store.report(p.target,p.operationId,{kind:'tracks',recoveredByVerification:true,timingsMs})};
  }
  if(old){if(old.kind!=='tracks'||old.fingerprint!==fingerprint)throw Error('OPERATION_CONFLICT');if(old.status!=='complete')throw Error('RECOVERY_REQUIRED');prepared=old.prepared;const v=await step('verifyReplay',()=>host('tracksVerify',{target:p.target,prepared}));if(!v.ok)throw Error(v.code);replayed=true;}
  else{
   let request=p;
   if(p.action==='move-track'){
    const t=await step('selectTrack',()=>host('timeline',{target:p.target}));if(!t.ok)throw Error(t.code);if(hash(t.baseline)!==p.revision)throw Error('STALE_TIMELINE');
    const items=t.items.filter(x=>x.type===p.mediaType&&x.track===p.fromTrack);if(!items.length)throw Error('SOURCE_TRACK_EMPTY');if(items.length>2000)throw Error('WHOLE_TRACK_OPERATION_TOO_LARGE');
    request={...p,operations:items.map(x=>({nodeId:x.nodeId,toTrack:p.toTrack}))};
   }
   prepared=await step('prepare',()=>host('tracksPrepare',request));if(!prepared.ok)throw Error(prepared.code);if(hash(prepared.baseline)!==p.revision)throw Error('STALE_TIMELINE');
   const journal={kind:'tracks',status:'applying',fingerprint,request:p,prepared};await step('journalIntent',()=>atomic(file,journal));
   const result=await step('apply',()=>host('tracksApply',{target:p.target,prepared}));if(!result.ok)throw Error(result.code);
   const checked=await step('verify',()=>host('tracksVerify',{target:p.target,prepared}));if(!checked.ok)throw Object.assign(Error(checked.code),{diagnostics:checked.diagnostics});
   const saved=await step('save',()=>host('save',{target:p.target}));if(!saved.ok)throw Error('SAVE_FAILED');
   journal.saveEvidence=saved.saveEvidence||null;journal.status='complete';journal.timingsMs={...timingsMs};await step('journalComplete',()=>atomic(file,journal));
  }
  const report=await step('report',()=>store.report(p.target,p.operationId,{kind:'tracks',changes:prepared.changes,replayed,timingsMs}));timingsMs.total=Math.round((clock()-started)*100)/100;
  return {status:'success',operationId:p.operationId,changed:prepared.changes.length,verified:true,replayed,adapter:'qe-native-move',timingsMs,...report};
 }catch(e){timingsMs.total=Math.round((clock()-started)*100)/100;return {status:'error',code:e.message,timingsMs,issuePath:store.error(e.message,e.message,{operationId:p&&p.operationId,journalPath:file,diagnostics:e.diagnostics})};}finally{if(release)release();}
}
module.exports={validate,execute};
