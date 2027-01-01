'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('fs'),os=require('os'),path=require('path');
const {Engine}=require('../src/engine.cjs'),{hash,atomic,read}=require('../src/store.cjs');
const {compare,boundary,sourceRevision}=require('../src/batch-proof.cjs');
const {snapshot}=require('../src/persistence.cjs');
function item(id,type='video'){
 return {nodeId:String(id),type,track:0,sourcePath:'F:/clips/example.mp4',startTicks:'11258999068426241',
  endTicks:'11258999068426245',inPointTicks:'0',outPointTicks:'4',gain:type==='video'?null:.17782793939114,disabled:false};
}
function scratch(t){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'sk-partial-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const projectPath=path.join(root,'V.prproj'),sourcePath=path.join(root,'test.mp4');
 fs.writeFileSync(projectPath,'<PremiereData>0</PremiereData>');fs.writeFileSync(sourcePath,'demo');
 const target={projectPath,sequenceId:'seq'},p={target,operationId:'append-1',destination:{kind:'append',expectedEnd:1},clips:[1,2].map(n=>({sourcePath,in:n,out:n+1}))};
 const base=[item(1)],inserted=[item(2),item(3,'audio')],all=[...base,...inserted];
 const record={operationId:p.operationId,target,fingerprint:hash(p),beforeRevision:hash(base),lastSaved:-1,lastApplied:0,
  prepared:{fps:60,start:1,end:3,clips:[{start:1},{start:2}]},status:'applying',stage:'appliedInMemory',
  receipts:[{items:inserted,index:0,appendEnd:2}],sourceRevision:sourceRevision(p)};
 const file=path.join(root,'journal.json'),guard={documentId:'A',savedRevision:snapshot(projectPath).sha256};atomic(file,record);
 return {file,root,target,p,base,record,guard,all,projectPath,sourcePath};
}
test('one inventory verifies 5,224 track items locally and detects a single unrelated changed item',()=>{
 const base=Array.from({length:4224},(_,i)=>item('a'+i,i%2?'video':'audio')),rev=hash(base);
 const receipts=Array.from({length:500},(_,i)=>({index:i,items:[item('v'+i),item('s'+i,'audio')]}));
 const inventory={ok:true,items:base.concat(receipts.flatMap(row=>row.items)),appendEnd:655.5};
 assert.equal(compare(inventory,receipts,rev).checkedItems,1000);
 base[257].disabled=true;
 assert.equal(compare(inventory,receipts,rev).failures[0].code,'UNRELATED_TIMELINE_ITEM_CHANGED');
});
test('one tick of drift, a silent track, duplicate ID or gain change blocks verification',t=>{
 const {record:r,all}=scratch(t);
 const run=items=>compare({ok:true,items,appendEnd:2},r.receipts,r.beforeRevision);
 let v=structuredClone(all);v[2].endTicks='11258999068426246';assert.equal(run(v).ok,false);
 v=structuredClone(all);v[2].gain=0;assert.equal(run(v).ok,false);
 assert.equal(run(all.slice(0,-1)).ok,false);assert.throws(()=>run([...all,all[0]]),/DUPLICATE_TIMELINE_ID/);
});
test('recovery requires exact media, immutable input and last saved disk proof and no ambiguous write',t=>{
 const {record:r,guard:g,projectPath,sourcePath,p}=scratch(t);
 assert.equal(boundary(r,p,g),1);
 for(const patch of [{stage:'saving'},{pendingIndex:1},{lastApplied:-1},{lastSaved:1},{fingerprint:'other'}])assert.throws(()=>boundary({...r,...patch},p,g),/RECOVERY_REQUIRED/);
 fs.writeFileSync(sourcePath,'changed media');assert.throws(()=>boundary(r,p,g),/SOURCE_CHANGED/);
 fs.writeFileSync(projectPath,'<PremiereData>1</PremiereData>');assert.throws(()=>boundary(r,p,g),/PROJECT_DISK_CHANGED/);
});
test('explicit batch resume saves the verified in-memory prefix once then inserts only remaining work',async t=>{
 const {p,record:r,guard,projectPath,file,all}=scratch(t);
 const store={useJobPaths:true,lock:()=>()=>{},journal:()=>file,report:()=>({}),identity:()=>({}),error:()=>{}};
 let saves=0,inserts=0;const host=async(action,q)=>{
  assert.equal(q.target.documentId,'A');
  if(action==='verify'){assert.equal(q.snapshotOnly,true);assert.equal(q.baseline,undefined);return {ok:true,items:all,appendEnd:2+inserts}}
  if(action==='preflight'){assert.equal(q.clips.length,1);return {ok:true,clips:r.prepared.clips.slice(1),fps:60}}
  if(action==='insert'){assert.equal(saves,1);assert.equal(q.index,1);inserts++;all.push(item(4));return {ok:true,receipt:{index:1,items:all.slice(-1),appendEnd:3,actualVideoEnd:3}}}
  if(action==='save'){fs.writeFileSync(projectPath,'<PremiereData>'+ ++saves+'</PremiereData>');return {ok:true,saveEvidence:{after:snapshot(projectPath)}}}
  assert.fail(action);
 };
 const engine=new Engine(store,host);
 assert.equal((await engine.execute(p)).code,'RECOVERY_REQUIRED');assert.equal(inserts,0);
 const result=await engine.execute(p,guard);assert.equal(result.status,'success',JSON.stringify(result));
 assert.equal(inserts,1);assert.equal(saves,2);assert.equal(read(file).resumedAfter,1);assert.equal(read(file).lastSaved,1);
});
