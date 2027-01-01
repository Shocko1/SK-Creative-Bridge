'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const test=require('node:test'),assert=require('node:assert/strict');
const {hash}=require('../src/store.cjs'),{request}=require('../src/retire-test.cjs');
const confirm='f'.repeat(48);
test('host retirement needs a live local ticket and a completely empty, unoccupied editor',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'dev-test-')),file=path.join(dir,'retire-empty-test.json');
 let count=0,locked=false,dirty=true,batch='running';
 const srv={sessionFile:path.join(dir,'session.json'),token:'test',session:{port:2,owner:{pid:42,startedAtMs:100,build:'27.0.1.7'}},uxp:{call:async()=>({home:true,unsavedDocument:false,projectPath:null})},host:async action=>{
  if(action==='projectStatus')return {ok:true,unsavedDocument:dirty,dirty:null,production:false,projectCount:0,projectPath:null};
  if(action==='mediaEncoder')return batch==='absent'?{ok:false,code:'AME_NOT_RUNNING'}:{ok:true,batchStatus:batch};
  if(action==='retireEmptyTest')count++;return {ok:true};
 },store:{useJobPaths:true,lock(){locked=true;return ()=>{locked=false}}}};
 const ticket={confirm,ownerPid:42,startedAt:100,build:'27.0.1.7',session:hash(['test',2]).slice(0,24),pid:process.pid,issued:Date.now()};
 fs.writeFileSync(file,JSON.stringify({...ticket,pid:1}));
 await assert.rejects(request(srv,{confirm}),/STALE_TEST_TICKET/);
 fs.writeFileSync(file,JSON.stringify({...ticket,startedAt:99}));
 await assert.rejects(request(srv,{confirm}),/STALE_TEST_TICKET/);
 fs.writeFileSync(file,JSON.stringify(ticket));
 await assert.rejects(request(srv,{confirm}),/EMPTY_EDITOR_REQUIRED/);
 dirty=false;await assert.rejects(request(srv,{confirm}),/ENCODER_BUSY/);
 assert.equal(locked,false);assert.equal(count,0);batch='stopped';await assert.rejects(request(srv,{confirm}),/ENCODER_BUSY/);batch='absent';
 assert.equal((await request(srv,{confirm})).verified,false);assert.ok(!fs.existsSync(file));assert.ok(!locked);
 await new Promise(r=>setTimeout(r,215));assert.equal(count,1);
});
