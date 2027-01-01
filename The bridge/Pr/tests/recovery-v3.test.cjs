'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),zlib=require('node:zlib'),vm=require('node:vm');
const {Store,read}=require('../src/store.cjs'),project=require('../src/project.cjs'),history=require('../src/history.cjs');
const {guard,snapshot}=require('../src/persistence.cjs');

function fixture(t){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'sk-recovery-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const projectPath=path.join(root,'مشروع A & B.prproj'),source=path.join(root,'صوت.wav');
 fs.writeFileSync(source,'original');
 const store=new Store(root),state={projectPath,documentId:'doc',sequenceCount:0,activeSequenceId:null,dirty:null};
 let items=[{id:'root',type:'bin',name:'Root',parentId:null,mediaPath:null}];
 const disk=()=>fs.writeFileSync(projectPath,zlib.gzipSync('<PremiereData>'+JSON.stringify(items)+'</PremiereData>'));
 disk();
 const counters={imported:0,saved:0,fail:false,unchanged:false};
 const host=guard(async(action,p)=>{
  if(p.documentId&&p.documentId!==state.documentId)return {ok:false,code:'PROJECT_DOCUMENT_MISMATCH'};
  if(action==='projectTree')return {ok:true,items:structuredClone(items),project:structuredClone(state)};
  if(action==='projectPanelEdit'){
   counters.imported++;
   const item={id:'wave',type:'item',parentId:'root',name:'صوت',mediaPath:source};
   items.push(item);
   return {ok:true,items:[{item,path:source,status:'imported'}]};
  }
  if(action==='projectLifecycle'){
   counters.saved++;
   if(counters.fail)return {ok:false,code:'PROJECT_SAVE_FAILED'};
   if(!counters.unchanged)disk();
   return {ok:true,...state,saveResult:0};
  }
  throw Error(action);
 });
 return {root,store,source,state,counters,items,host,projectPath,call:p=>project.execute(store,host,{projectPath,...p})};
}
test('close saves once, keeps the dirty prompt, and checks the final on-disk revision',async t=>{
 const f=fixture(t),pr={name:'X',documentID:'doc',path:f.projectPath,sequences:{numSequences:0},activeSequence:null},calls=[];
 const ctx={app:{project:pr,projects:{numProjects:1}},File:function(){this.exists=true}};
 pr.closeDocument=(save,prompt)=>{calls.push([save,prompt]);ctx.app.project=null;ctx.app.projects.numProjects=0;return true};
 vm.createContext(ctx);
 for(const n of ['base','project'])vm.runInContext(fs.readFileSync(path.join(__dirname,'../host',n+'.jsx'),'utf8'),ctx);
 assert.equal(ctx.PrBridgeProject.closeSaved({projectPath:f.projectPath,documentId:'doc'}).closed,true);
 assert.deepEqual(calls,[[false,true]]);
 for(const change of [false,true]){
  let saves=0;
  const run=guard(async action=>{
   if(action==='projectTree')return {ok:true,project:f.state,items:[]};
   if(action==='projectLifecycle'){saves++;return {ok:true,...f.state,saveResult:0}}
   if(action==='projectCloseSaved'){
    if(change)fs.writeFileSync(f.projectPath,'<PremiereData>new</PremiereData>');
    return {ok:true,closed:true};
   }
  });
  const r=await run('projectLifecycle',{projectPath:f.projectPath,action:'close'});
  assert.equal(saves,1);assert.equal(r.closed,true);assert.equal(r.ok,!change);
  if(change)assert.equal(r.code,'PROJECT_CHANGED_DURING_CLOSE');
  else assert.equal(r.saveEvidence.after.sha256,r.saveEvidence.afterClose.sha256);
 }
});
test('CEP save result, exact document, dirty state and zero-sequence guards',()=>{
 const project={name:'sample',documentID:'doc',path:'F:/sample.prproj',sequences:{numSequences:0},activeSequence:null};
 const context={app:{project},File:function(){this.exists=true;}};
 for(const name of ['base','project','bridge'])vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../host/'+name+'.jsx'),'utf8'),context);
 const p={action:'save',projectPath:project.path,documentId:'doc'},dispatch=(action,p)=>JSON.parse(context.PrBridgeHost.dispatch(action,JSON.stringify(p)));
 for(const result of [false,1,-1,true,null,undefined,'0',0]){
  project.save=()=>result;
  const response=dispatch('projectLifecycle',p);
  assert.equal(response.ok,result===0);
  if(result===0){assert.equal(response.dirty,null);assert.equal(response.sequenceCount,0);assert.equal(response.activeSequenceId,null);}
  project.activeSequence={sequenceID:'S'};
  assert.equal(dispatch('save',{target:{...p,sequenceId:'S'}}).ok,result===0);
  project.activeSequence=null;
 }
 project.isDirty=()=>true;
 assert.equal(dispatch('projectLifecycle',p).code,'SAVE_UNVERIFIED');
 project.isDirty=()=>{throw Error('unknown');};
 assert.equal(dispatch('projectLifecycle',p).dirty,null);
 project.save=()=>{throw Error('disk full');};
 assert.equal(dispatch('projectLifecycle',p).code,'PROJECT_SAVE_FAILED');
 project.save=()=>{project.documentID='other';return 0;};
 assert.equal(dispatch('projectLifecycle',p).code,'PROJECT_DOCUMENT_MISMATCH');
});
test('failed import save persists item identity and a retry saves only after read-only reconciliation',async t=>{
 const f=fixture(t),tree=await f.call({action:'tree'});
 const p={action:'import-media',sources:[f.source],expectedRevision:tree.revision,operationId:'one'};
 f.counters.fail=true;
 assert.equal((await f.call(p)).code,'PROJECT_SAVE_FAILED');
 assert.equal((await f.call(p)).code,'RECOVERY_REQUIRED');
 const pending=await f.call({action:'reconcile',operationId:'one'});
 assert.equal(pending.status,'pending');
 assert.equal(pending.items[0].item.id,'wave');
 f.counters.fail=false;
 const retry={action:'reconcile',operationId:'one',retrySave:true,expectedRevision:pending.revision};
 f.items[1].name='unrelated change';
 assert.equal((await f.call(retry)).code,'PROJECT_TREE_CHANGED');
 f.items[1].name='صوت';
 assert.equal((await f.call(retry)).status,'success');
 assert.equal((await f.call(p)).replayed,true);
 assert.equal(f.counters.saved,2);
 assert.equal(f.counters.imported,1);
 const receipt=read(f.store.journal({projectPath:f.projectPath,sequenceId:'project-panel'},'one'));
 assert.equal(receipt.stage,'savedVerified');
 assert.equal(receipt.saveEvidence.dirty,null);
 assert.notEqual(receipt.saveEvidence.before.revision,receipt.saveEvidence.after.revision);
});
test('changed intent cannot use an old file or a changed active project as save proof',async t=>{
 const f=fixture(t);
 f.counters.unchanged=true;
 const p={action:'import-media',sources:[f.source],expectedRevision:(await f.call({action:'tree'})).revision,operationId:'one'};
 assert.equal((await f.call(p)).code,'SAVE_UNVERIFIED');
 f.state.documentId='other';
 assert.equal((await f.call({action:'reconcile',operationId:'one'})).code,'PROJECT_DOCUMENT_MISMATCH');
 fs.writeFileSync(f.projectPath,'bad');
 assert.throws(()=>snapshot(f.projectPath),/PROJECT_FORMAT_UNVERIFIED/);
});
test('same save ID recovers a lost response without a second save and detects a disk change',async t=>{
 const f=fixture(t),p={action:'save',operationId:'save-1'};
 assert.equal((await f.call(p)).status,'success');
 assert.equal((await f.call(p)).replayed,true);
 assert.equal(f.counters.saved,1);
 fs.writeFileSync(f.projectPath,'<PremiereData>changed</PremiereData>');
 assert.equal((await f.call(p)).code,'PROJECT_DISK_CHANGED');
 assert.equal(f.counters.saved,1);
});
test('pinned checkpoint survives 11 later copies, restart and exclusive sibling restore',async t=>{
 const f=fixture(t),call=p=>history.execute(new Store(f.root),f.host,{projectPath:f.projectPath,...p});
 const first=await call({action:'create',operationId:'before'});
 assert.equal(first.status,'success',JSON.stringify(first));
 assert.equal((await call({action:'create',operationId:'before'})).replayed,true);
 for(let i=0;i<11;i++)assert.equal((await call({action:'create',operationId:'next'+i})).status,'success');
 assert.equal((await call({action:'list'})).items.length,12);
 assert.equal((await call({action:'inspect',checkpointId:first.checkpointId})).checkpoint.pinned,true);
 const p={action:'restore',checkpointId:first.checkpointId},restored=await call(p);
 assert.equal(restored.opened,false);
 assert.notEqual(restored.restoredPath,f.projectPath);
 assert.deepEqual(fs.readFileSync(restored.restoredPath),fs.readFileSync(f.projectPath));
 assert.equal((await call(p)).code,'EEXIST');
 assert.equal((await call({...p,checkpointId:'../escape'})).code,'INVALID_CHECKPOINT_ID');
});
