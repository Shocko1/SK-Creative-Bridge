'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
// This suite runs in its own node:test process. Never consult the live user's active jobs.
const sandbox=fs.mkdtempSync(path.join(os.tmpdir(),'sk-retire-test-'));
const original=process.env.LOCALAPPDATA;
process.env.LOCALAPPDATA=sandbox;
require('node:test').after(()=>{
 if(original===undefined)delete process.env.LOCALAPPDATA;else process.env.LOCALAPPDATA=original;
 fs.rmSync(sandbox,{recursive:true,force:true});
});
const {sampledHost,checkFolder,validateEditor}=require('../../The bridge/shared/retirement.cjs');
test('an absent installation can be skipped only with independently confirmed process absence',()=>{
 const pr={app:'pr',processCheck:true,sessions:[{pid:42}]};
 assert.equal(sampledHost([pr],'me',[]),false);
 assert.equal(sampledHost([pr],'pr',[42]),true);
 assert.equal(sampledHost([{...pr,sessions:[]}],'pr',[]),true);
 for(const pids of [[1],null,undefined,[0]])assert.throws(()=>sampledHost([pr],'me',pids),/UNVERIFIED_DISCOVERY/);
 for(const pids of [[1],[],[42,42],[42,7]])assert.throws(()=>sampledHost([pr],'pr',pids),/UNVERIFIED_DISCOVERY/);
 for(const patch of [{unidentified:1},{processCheck:false},{sessions:null}])
  assert.throws(()=>sampledHost([{...pr,...patch}],'pr',[42]),/UNVERIFIED_DISCOVERY/);
});
const live={pid:42,startedAtMs:100,build:'27.0.1.7'},s={id:'ABC',owner:live};
const state={connected:true,sessionId:s.id,editorPid:live.pid,editorStartedAtMs:100,editorBuild:live.build,
 workspace:'empty',readiness:'NO_PROJECT',projectPath:null,dirty:null,production:false,openProjects:[]};
