'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{EventEmitter}=require('node:events'),{PassThrough}=require('node:stream');
const {guarded,changesWindow}=require('../../The bridge/shared/quiet-boundary.cjs');
test('full-screen check hides the helper and refuses failed or ambiguous reads',async()=>{
 const {desktopCheck}=require('../../The bridge/shared/quiet-boundary.cjs');
 for(const [data,code] of [
   [{status:'clear',code:null,dispatched:false},null],
   [{status:'deferred',code:'DESKTOP_FULLSCREEN_OR_PRESENTING',dispatched:false},'DESKTOP_FULLSCREEN_OR_PRESENTING'],
   [{status:'clear'},'DESKTOP_UNVERIFIED'],[null,'DESKTOP_UNVERIFIED']]){
   const run=async(exe,args,opt)=>{
     assert.equal(opt.windowsHide,true);assert.equal(args.at(-1),'--desktop-check');
     return {stdout:JSON.stringify(data)};
   };
   assert.equal(await desktopCheck({run}),code);
 }
 assert.equal(await desktopCheck({run:async()=>{throw Error('timeout')}}),'DESKTOP_UNVERIFIED');
});
test('blocked guard never dispatches a change into a full-screen session',async()=>{
 const {state,start}=fixture({status:'unverified',dispatched:false,code:'DESKTOP_FULLSCREEN_OR_PRESENTING'});
 const row=await guarded('pr',async()=>state.invocations++,{start});
 assert.equal(row.code,'DESKTOP_FULLSCREEN_OR_PRESENTING');assert.equal(row.dispatched,false);
 assert.equal(state.invocations,0);
});
function fixture(pre={status:'armed'}){
 const proc=new EventEmitter(),state={exits:0,invocations:0};
 const send=row=>proc.stdout.write(JSON.stringify(row)+'\n');
 proc.stdin=new PassThrough();proc.stdout=new PassThrough();proc.stdin.resume();
 proc.stdin.on('end',()=>{
  if(pre.status==='armed')send({status:'success',hooksReleased:true,minimized:true});
  proc.stdout.end();state.exits++;proc.emit('close',0);
 });
 return {state,start:()=>{queueMicrotask(()=>send(pre));return proc}};
}
test('project open and close use a single bounded guard, routine reads and edits skip it',async()=>{
 assert.ok(changesWindow({app:'pr',route:'/project',verb:'close'}));
 assert.equal(changesWindow({app:'pr',route:'/project',verb:'save'}),false);
 const {state,start}=fixture();
 const r=await guarded('pr',async()=>{state.invocations++;return {status:'success'}},{start});
 assert.equal(r.window.hooksReleased,true);assert.deepEqual(state,{invocations:1,exits:1});
});
test('an operation failure releases the guard without repeating the send',async()=>{
 const {state,start}=fixture();
 await assert.rejects(guarded('pr',async()=>{state.invocations++;throw Error('HOST_ERROR')},{start}),/HOST_ERROR/);
 assert.deepEqual(state,{invocations:1,exits:1});
});
test('an armed editor restored by its user and an active desktop both defer without sending',async()=>{
 for(const code of ['EDITOR_NOT_MINIMIZED_OR_BLOCKED','DESKTOP_IN_USE']){
  const {state,start}=fixture({status:'unverified',code,dispatched:false});
  const result=await guarded('pr',async()=>{state.invocations++},{start});
  assert.equal(result.code,code);assert.equal(result.dispatched,false);assert.equal(result.status,'partial');
  assert.deepEqual(state,{invocations:0,exits:1});
 }
});
test('strict checking blocks before a dispatch if another window has taken over',async()=>{
 const {state,start}=fixture({status:'unverified',code:'EDITOR_NOT_MINIMIZED_OR_BLOCKED',hooksReleased:true});
 await assert.rejects(guarded('pr',async()=>{state.invocations++},{start,requireQuiet:true}),/EDITOR_NOT_MINIMIZED/);
 assert.deepEqual(state,{invocations:0,exits:1});
});
test('never bypass an unavailable helper or an initially visible editor',async()=>{
 for(const code of ['EDITOR_NOT_MINIMIZED_OR_BLOCKED','QUIET_HELPER_INCOMPLETE']){
  const {state,start}=fixture({status:'unverified',code});
  const r=await guarded('ae',async()=>{state.invocations++},{start});
  assert.equal(r.window.dispatched,false);assert.equal(r.status,'partial');assert.equal(r.code,code);
  assert.equal(state.invocations,0);
 }
});
test('attached-only validates the exact build, process, minimized state and hook release',async()=>{
 const {attached}=require('../../The bridge/shared/quiet-boundary.cjs');
 const owner={pid:34,build:'27.0.1.7'},state={app:'pr',minimized:true,foreground:false,blockingDialog:false,hooksReleased:true,status:'success',pid:34,version:owner.build};
 const probe=patch=>attached('pr',owner,{inspect:()=>({...state,...patch})});
 assert.equal(await probe({}),true);
 for(const patch of [{app:'me'},{version:'27.0.0.88'},{minimized:false},{blockingDialog:true},{foreground:true},{hooksReleased:false},{pid:35}])
  assert.equal(await probe(patch),false);
});
test('attached-only preflights the entire plan and refuses a window change after a safe first step',async()=>{
 const {client}=require('../../The bridge/shared/bridge-client.cjs');
 const {attachedBlock,changesWindow}=require('../../The bridge/shared/quiet-boundary.cjs');
 const {schemas}=require('../../The bridge/shared/schemas/catalog.cjs');
 const target={sessionId:'abc',projectPath:'C:\\SK\\example.prproj',sequenceId:'seq'};
 let sent=0;
 const ledger={begin:()=>({row:{status:'applying',count:0,steps:[]}}),commit:()=>{}};
 const io={request:async()=>{sent++;throw Error('NEVER_SEND')}};
 const {invoke}=client({ledger,transport:io,authorize:(_d,_t,input)=>input});
 const plan={target,attachedOnly:true,operationId:'guard',steps:[
   {id:'info',action:'pr.project.status',input:{}},{id:'close',action:'pr.project.close',input:{}}
 ]};
 const result=await invoke('execute',plan);
 assert.equal(result.status,'partial');assert.equal(result.code,'ATTACHED_ONLY_WINDOW_CHANGE');
 assert.equal(result.problem.dispatched,false);assert.equal(result.count,0);assert.equal(sent,0);
 for(const action of ['pr.project.open','pr.project.create','pr.project.close','pr.sequence.activate','pr.export.start',
   'pr.captions.insert','pr.library.open-library','ae.project.open','ae.project.importProject']){
   assert.equal(changesWindow(schemas[action]),true,action);
   assert.equal(attachedBlock(schemas[action]),true,action);
 }
 for(const action of ['pr.markers.list','pr.timeline.inspect','ae.property.readProperty','pr.export.status'])
   assert.equal(attachedBlock(schemas[action]),false,action);
});
test('window guard refuses a reply from a different PID or build without sending',async()=>{
 const expected={app:'pr',pid:88,build:'27.0.1.7',startedAtMs:42};
 for(const pre of [{pid:89,version:expected.build},{pid:88,version:'26.5.4.3'},{pid:88}]){
  const {state,start}=fixture({status:'armed',...pre});
  const result=await guarded('pr',async()=>{state.invocations++},{expected,start});
  assert.equal(result.code,'EDITOR_IDENTITY_MISMATCH');assert.equal(result.dispatched,false);
  assert.deepEqual(state,{invocations:0,exits:1});
 }
 const {state,start}=fixture({status:'armed',pid:88,version:expected.build});
 const launch=(exe,args,opt)=>{
   assert.deepEqual(args.slice(-4),['88','27.0.1.7','42','--short']);
   assert.equal(opt.windowsHide,true);return start();
 };
 const result=await guarded('pr',async()=>{state.invocations++;return {status:'success'}},{short:true,expected,start:launch});
 assert.equal(result.status,'success');assert.deepEqual(state,{invocations:1,exits:1});
});
test('explicit saves and rendered previews use the operation guard on both editors',()=>{
 const {watchStep,attachedBlock}=require('../../The bridge/shared/quiet-boundary.cjs');
 const {schemas}=require('../../The bridge/shared/schemas/catalog.cjs');
 for(const id of ['pr.project.save','ae.project.save','pr.frames.preview','ae.preview.frame']){
  assert.equal(watchStep(schemas[id]),true,id);
  assert.equal(attachedBlock(schemas[id]),true,id);
 }
 for(const id of ['pr.project.status','ae.history.list','pr.history.create','ae.history.create','ae.render.status','pr.export.status'])
  assert.equal(watchStep(schemas[id]),false,id);
});
test('watch effect changes, bulk insertions, media relink, preview progress and encoder submissions',()=>{
 const {watchStep,attachedBlock}=require('../../The bridge/shared/quiet-boundary.cjs');
 const {schemas}=require('../../The bridge/shared/schemas/catalog.cjs');
 for(const action of ['pr.audio.duck-audio','pr.precision.set-keys','pr.precision.slip-video','pr.precision.add-transition','pr.effects.set','pr.effects.add','pr.effects.remove','pr.batch.insert','pr.library.attach-proxy','pr.library.relink','me.export.transcode','me.export.enqueue']){
  assert.equal(watchStep(schemas[action]),true,action);
  assert.equal(attachedBlock(schemas[action]),true,action);
 }
 assert.equal(watchStep(schemas['pr.frames.preview']),true);
 for(const action of ['pr.frames.preview','ae.preview.frame','pr.project.save','ae.project.save','pr.history.restore','ae.history.restore']){
  assert.equal(attachedBlock(schemas[action]),true,action);
 }
 for(const action of ['pr.audio.preview-duck','pr.precision.inspect-keys','pr.effects.inspect','pr.effects.catalog','pr.timeline.inspect','pr.export.status','me.export.status','ae.property.readProperty'])
  assert.equal(watchStep(schemas[action]),false,action);
});

