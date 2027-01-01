'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {client}=require('../../The bridge/shared/bridge-client.cjs');
const {journal}=require('../../The bridge/shared/journal.cjs');
const {pages,splitClips,MAX_REQUEST}=require('../../The bridge/shared/plans.cjs');
const {execute:marker}=require('../../The bridge/Pr/src/markers.cjs');
const {Store}=require('../../The bridge/Pr/src/store.cjs');
function setup(t,respond){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'sk-hybrid-')),calls=[];
 t.after(()=>{assert.ok(path.basename(dir).startsWith('sk-hybrid-'));fs.rmSync(dir,{recursive:true,force:true})});
 const ledger=journal(dir);
 const {invoke}=client({ledger,authorize:(_,t,input)=>input,transport:{request:async(app,route,data)=>{calls.push({app,route,data});return respond(route,data)}}});
 return {calls,dir,invoke,ledger};
}
const target={projectPath:'D:/Project/fixture.prproj',sequenceId:'one',sessionId:'live'};
test('progressive help and explicit summary keep large read payloads out of model context',async t=>{
 const data={status:'success',items:Array.from({length:100},(_,i)=>({payload:'a'.repeat(240),id:i}))};
 const {invoke}=setup(t,()=>data);
 const index=await invoke('help',{app:'pr'});
 assert.ok(index.topics.some(t=>t.name==='pr.markers'));
 assert.equal(index.actions,undefined);
 const more=await invoke('help',{app:'pr',topic:'markers'});
 assert.deepEqual(more.actions,['pr.markers.findOne','pr.markers.list','pr.markers.preview-change','pr.markers.change','pr.markers.add']);
 const p={action:'pr.timeline.inspect',target};
 const a=await invoke('execute',{...p,return:'summary'});
 assert.equal(a.last.items,100);assert.equal(a.result,undefined);assert.equal((await invoke('execute',p)).result,undefined);
 assert.deepEqual((await invoke('execute',{...p,return:'details'})).result,data);
});
test('unique marker supplies tick input to one frame, missing or ambiguous markers cannot dispatch a frame',async t=>{
 for(const n of [0,1,2]){
  let store;
  const fixture=setup(t,(route,p)=>route==='/markers'?marker(store,async()=>({ok:true,total:n,
   items:Array.from({length:n},()=>({name:'Intro',startTicks:'127008000000'}))}),p):{status:'success',frames:p.frames});
  store=new Store(fixture.dir);
  const p={target,operationId:'review',steps:[{id:'at',action:'pr.markers.findOne',input:{scope:'sequence',name:'Intro'}},
   {id:'capture',action:'pr.frames.preview',input:{timeTicks:{fromStep:'at',field:'startTicks'},outputPath:path.join(fixture.dir,'preview.png')}}]};
  const result=await fixture.invoke('execute',p);
  if(n===1){
   assert.equal(result.status,'success');assert.equal(fixture.calls[1].data.frames[0].seconds,.5);
  }else{
   assert.equal(fixture.calls.length,1);assert.equal(result.code,n?'MARKER_NAME_AMBIGUOUS':'MARKER_NOT_FOUND');
  }
 }
});
test('maximal local pages and maximal native clip boundaries',()=>{
 assert.deepEqual(pages(new Array(4500)).map(c=>c.length),[2000,2000,500]);
 const p={id:'clips',action:'pr.batch.insert',input:{destination:{kind:'seconds',seconds:0},clips:new Array(1158).fill({sourcePath:'d:/test.mp4',in:0,out:1})}};
 const chunks=splitClips(p,target,'fit');
 assert.deepEqual(chunks.map(c=>c.input.clips.length),[500,500,158]);
 assert.equal(chunks.at(-1).id,'clips');
 const heavy={...p,input:{...p.input,clips:new Array(24).fill({name:'أ'.repeat(30500)})}};
 const sized=splitClips(heavy,target,'utf');
 assert.ok(sized.length>1);assert.ok(sized.every(s=>Buffer.byteLength(JSON.stringify(s.input))<=MAX_REQUEST));
});
test('clip batches chain the verified last end and avoid replaying a completed group',async t=>{
 let at=0;
 const {invoke,calls}=setup(t,(route,p)=>{
   assert.equal(p.destination.seconds,at);
   at+=p.clips.length*.5;
   return {status:'success',verified:true,clipCount:p.clips.length,lastClipEnd:at,appendEnd:at};
 });
 const plan={target,operationId:'assemble',action:'pr.batch.insert',input:{destination:{kind:'seconds',seconds:0},
  clips:Array.from({length:1100},()=>({sourcePath:'d:/a.mp4',in:0,out:.5}))}};
 const first=await invoke('execute',plan);
 assert.equal(first.progress.clips,1100);assert.equal(first.count,3);
 assert.equal((await invoke('execute',plan)).replayed,true);
 assert.deepEqual(calls.map(c=>c.data.clips.length),[500,500,100]);
});
test('order survives immutable receipt pages and a fresh process opening the journal',async t=>{
 const {invoke,dir}=setup(t,()=>({status:'success',revision:'R'}));
 const plan={target,operationId:'read-a-lot',steps:Array.from({length:99},(_,i)=>({action:'pr.timeline.inspect',id:'r'+i}))};
 assert.equal((await invoke('execute',plan)).count,99);
 assert.deepEqual(journal(dir).get({id:plan.operationId}).steps.map(v=>v.step),plan.steps.map(v=>v.id));
});
test('a verified boundary can resume after restart, an unresolved write cannot',async t=>{
 const {invoke,ledger,calls}=setup(t,()=>({status:'success'}));
 const plan={target,operationId:'boundary',steps:[{id:'verified',action:'pr.project.save'},{id:'second',action:'pr.timeline.inspect'}]};
 const {row}=ledger.begin({...plan,phase:'apply'},['pr']);
 row.steps=[{step:'verified',operationId:'save',action:'pr.project.save'}];row.count=1;row.status='partial';row.current={id:'unknown'};ledger.commit(row);
 assert.equal((await invoke('execute',{...plan,resume:true})).code,'RECONCILE_BEFORE_RESUME');
 delete row.current;ledger.commit(row);
 assert.equal((await invoke('execute',{...plan,resume:true})).count,2);
 assert.deepEqual(calls.map(x=>x.route),['/timeline']);
});