test('Premiere Home needs a live matching empty workspace',()=>{
 const run=delta=>validateEditor('pr',live,{...state,...delta},s,false);
 assert.deepEqual(run({}).documents,[]);
 for(const delta of [{production:true},{production:undefined},{dirty:true},{openProjects:null},{openProjects:[{}]},
    {connected:false},{editorStartedAtMs:101},{sessionId:'DEF'},{editorBuild:'27.0.2.7'},{readiness:'busy'},{workspace:'unknown'}])
  assert.throws(()=>run(delta));
});
test('only a single explicitly editable premiere document is eligible to save',()=>{
 const doc={documentId:'abc',projectPath:'X:/test.prproj'};
 const run=(docs,allow)=>validateEditor('pr',live,{...state,...doc,workspace:'activeSequence',readiness:'success',openProjects:docs},s,true,allow);
 assert.equal(run([doc],p=>p).documents.length,1);
 if(process.platform==='win32'){
  assert.equal(run([{...doc,projectPath:'x:\\TEST.prproj'}],p=>p).documents.length,1);
  assert.throws(()=>run([{...doc,projectPath:'x:\\other.prproj'}],p=>p),/PROJECT_IDENTITY_UNKNOWN/);
 }
 assert.throws(()=>run([doc,doc],p=>p),/MULTIPLE_OPEN/);
 assert.throws(()=>run([doc],()=>{throw Error('DENIED')}),/DENIED/);
});
test('AE never interprets an unsaved project, queue or absent fields as empty',()=>{
 const run=delta=>validateEditor('ae',live,{...state,readiness:'emptyProject',items:0,dirty:false,revision:0,documentInstance:'ae',
  renderQueueState:'idle',renderQueueItems:0,...delta},s,false);
 assert.deepEqual(run({}).documents,[]);
 for(const d of [{items:1},{items:undefined},{dirty:null},{dirty:true},{documentInstance:null},{revision:null},{readiness:'busy'},
  {renderQueueState:'busy'},{renderQueueState:'unknown'},{renderQueueItems:null},{renderQueueItems:1}])
  assert.throws(()=>run(d));
});
test('named AE projects require known idle queue and bind both instance and revision to the save',async t=>{
 const {saveClose}=require('../../The bridge/shared/retirement.cjs');
 const projectPath=path.join(sandbox,'test.aep');
 const run=delta=>validateEditor('ae',live,{...state,readiness:'projectOpen',projectPath,items:1,dirty:true,
  revision:9,documentInstance:'before',renderQueueState:'idle',renderQueueItems:1,...delta},s,true,p=>p);
 for(const d of [{renderQueueState:undefined},{renderQueueState:'unknown'},{renderQueueItems:null},{renderQueueItems:-1}])
  assert.throws(()=>run(d),/AE_RENDER_QUEUE_UNKNOWN/);
 assert.throws(()=>run({renderQueueState:'busy'}),/AE_RENDER_QUEUE_BUSY/);
 const bridge=require('../../The bridge/shared/bridge-client.cjs');
 const spy=t.mock.method(bridge,'invoke',async()=>({status:'success'}));
 const op='retire-'+'1'.repeat(32);
 assert.deepEqual(await saveClose(run({}),op),{status:'success',operationId:op});
 assert.deepEqual(spy.mock.calls[0].arguments[1].target,{sessionId:s.id,projectPath,documentInstance:'before',expectedRevision:9});
 spy.mock.mockImplementation(async()=>({status:'uncertain',code:'TRANSPORT_LOST_AFTER_SEND'}));
 assert.deepEqual(await saveClose(run({}),op),{status:'pending',code:'TRANSPORT_LOST_AFTER_SEND',operationId:op});
 spy.mock.mockImplementation(async()=>{throw Error('HOST_REPLY_UNCERTAIN')});
 assert.deepEqual(await saveClose(run({}),op),{status:'pending',code:'HOST_REPLY_UNCERTAIN',operationId:op});
 assert.ok(spy.mock.calls.every(call=>call.arguments[1].operationId===op));
});
test('lost quit acknowledgement is uncertain and never retried by Node',async t=>{
 const io=require('../../The bridge/shared/transport.cjs');
 const {retireEditor}=require('../../The bridge/shared/retirement.cjs');
 t.mock.method(io,'session',()=>s);
 const spy=t.mock.method(io,'request',async()=>{throw Error('TRANSPORT_LOST_AFTER_SEND')});
 const operationId='retire-'+'2'.repeat(32);
 assert.deepEqual(await retireEditor({id:s.id,app:'ae',documents:[]},operationId),
  {status:'pending',code:'TRANSPORT_LOST_AFTER_SEND',operationId});
 assert.equal(spy.mock.callCount(),1);
 assert.equal(fs.existsSync(path.join(io.user,'Ae','retire-empty-test.json')),false);
});
test('Dynamic Link stages and kernel lock markers cover current and legacy paths',t=>{
 const {transferLocks}=require('../../The bridge/shared/retirement.cjs');
 const root=path.join(sandbox,'workspace'),box=path.join(sandbox,'toolbox');
 const paths=[path.join(root,'SK Runtime','Dynamic Link','a'.repeat(64)),path.join(box,'The bridge','Me','runtime','transfers','b'.repeat(64))];
 const projectPath=path.join(root,'test.prproj'),aepPath=path.join(root,'test.aep');
 const snapshot={request:{target:{projectPath},aepPath}};
 const check=(file=projectPath)=>transferLocks({pr:{documents:[{projectPath:file}]}},[root],box);
 fs.mkdirSync(root);fs.mkdirSync(box);
 assert.deepEqual(check(),[]);
 for(const dir of paths){
  fs.mkdirSync(dir,{recursive:true});
  const file=path.join(dir,'receipt.json'),lock=path.join(dir,'receipt.lock');
  const write=o=>fs.writeFileSync(file,JSON.stringify(o));
  fs.writeFileSync(lock,'');
  assert.ok(check().includes(lock));
  for(const stage of ['prepared','timeline_mutating','placement_saved','group_pending','group_verified']){
   write({stage,snapshot});
   assert.throws(()=>check(),/DYNAMIC_LINK_UNRESOLVED/);
   assert.throws(()=>check(aepPath),/DYNAMIC_LINK_UNRESOLVED/);
   assert.ok(check(path.join(root,'unrelated.prproj')).includes(lock));
  }
  for(const row of [{stage:'unknown'},{stage:'groups_verified',pending:snapshot,snapshot},
    {stage:'timeline_saved_verified',pinned:true,snapshot}]){
   write(row);assert.throws(()=>check(),/DYNAMIC_LINK_UNRESOLVED/);
  }
  fs.writeFileSync(file,'{');assert.throws(()=>check());
  write({stage:'timeline_saved_verified',snapshot});
  assert.throws(()=>check(),/DYNAMIC_LINK_UNRESOLVED/);
  write({stage:'groups_verified',snapshot});assert.ok(check().includes(lock));
 }
 assert.equal(check().length,2);
 const stat=fs.lstatSync;
 t.mock.method(fs,'lstatSync',(file,...args)=>{
  const info=stat(file,...args);
  if(file===path.join(paths[0],'receipt.json'))info.nlink=2;
  return info;
 });
 assert.throws(()=>check(),/UNVERIFIED_TRANSFER_PATH/);
});
test('a new transfer between inspection and dispatch cancels the ticket',async t=>{
 const io=require('../../The bridge/shared/transport.cjs'),jobs=require('../../The bridge/shared/workspace.cjs');
 const {main}=require('../../The bridge/shared/retirement.cjs');
 const root=path.join(sandbox,'changed');
 fs.mkdirSync(root);
 t.mock.method(jobs,'roots',()=>[root]);
 t.mock.method(io,'session',()=>s);
 t.mock.method(io,'state',async()=>state);
 const requests=t.mock.method(io,'request',async()=>({status:'success',uxpReady:true}));
 const req={live:{pr:live},app:'pr',save:false,manual:false,paths:[]};
 const {views,locks}=await main({...req,action:'inspect'});
 const dir=path.join(root,'SK Runtime','Dynamic Link','f'.repeat(64));
 fs.mkdirSync(dir,{recursive:true});
 fs.writeFileSync(path.join(dir,'receipt.lock'),'');
 await assert.rejects(main({...req,action:'retire',operationId:'retire-'+'3'.repeat(32),expected:views,locks}),
  /DYNAMIC_LINK_CHANGED/);
 assert.ok(requests.mock.calls.every(c=>c.arguments[1]==='/health'));
});
test('a paused/queued/uncertain or unreadable render prevents retirement',t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'sk-queue-test-')),file=path.join(dir,'row.json');
 t.after(()=>{fs.unlinkSync(file);fs.rmdirSync(dir)});
 for(const status of ['paused','queued','rendering','pending','interrupted','uncertain',undefined]){
  fs.writeFileSync(file,JSON.stringify({kind:'media-encoder-export',status}));assert.throws(()=>checkFolder(dir));
 }
 fs.writeFileSync(file,'{');assert.throws(()=>checkFolder(dir));
 fs.writeFileSync(file,JSON.stringify({kind:'media-encoder-export',status:'complete'}));checkFolder(dir);
});

