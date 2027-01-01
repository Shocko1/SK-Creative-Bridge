'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),os=require('node:os');
const {Readable}=require('node:stream');
const {AEServer}=require('../src/server.cjs'),store=require('../../Pr/src/store.cjs');
const jsx=fs.readFileSync(path.join(__dirname,'../src/host.jsx'),'utf8');

// The real ExtendScript dispatcher and HTTP handler run against a local,
// deterministic host. No Adobe session, UI, or user project is involved.
function fixture(t){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'ae-close-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const projectPath=path.join(root,'One time use things','close.aep');
 fs.mkdirSync(path.dirname(projectPath));fs.writeFileSync(projectPath,'before');
 const stats={saves:0,closes:0,quits:0,states:0};
 const queue={rendering:false,numItems:0,rows:[],item(i){return this.rows[i-1]}};
 const statuses={UNQUEUED:1,QUEUED:2,RENDERING:3,WILL_CONTINUE:4,DONE:5,ERR_STOPPED:6,USER_STOPPED:7,NEEDS_OUTPUT:8};
 function File(file){
  this.fsName=file;this.exists=fs.existsSync(file);
  if(this.exists){const st=fs.statSync(file);this.length=st.size;this.modified=st.mtime;}
 }
 const project={rootFolder:{id:2},file:new File(projectPath),dirty:true,numItems:1,revision:7,renderQueue:queue,
  save(){stats.saves++;fs.writeFileSync(projectPath,'committed-'+stats.saves);this.dirty=false;},
  close(){stats.closes++;this.file=null;this.numItems=0;this.dirty=false;this.revision=1;return true;}};
 const app={project,version:'27.0.1x10',isRenderEngine:false,isWatchFolder:false,quit(){stats.quits++;},
  preferences:{getPrefAsLong(){return 1;}}};
 const context={app,File,CompItem:function(){},RQItemStatus:statuses,CloseOptions:{DO_NOT_SAVE_CHANGES:2},
  $:{global:{SK_AE:{actions:{}}}}};
 vm.runInNewContext(jsx,context);
 function native(action,p={}){
  const result=JSON.parse(context.skAfterEffectsHost(action,p));
  if(result.status!=='success')throw Error(result.code);
  return result.result;
 }
 const host={
  state:async()=>{stats.states++;host.beforeState?.(stats.states);return native('state');},
  command:async(action,p)=>{host.beforeCommand?.(action,p);return native(action,p);}
 };
 const server=new AEServer(root,host,store,{});
 const initial=native('state');
 const bound={projectPath,expectedRevision:7,documentInstance:initial.documentInstance};
 function request(body={},url='/project'){
  const req=Readable.from([Buffer.from(JSON.stringify({projectPath,action:'close',operationId:'save-close',...body}))]);
  Object.assign(req,{method:'POST',url,headers:{authorization:'Bearer '+server.token}});
  return new Promise(resolve=>server.handle(req,{writeHead(){},end(x){resolve(JSON.parse(x));}}));
 }
 function row(status,render=false){queue.numItems=1;queue.rows=[{status:statuses[status]??status,render}];}
 return {server,app,host,bound,stats,native,project,queue,request,row,projectPath,context};
}
test('AE close accepts pinned and ordinary unbound clients, verifies disk and never re-dispatches on replay',async t=>{
 for(const bind of [true,false]){
  const f=fixture(t);f.row('DONE');
  const p=bind?f.bound:{};
  const result=await f.request(p);
  assert.equal(result.status,'success',result.code);assert.equal(result.persistence,'savedVerified');
  assert.equal(result.closed,true);assert.equal(f.stats.saves,1);assert.equal(f.stats.closes,1);
  assert.equal((await f.request(p)).replayed,true);assert.equal(f.stats.closes,1);
 }
});
test('native queue observations reject active, pending, paused, missing and inconsistent AE states',async t=>{
 const f=fixture(t);
 for(const status of ['QUEUED','RENDERING','WILL_CONTINUE','NEEDS_OUTPUT']){
  f.row(status);assert.equal(f.native('state').renderQueueState,'busy');
  assert.throws(()=>f.native('saveForClose',f.bound),/AE_RENDER_QUEUE_BUSY/);
  assert.equal((await f.request()).code,'AE_RENDER_QUEUE_BUSY');
 }
 for(const status of ['UNQUEUED','DONE','USER_STOPPED','ERR_STOPPED']){
  f.row(status);assert.equal(f.native('state').renderQueueState,'idle');
 }
 f.row('UNQUEUED',true);assert.throws(()=>f.native('saveForClose',f.bound),/BUSY/);
 f.row('NEW_UNKNOWN_ENUM');assert.equal((await f.request()).code,'AE_RENDER_QUEUE_UNKNOWN');
 f.queue.rows=[];assert.throws(()=>f.native('saveForClose',f.bound),/AE_RENDER_QUEUE_UNKNOWN/);
 f.queue.numItems=0;
 for(const [obj,key] of [[f.app,'isRenderEngine'],[f.app,'isWatchFolder'],[f.queue,'rendering']]){
  obj[key]=true;assert.throws(()=>f.native('saveForClose',f.bound),/AE_RENDER_QUEUE_BUSY/);
  obj[key]=undefined;assert.throws(()=>f.native('saveForClose',f.bound),/AE_RENDER_QUEUE_UNKNOWN/);
  obj[key]=false;
 }
 assert.equal(f.stats.saves,0);assert.equal(f.stats.closes,0);
 f.row('QUEUED');
 assert.equal((await f.request({action:'save',operationId:'ordinary-save'})).persistence,'savedVerified');
 assert.equal(f.stats.saves,1);assert.equal(f.stats.closes,0);
});
test('native checks at both dispatch boundaries stop queue races after server preflight',async t=>{
 for(const stage of ['saveForClose','closeSaved']){
  const f=fixture(t);f.host.beforeCommand=action=>{if(action===stage)f.row('WILL_CONTINUE');};
  assert.equal((await f.request(f.bound)).code,'AE_RENDER_QUEUE_BUSY');
  assert.equal(f.stats.saves,stage==='saveForClose'?0:1);assert.equal(f.stats.closes,0);
  assert.equal((await f.request(f.bound)).code,'RECOVERY_REQUIRED');assert.equal(f.stats.closes,0);
 }
});
test('same-path document replacement or revision change is refused before save and after it',async t=>{
 for(const stage of ['initial','saveForClose','closeSaved']){
  for(const field of ['revision','instance']){
   const f=fixture(t);
   const replace=()=>{if(field==='revision')f.project.revision++;else f.context.$.global.SK_AE.instance='reopened';};
   if(stage==='initial')replace();
   f.host.beforeCommand=action=>{if(action===stage)replace();};
   const response=await f.request(f.bound);
   assert.equal(response.code,field==='revision'?'PROJECT_REVISION_MISMATCH':'PROJECT_INSTANCE_CHANGED');
   assert.equal(f.stats.saves,stage==='closeSaved'?1:0);assert.equal(f.stats.closes,0);
  }
 }
 const f=fixture(t);
 f.host.beforeState=n=>{if(n===2)f.project.rootFolder.id++;};
 assert.equal((await f.request()).code,'PROJECT_INSTANCE_CHANGED');
 assert.equal(f.stats.saves,0);assert.equal(f.stats.closes,0);
});
test('AE refuses missing identity, a post-save disk change, and a stale revision on native dispatch',async t=>{
 const f=fixture(t);
 assert.equal((await f.request({documentInstance:''})).code,'INVALID_DOCUMENT_INSTANCE');
 assert.throws(()=>f.native('saveForClose',{projectPath:f.projectPath}),/PROJECT_IDENTITY_UNKNOWN/);
 f.host.beforeCommand=action=>{if(action==='closeSaved')fs.writeFileSync(f.projectPath,'changed on disk');};
 assert.equal((await f.request()).code,'AE_PROJECT_FILE_CHANGED');
 assert.equal(f.stats.saves,1);assert.equal(f.stats.closes,0);
});
test('AE test cleanup and delayed exit refuse newly pending work',async t=>{
 const f=fixture(t);f.row('QUEUED');
 assert.equal((await f.request({},'/close-test')).code,'AE_RENDER_QUEUE_BUSY');
 f.project.dirty=false;f.project.numItems=0;f.project.file=null;f.queue.numItems=0;
 const now=f.native('state');f.row('WILL_CONTINUE');
 assert.throws(()=>f.native('retireEmptyTest',{documentInstance:now.documentInstance,expectedRevision:now.revision}),/AE_RENDER_QUEUE_BUSY/);
 assert.equal(f.stats.closes,0);assert.equal(f.stats.quits,0);
});
test('the shared bridge preserves the caller session, instance and revision across AE close dispatch',async t=>{
 const {client}=require('../../shared/bridge-client.cjs'),{journal}=require('../../shared/journal.cjs');
 const f=fixture(t),sent=[],transport={request:async(app,route,p,session)=>{
  sent.push({app,route,p,session});
  return f.request(p,route);
 }};
 const {invoke}=client({ledger:journal(path.dirname(f.projectPath)),transport,authorize:(d,t,i)=>i});
 const request={action:'ae.project.close',operationId:'ae-close',target:{...f.bound,sessionId:'local-test'},input:{}};
 const receipt=await invoke('execute',request);
 assert.equal(sent.length,1,JSON.stringify(receipt));
 assert.deepEqual(sent[0],{app:'ae',route:'/project',session:'local-test',p:{...f.bound,action:'close',operationId:'ae-close'}});
 assert.equal(receipt.status,'success',receipt.code);
 assert.equal(f.stats.saves,1);assert.equal(f.stats.closes,1);
});
test('an observed empty interval invalidates a same-path AE identity even with the same root and revision',t=>{
 const f=fixture(t);f.app.project=null;
 assert.equal(f.native('state').documentInstance,null);
 f.app.project=f.project;
 assert.throws(()=>f.native('saveForClose',f.bound),/PROJECT_INSTANCE_CHANGED/);
 assert.equal(f.stats.saves,0);
});
