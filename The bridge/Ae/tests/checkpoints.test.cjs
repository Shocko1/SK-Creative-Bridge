'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),path=require('node:path'),fs=require('node:fs'),os=require('node:os');
const {Store}=require('../../Pr/src/store.cjs'),history=require('../src/history.cjs');
function fixture(t){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'sk-ae-checkpoint-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const file=path.join(dir,'test.aep'),original='RIFX0001Egg!first';
 fs.writeFileSync(file,original);
 let live={projectPath:file,dirty:false,revision:3,documentInstance:'abc'};
 const server={state:async()=>({...live}),verifyProject:(s,p)=>assert.equal(s.projectPath,p),store:new Store(dir,{component:'aftereffects-bridge'})};
 const call=(action,args={})=>history.execute(server,{projectPath:file,action,...args});
 return {dir,file,call,live,original};
}
test('AE restore is a verified unopened sibling even after more than ten later saves',async t=>{
 const f=fixture(t),create={operationId:'before',expectedRevision:3};
 const r=await f.call('create',create);assert.ok((await f.call('create',create)).replayed);
 const id={checkpointId:r.checkpointId};
 for(let i=0;i<12;i++){
  fs.writeFileSync(f.file,'RIFX0012Egg!v'+i);
  await f.call('create',{operationId:'o'+i});
 }
 const list=await f.call('list',{limit:5});assert.equal(list.total,13);assert.equal(list.nextOffset,5);
 assert.ok((await f.call('inspect',id)).checkpoint.pinned);
 const out=await f.call('restore',id);
 assert.equal(out.opened,false);assert.equal(fs.readFileSync(out.restoredPath,'utf8'),f.original);
 assert.equal(fs.readFileSync(f.file,'utf8'),'RIFX0012Egg!v11');
 await assert.rejects(f.call('restore',id),/EEXIST/);
});
test('AE never calls an old disk copy a checkpoint of unsaved edits, or restores altered bytes',async t=>{
 const f=fixture(t);
 f.live.dirty=true;
 await assert.rejects(f.call('create',{operationId:'test'}),/SAVE_BEFORE/);
 f.live.dirty=false;
 await assert.rejects(f.call('create',{operationId:'test',expectedRevision:1}),/REVISION_MISMATCH/);
 const {checkpointId}=await f.call('create',{operationId:'test'});
 fs.appendFileSync(path.join(f.dir,'SK Checkpoints',checkpointId+'.aep'),'CHANGED');
 await assert.rejects(f.call('restore',{checkpointId}),/CHECKPOINT_CHANGED/);
 await assert.rejects(f.call('inspect',{checkpointId:'..'}),/INVALID_CHECKPOINT_ID/);
});