test('idle batch with unobservable pending rows stays alive',async t=>{
 const io=require('../../The bridge/shared/transport.cjs');
 const {preflight}=require('../../The bridge/shared/retirement.cjs');
 t.mock.method(io,'session',()=>s);
 let response={status:'success',ok:true,sessionId:'abc',batchStatus:'stopped',batchRunning:false,activeSkJobs:0};
 const call=t.mock.method(io,'request',async()=>response);
 const request={live:{pr:live,me:{pid:999}}};
 await assert.rejects(preflight({live:{me:request.live.me}}),/REQUIRES_PREMIERE/);
 await assert.rejects(preflight(request),/COMPLETENESS_UNPROVEN/);
 response.activeSkJobs=1;await assert.rejects(preflight(request),/ENCODING_IN_PROGRESS/);
 response.activeSkJobs=0;response.batchRunning=true;await assert.rejects(preflight(request),/ENCODING_IN_PROGRESS/);
 response.batchRunning=null;await assert.rejects(preflight(request),/LIVE_STATUS_UNAVAILABLE/);
 assert.ok(call.mock.calls.every(c=>c.arguments[2].action==='encoder-status'));
});

test('a pending shared operation takes priority over an idle editor',async t=>{
 const {preflight}=require('../../The bridge/shared/retirement.cjs');
 const dir=path.join(sandbox,'EditWithAI','operations');
 fs.mkdirSync(dir,{recursive:true});
 const fn=path.join(dir,'a'.repeat(64)+'.json');
 fs.writeFileSync(fn,JSON.stringify({status:'uncertain',phase:'apply',apps:['pr']}));
 t.after(()=>fs.unlinkSync(fn));
 await assert.rejects(preflight({live:{me:{pid:7}}}),/OPERATION_IN_PROGRESS/);
});

test('only a definitely ended, project-free launch is historical',()=>{
 const {endedLaunch}=require('../../The bridge/shared/retirement.cjs');
 const row={status:'uncertain',phase:'apply',operationId:'test',apps:['ae'],count:0,stepCount:1,ownerPid:12,
  current:{action:'ae.host.launch',id:'test',target:{}},code:'HOST_READINESS_UNVERIFIED',
  lastReceipt:{pid:34,hooksReleased:true,connected:false}};
 assert.ok(endedLaunch(row,{},()=>true));
 assert.ok(!endedLaunch(row,{ae:{pid:34}},()=>true));
 assert.ok(!endedLaunch(row,{},pid=>pid===12));
 assert.ok(!endedLaunch(row,{},pid=>pid===34));
 assert.ok(!endedLaunch({...row,current:{...row.current,target:{projectPath:'work.aep'}}},{},()=>true));
 assert.ok(!endedLaunch({...row,current:{...row.current,action:'ae.project.save'}},{},()=>true));
});

