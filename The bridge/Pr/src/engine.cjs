'use strict';
const {hash,atomic,read}=require('./store.cjs');
const proof=require('./batch-proof.cjs');
const now=()=>Number(process.hrtime.bigint())/1e6;
function fail(code,message){throw Object.assign(Error(message),{code});}
function validate(p){
 if(!p||typeof p!=='object'||!p.target||typeof p.target.projectPath!=='string'||!p.target.projectPath||typeof p.target.sequenceId!=='string'||!p.target.sequenceId)fail('INVALID_TARGET','Exact saved project path and sequenceId are required.');
 if(typeof p.operationId!=='string'||!p.operationId||p.operationId.length>200)fail('INVALID_OPERATION','operationId must be a nonempty string of at most 200 characters.');
 if(!Array.isArray(p.clips)||!p.clips.length||p.clips.length>500)fail('INVALID_CLIPS','Provide 1–500 clips.');
 if(!p.destination||!['seconds','marker','append'].includes(p.destination.kind))fail('INVALID_DESTINATION','Explicit seconds, marker, or append destination required.');
 if(p.destination.kind==='seconds'&&(!Number.isFinite(p.destination.seconds)||p.destination.seconds<0))fail('INVALID_DESTINATION','seconds must be a nonnegative number.');
 if(p.destination.kind==='marker'&&(typeof p.destination.name!=='string'||!p.destination.name))fail('INVALID_DESTINATION','A unique marker name is required.');
 if(p.destination.kind==='append'&&(!Number.isFinite(p.destination.expectedEnd)||p.destination.expectedEnd<0))fail('INVALID_DESTINATION','Append requires the current appendEnd from /timeline.');
 if(p.destination.offsetSeconds!==undefined&&!Number.isFinite(p.destination.offsetSeconds))fail('INVALID_DESTINATION','Marker offsetSeconds must be numeric.');
 for(const c of p.clips){if(!c||typeof c.sourcePath!=='string'||!c.sourcePath||!Number.isFinite(c.in)||!Number.isFinite(c.out)||c.in<0||c.out<=c.in)fail('INVALID_RANGE','Every clip requires sourcePath and a valid numeric in/out range.');}
 if(p.markers!==undefined&&typeof p.markers!=='boolean')fail('INVALID_MARKERS','markers must be boolean.');
 if(p.audio!==undefined){const a=p.audio;if(!a||typeof a!=='object'||!Number.isInteger(a.trackCount)||a.trackCount<1||a.trackCount>32)fail('INVALID_AUDIO','Explicit audio policies require trackCount (1–32).');
 if(a.channelMap!==undefined&&(!Array.isArray(a.channelMap)||(a.channelMap.length!==a.trackCount*2&&!(a.trackCount===1&&a.channelMap.length===6))||a.channelMap.some(x=>!Number.isInteger(x)||x<0||x>=a.channelMap.length)||new Set(a.channelMap).size!==a.channelMap.length))fail('INVALID_AUDIO','channelMap must be a permutation of all stereo source channels or a single 5.1 stream.');
 if(a.tracks!==undefined&&(!Array.isArray(a.tracks)||a.tracks.some(t=>!t||!Number.isInteger(t.index)||t.index<0||t.index>=a.trackCount||(t.level!==undefined&&(t.gainDb!==undefined||!Number.isFinite(t.level)||t.level<0||t.level>1))||(t.remove===true&&(t.mute!==undefined||t.gainDb!==undefined||t.level!==undefined))||(t.gainDb!==undefined&&(!Number.isFinite(t.gainDb)||t.gainDb< -96||t.gainDb>15))||(t.mute!==undefined&&typeof t.mute!=='boolean')||(t.remove!==undefined&&typeof t.remove!=='boolean'))||new Set(a.tracks.map(t=>t.index)).size!==a.tracks.length))fail('INVALID_AUDIO','Invalid or duplicated audio track policies.');}
 return p;
}
function bounded(p,plan,index,previousEnd,max){
 const {clips,...props}=p,{clips:bounds,...settings}=plan;
 let count=Math.min(max,clips.length-index);
 while(count>0){
  const part={...props,previousEnd,indexOffset:index,clips:clips.slice(index,index+count),prepared:{...settings,clips:bounds.slice(index,index+count)}};
  if(Buffer.byteLength(JSON.stringify(part))<=64*1024)return part;
  count--;
 }
 fail('CHUNK_PAYLOAD_TOO_LARGE','One clip exceeds the host budget.');
}
class Engine{
 constructor(store,host){this.store=store;this.host=host;this.queue=Promise.resolve();}
 execute(p,guard){const task=this.queue.then(()=>this.run(p,guard));this.queue=task.catch(()=>{});return task;}
 async run(p,guard){let release,report,journalPath,verifiedSave,details={receipts:[]},target=p&&p.target,id=p&&p.operationId;
 const timingsMs={preflight:0,insertion:0,clipReadback:0,verification:0,save:0};
 const measured=async (key,action,payload)=>{const start=now();try{return await this.host(action,payload);}finally{timingsMs[key]+=now()-start;}};
 try{
  validate(p);release=this.store.lock();const file=this.store.journal(target,id),fingerprint=hash(p),previous=read(file);journalPath=file;
  if(previous&&previous.fingerprint!==fingerprint)fail('OPERATION_CONFLICT','This operationId was already used with different instructions.');
  if(guard&&!previous)fail('RECOVERY_REQUIRED','Missing native journal.');
  if(previous&&previous.status!=='complete'&&!guard)fail('RECOVERY_REQUIRED','Interrupted or partial operation: inspect existing clips before any retry.');
  const mapping=require('./surround-map.cjs');
  let material=p,channelRouting;
  if(mapping.requested(p)){
   if(previous&&!previous.channelRouting)fail('ROUTING_EVIDENCE_MISSING','Check prior channel mapping before resuming.');
   if(!previous){
    const check=await measured('preflight','preflight',p);
    if(!check?.ok)fail(check?.code||'PREFLIGHT_FAILED','Surround destination preflight failed.');
   }
   const selected=await mapping.prepare(this.store,p,previous?.channelRouting);
   material=selected.material;channelRouting=selected.rows;
  }
  if(previous?.status==='complete'){
   const check=await measured('verification','verify',{target,receipts:previous.receipts});if(!check.ok)fail('VERIFICATION_FAILED','Previously inserted clips changed; no duplicate insertion performed.');details={replayed:true,receipts:previous.receipts,verification:check};
  }else{
   let journal,baseline;
   const native=this.store.useJobPaths;
   const bound=guard?{...target,documentId:guard.documentId}:target;
   const verify=async()=>{
    const readback=await measured('verification','verify',native?{target:bound,snapshotOnly:true}:{target,receipts:journal.receipts,baseline});
    const checked=native?proof.compare(readback,journal.receipts,journal.beforeRevision):readback;
    if(!checked.ok)proof.refuse('VERIFICATION_FAILED',{failures:checked.failures,code:checked.code,line:checked.line});
    return checked;
   };
   const checkpoint=async i=>{
    await verify();
    journal.stage='saving';atomic(file,journal);
    const saved=await measured('save','save',{target:bound});if(!saved.ok)fail(saved.code||'SAVE_FAILED','Verified batch could not be saved.');
    journal.lastSaved=i-1;journal.stage='saved';verifiedSave=journal.saveEvidence=saved.saveEvidence||null;atomic(file,journal);
   };
   if(guard){
    if(!native)proof.refuse('RECOVERY_REQUIRED');
    const n=proof.boundary(previous,p,guard);
    journal=previous;
    const current=await verify();
    if(current.appendEnd!==journal.receipts[n-1].appendEnd)proof.refuse('STALE_APPEND_END');
    if(n<p.clips.length){
     const remaining=await measured('preflight','preflight',{...material,target:bound,clips:material.clips.slice(n),destination:{kind:'append',expectedEnd:current.appendEnd}});
     if(!remaining.ok||remaining.fps!==journal.prepared.fps||hash(remaining.clips)!==hash(journal.prepared.clips.slice(n)))
      proof.refuse('PREPARED_TIMING_CHANGED');
    }
    journal.resumeCount=(journal.resumeCount||0)+1;
    journal.resumedAfter=n;
    journal.sourceRevision=proof.sourceRevision(p);
    if(journal.lastApplied>journal.lastSaved)await checkpoint(n);
   }else{
    const tracking=native?{startRevision:require('./persistence.cjs').snapshot(target.projectPath).sha256,sourceRevision:proof.sourceRevision(p)}:{};
    const prepared=await measured('preflight','preflight',material);if(!prepared.ok)fail(prepared.code||'PREFLIGHT_FAILED',prepared.message||'Preflight failed.');
    if(prepared.probeMs!==undefined){timingsMs.sourceProbe=prepared.probeMs;timingsMs.preflight=Math.max(0,timingsMs.preflight-prepared.probeMs);}
    const {baseline:items,...settings}=prepared;baseline=items;
    journal={schemaVersion:2,target,operationId:id,fingerprint,lastApplied:-1,lastSaved:-1,beforeRevision:hash(baseline??null),status:'applying',receipts:[],prepared:settings,...(channelRouting?{channelRouting}:{}),...tracking};atomic(file,journal);
   }
   const insertPlan=journal.prepared;
   let lastSave=now();
   for(let i=journal.receipts.length;i<p.clips.length;){
    journal.pendingIndex=i;atomic(file,journal);
    const previousEnd=journal.receipts[i-1]?.appendEnd;
    const chunked=insertPlan.supportsChunk===true;
    const payload=chunked?bounded(material,insertPlan,i,previousEnd,Math.min(10,journal.lastSaved+51-i)):{...material,index:i,prepared:insertPlan,previousEnd};
    if(guard)payload.target=bound;
    const result=await measured('insertion',chunked?'insertChunk':'insert',payload);
    const receipts=chunked?result.receipts:(result.receipt?[result.receipt]:[]);
    if(Array.isArray(receipts)&&receipts.length){
     if(receipts.length>payload.clips.length||receipts.some((r,k)=>r.index!==i+k))fail('INVALID_CHUNK_RECEIPTS','Host did not return a contiguous prefix.');
     journal.receipts.push(...receipts);i+=receipts.length;journal.lastApplied=i-1;
     journal.stage='appliedInMemory';if(result.ok)delete journal.pendingIndex;else journal.pendingIndex=i;atomic(file,journal);
    }
    if(!result.ok||!receipts?.length)throw Object.assign(Error(result.message||'Insertion failed; operation needs review.'),{code:result.code||'INSERT_FAILED',diagnostics:result.diagnostics||{}});
    if(Number.isFinite(result.readbackMs)){timingsMs.clipReadback+=result.readbackMs;timingsMs.insertion=Math.max(0,timingsMs.insertion-result.readbackMs);}
    if(i===p.clips.length||journal.lastApplied-journal.lastSaved>=50||now()-lastSave>=45000){
     await checkpoint(i);lastSave=now();
    }
   }
   const check=await verify();
   journal.status='complete';atomic(file,journal);details={receipts:journal.receipts,verification:check};
  }
  if(channelRouting)details.channelRouting=channelRouting;
  const lastReceipt=details.receipts[details.receipts.length-1];
  try{report=this.store.report(target,id,{status:'success',request:p,...details,timingsMs});}catch(e){report={logWarning:'Diagnostic report unavailable',journalPath};}
  return {status:'success',...this.store.identity(target),operationId:id,...(channelRouting?{channelRouting}:{}),clipCount:details.receipts.length,lastApplied:details.receipts.length-1,lastSaved:details.receipts.length-1,saveEvidence:verifiedSave||previous?.saveEvidence,verified:true,replayed:!!details.replayed,appendEnd:details.verification.appendEnd,lastClipEnd:lastReceipt&&lastReceipt.actualVideoEnd,timingsMs,...report};
 }catch(e){const code=e.code||'INTERNAL_ERROR';let issuePath,logWarning;try{if(journalPath){const journal=read(journalPath);if(journal)details={...details,receipts:journal.receipts,journalStatus:journal.status,pendingIndex:journal.pendingIndex,lastApplied:journal.lastApplied,lastSaved:journal.lastSaved};}issuePath=this.store.error(code,e.message,{target,journalPath,diagnostics:e.diagnostics});if(target&&target.projectPath&&target.sequenceId)report=this.store.report(target,id||'invalid',{status:'error',code,message:e.message,diagnostics:e.diagnostics||{},...details});}catch(log){logWarning='Diagnostic logging failed: '+log.message;}
 return {status:'error',code,message:e.message,lastApplied:details.lastApplied,lastSaved:details.lastSaved,operationId:id,...(target&&typeof target.projectPath==='string'?this.store.identity(target):{}),...(report||{}),issuePath,logWarning};
 }finally{if(release)release();}}
}
module.exports={Engine,validate};
