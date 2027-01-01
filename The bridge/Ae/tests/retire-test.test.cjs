'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const path=require('node:path'),fs=require('node:fs'),os=require('node:os');
const {request}=require('../src/retire-test.cjs');
test('empty test retirement is authorized for a single editor without a document and a single moment',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'sk-fixture-quit-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const calls=[],owner={pid:150,startedAtMs:5000},confirm='5'.repeat(48);
 const server={store:{useJobPaths:true,lock:()=>()=>{}},session:{owner},generation:'fixture',sessionDirectory:dir,
  host:{command:async(...args)=>{calls.push(args)}},status:async()=>({readiness:'emptyProject',items:0,dirty:false,revision:1,documentInstance:'test',renderQueueState:'idle',renderQueueItems:0})};
 const file=path.join(dir,'retire-empty-test.json');
 const prepare=extra=>fs.writeFileSync(file,JSON.stringify({adapter:process.pid,session:'fixture',pid:150,startedAt:5000,issued:Date.now(),confirm,...extra}));
 const call=()=>request(server,{confirm});
 await assert.rejects(call(),/ENOENT/);
 for(const update of [{pid:1},{startedAt:0},{session:'other'},{confirm:'unknown'},{issued:Date.now()-17500}]){
  prepare(update);await assert.rejects(call(),/STALE_TEST_TICKET/);
 }
 prepare();server.active=true;await assert.rejects(call(),/AE_HOST_BUSY/);server.active=false;
 const status=server.status;
 for(const update of [{items:1},{dirty:true},{revision:null},{projectPath:'open.aep'},{readiness:'busy'},{documentInstance:''},{renderQueueItems:1}]){
  server.status=async()=>({...await status(),...update});
  await assert.rejects(call(),/EMPTY_EDITOR_REQUIRED/);
 }
 for(const state of ['busy','unknown',undefined]){
  server.status=async()=>({...await status(),renderQueueState:state});
  await assert.rejects(call(),/AE_RENDER_QUEUE_/);
 }
 assert.equal(calls.length,0);server.status=status;
 assert.equal((await call()).status,'pending');assert.equal(fs.existsSync(file),false);
 await assert.rejects(call(),/ENOENT/);
 await new Promise(r=>setTimeout(r,245));
 assert.deepEqual(calls,[['retireEmptyTest',{documentInstance:'test',expectedRevision:1}]]);
});