test('a restored job without a user index still guards transfer and render journals up to dispatch',async t=>{
 const io=require('../../The bridge/shared/transport.cjs'),jobs=require('../../The bridge/shared/workspace.cjs');
 const {main,preflight}=require('../../The bridge/shared/retirement.cjs');
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'sk-retire-open-'));

 const policy=require('../../The bridge/shared/policy.cjs');
 const projectPath=path.join(root,'project','test.prproj'),documentId='project-id';
 fs.mkdirSync(path.dirname(projectPath));fs.writeFileSync(projectPath,'original');
 // Use an isolated, authorized project and the real job resolver. No registration.
 policy.grant(root,['edit']);
 t.after(()=>{policy.grant(root,[],true);fs.rmSync(root,{recursive:true,force:true})});
 const rt=path.join(root,'SK Runtime'),marker=path.join(rt,'.sk-job.json');
 fs.mkdirSync(rt);fs.writeFileSync(marker,JSON.stringify({format:'sk-job-v1'}));
 assert.equal(jobs.roots().includes(root),false);
 const doc={projectPath,documentId};
 t.mock.method(io,'session',()=>s);
 t.mock.method(io,'state',async()=>({...state,...doc,workspace:'activeSequence',readiness:'success',openProjects:[doc]}));
 const calls=t.mock.method(io,'request',async()=>({status:'success',uxpReady:true}));
 const execute=t.mock.method(require('../../The bridge/shared/bridge-client.cjs'),'invoke',async()=>{throw Error('unexpected dispatch')});
 const params={live:{pr:live},app:'pr',save:true,manual:false,paths:[projectPath]};
 const {views,locks}=await main({...params,action:'inspect'});
 const apply=()=>main({...params,action:'save-close',operationId:'retire-'+'a'.repeat(32),expected:views,locks});
 const dir=path.join(rt,'Dynamic Link','f'.repeat(64));
 fs.mkdirSync(dir,{recursive:true});
 fs.writeFileSync(path.join(dir,'receipt.lock'),'');
 const receipt=path.join(dir,'receipt.json');
 const snapshot={request:{target:{projectPath},aepPath:path.join(root,'test.aep')}};
 fs.writeFileSync(receipt,JSON.stringify({stage:'timeline_mutating',pinned:true,snapshot}));
 await assert.rejects(preflight(params),/DYNAMIC_LINK_UNRESOLVED/);
 await assert.rejects(apply(),/DYNAMIC_LINK_UNRESOLVED/);
 fs.unlinkSync(receipt);fs.unlinkSync(path.join(dir,'receipt.lock'));
 const operations=path.join(rt,'After Effects','operations');
 fs.mkdirSync(operations,{recursive:true});
 const render=path.join(operations,'job.json');
 fs.writeFileSync(render,JSON.stringify({kind:'render',status:'queued'}));
 await assert.rejects(preflight(params),/RENDER_IN_PROGRESS/);
 await assert.rejects(apply(),/RENDER_IN_PROGRESS/);
 fs.unlinkSync(render);
 const local=path.join(rt,'Media Encoder','local-hevc');
 fs.mkdirSync(local,{recursive:true});
 const record=path.join(local,'test.json');
 for(const status of ['encoding','verifying','ready','unknown']){
  fs.writeFileSync(record,JSON.stringify({kind:'local-hevc',status}));
  await assert.rejects(preflight(params),/OPERATION_IN_PROGRESS/);
  await assert.rejects(apply(),/OPERATION_IN_PROGRESS/);
 }
 fs.writeFileSync(record,JSON.stringify({kind:'local-hevc',status:'complete'}));
 await preflight(params);
 fs.writeFileSync(marker,'{');
 await assert.rejects(apply(),/RETIRE_JOB_UNVERIFIED/);
 fs.unlinkSync(marker);
 await assert.rejects(apply(),/RETIRE_JOB_UNVERIFIED/);
 assert.equal(jobs.roots().includes(root),false);
 assert.equal(execute.mock.callCount(),0);
 assert.ok(calls.mock.calls.every(c=>c.arguments[1]==='/health'));
});
