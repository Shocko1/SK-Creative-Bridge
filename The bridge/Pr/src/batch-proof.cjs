'use strict';
const {hash}=require('./store.cjs');
const {snapshot}=require('./persistence.cjs');
const fs=require('fs');
function refuse(code,diagnostics){
 throw Object.assign(Error(code),{code,diagnostics});
}
const fields=['inPointTicks','outPointTicks','startTicks','endTicks'];
function sourceRevision(p){
 return hash(Array.from(new Set(p.clips.map(c=>c.sourcePath))).map(file=>{
  const st=fs.statSync(file);
  if(!st.isFile())refuse('SOURCE_NOT_FOUND');
  return [file,st.size,st.mtimeMs];
 }));
}
// Compare a single host inventory with the immutable receipts in Node. Never send the entire
// previous timeline back through evalScript. The digest also covers unrelated audio and gain.
function compare(inventory,receipts,beforeRevision){
 if(!inventory?.ok||!Array.isArray(inventory.items)||!Number.isFinite(inventory.appendEnd))
  refuse('INVENTORY_UNAVAILABLE',{code:inventory?.code,line:inventory?.line});
 if(!receipts?.length||!beforeRevision)refuse('INCOMPLETE_BATCH_PROOF');
 const map=new Map();
 for(const item of inventory.items){
  if(!item?.nodeId||map.has(item.nodeId))refuse('DUPLICATE_TIMELINE_ID');
  map.set(item.nodeId,item);
 }
 const failures=[];let checkedItems=0;
 for(const [index,receipt] of receipts.entries()){
  if(receipt.index!==index||!Array.isArray(receipt.items)||!receipt.items.length||receipt.items.filter(x=>x.type==='video').length!==(receipt.bounds?.audioOnly?0:1))
   refuse('INCOMPLETE_BATCH_PROOF');
  for(const wanted of receipt.items){
   const actual=map.get(wanted.nodeId);
   let code=null;
   if(!actual)code='CLIP_MISSING';
   else if(fields.some(k=>typeof wanted[k]!=='string'||wanted[k]!==actual[k]))code='CLIP_TIMING_DRIFTED_TICKS';
   else if(['type','track','sourcePath','disabled','gain'].some(k=>actual[k]!==wanted[k]))code='CLIP_CHANGED';
   if(code)failures.push({index,nodeId:wanted.nodeId,code});
   else checkedItems++;
   map.delete(wanted.nodeId);
  }
 }
 if(hash(Array.from(map.values()))!==beforeRevision)failures.push({code:'UNRELATED_TIMELINE_ITEM_CHANGED'});
 return {ok:!failures.length,checkedItems,failures:failures.slice(0,20),totalFailures:failures.length,appendEnd:inventory.appendEnd,items:inventory.items};
}
function boundary(record,p,guard){
 const n=record?.receipts?.length;
 if(!guard?.documentId||!record||record.status!=='applying'||record.pendingIndex!=null||
  !['appliedInMemory','saved'].includes(record.stage)||!n||n>p.clips.length||record.lastApplied!==n-1||
  !Number.isInteger(record.lastSaved)||record.lastSaved>record.lastApplied||record.lastSaved< -1||
  record.prepared?.clips?.length!==p.clips.length||p.destination.kind!=='append'||p.markers||p.audio||
  record.fingerprint!==hash(p)||record.operationId!==p.operationId||hash(record.target)!==hash(p.target))
  refuse('RECOVERY_REQUIRED');
 const revision=record.lastSaved>=0?record.saveEvidence?.after?.sha256:record.startRevision||guard.savedRevision;
 if(!revision||snapshot(p.target.projectPath).sha256!==revision)refuse('PROJECT_DISK_CHANGED');
 if(record.sourceRevision&&sourceRevision(p)!==record.sourceRevision)refuse('SOURCE_CHANGED');
 return n;
}
module.exports={compare,boundary,sourceRevision,refuse};