function deferredPlan(t){
 const fs=require('node:fs'),path=require('node:path');
 const directory=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'sk-deferral-'));
 t.after(()=>{
  assert.equal(path.dirname(fs.realpathSync(directory)),fs.realpathSync(require('node:os').tmpdir()));
  for(const name of fs.readdirSync(directory))fs.unlinkSync(path.join(directory,name));
  fs.rmdirSync(directory);
 });
 const ledger=require('../../The bridge/shared/journal.cjs').journal(directory);
 const plan={operationId:'deferred-save',target:{sessionId:'s27',projectPath:'C:/example/owned.prproj',documentId:'d27'},
             action:'pr.project.save',input:{}};
 const requests=[],io={request:async(app,route,body,sid)=>{
  requests.push({app,route,body,sid});
  return {status:'success',saved:true};
 }};
 const run=require('../../The bridge/shared/bridge-client.cjs').client({ledger,transport:io,authorize:(_d,_t,i)=>i});
 const invoke=options=>run.invoke('execute',{...plan,...options});
 return {ledger,plan,invoke,requests,directory};
}
test('one explicit authorized window resume keeps the attached operation id and its receipt',async t=>{
 const {invoke,requests,plan}=deferredPlan(t);
 const blocked=await invoke({attachedOnly:true});
 assert.equal(blocked.status,'partial');assert.equal(blocked.problem.dispatched,false);
 assert.equal((await invoke({attachedOnly:true,resume:true})).code,'ATTACHED_ONLY_WINDOW_CHANGE');
 assert.equal((await invoke({resume:true})).code,'OPERATION_CONFLICT');
 assert.equal(requests.length,0);
 const resumed=await invoke({resumeWithWindows:true});
 assert.equal(resumed.status,'success');assert.equal(resumed.count,1);
 assert.equal(requests[0].body.operationId,plan.operationId);
 assert.equal(requests[0].sid,plan.target.sessionId);
 for(const retry of [{attachedOnly:true},{resumeWithWindows:true},{resumeWithWindows:true,return:'details'}]){
  const r=await invoke(retry);assert.ok(r.historicalReceipt&&r.replayed);
 }
 assert.equal(requests.length,1);
});
test('a window resume cannot start a new operation, change its phase or replace the target',async t=>{
 const {invoke,requests,plan,directory}=deferredPlan(t);
 assert.equal((await invoke({resumeWithWindows:true})).code,'OPERATION_NOT_FOUND');
 assert.equal(require('node:fs').readdirSync(directory).length,0);
 await invoke({attachedOnly:true});
 for(const edit of [{target:{...plan.target,sessionId:'different'}},{target:{...plan.target,documentId:'other'}},
  {target:{...plan.target,projectPath:'C:/example/other.prproj'}},{input:{captureRevision:true}},
  {action:'pr.project.close'},{phase:'preview'},{operationId:'different'}]){
   const denied=await invoke({resumeWithWindows:true,...edit});
   assert.equal(denied.status,'error');assert.ok(['OPERATION_CONFLICT','OPERATION_NOT_FOUND','WINDOW_RESUME_REQUIRES_DEFERRAL'].includes(denied.code),denied.code);
 }
 assert.equal(requests.length,0);
});
test('partial results without definite no-send evidence require reconciliation',async t=>{
 const {ledger,invoke,requests,plan}=deferredPlan(t);
 await invoke({attachedOnly:true});
 const row=ledger.get({id:plan.operationId});
 for(const patch of [{status:'applying'},{status:'uncertain'},{status:'pending'},
   {status:'partial',problem:{dispatched:true}},{status:'partial',problem:{}},
   {status:'partial',problem:{dispatched:false},current:{action:plan.action}}]){
  ledger.commit({...row,...patch});
  assert.equal((await invoke({resumeWithWindows:true})).code,'WINDOW_RESUME_REQUIRES_DEFERRAL');
 }
 assert.equal(requests.length,0);
});
test('CLI requires a deliberate window-resume flag outside serialized inputs',async t=>{
 const file=require('node:path').join(deferredPlan(t).directory,'deferred.json');
 const {main}=require('../../The bridge/shared/cli.cjs');
 t.mock.method(require('../../The bridge/shared/policy.cjs'),'allowed',(requested,access)=>{
  assert.equal(requested,file);assert.equal(access,'read');return file;
 });
 require('node:fs').writeFileSync(file,JSON.stringify({resumeWithWindows:true}));
 await assert.rejects(main(['execute','--file',file]),/WINDOW_RESUME_REQUIRES_CALLER/);
 await assert.rejects(main(['execute','--attached','--resume-with-windows']),/CONFLICTING_WINDOW_OPTIONS/);
});

