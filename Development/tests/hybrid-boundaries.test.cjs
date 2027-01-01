'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const {Readable}=require('node:stream');
const sandbox=fs.mkdtempSync(path.join(os.tmpdir(),'sk-hybrid-boundaries-'));
const oldLocal=process.env.LOCALAPPDATA;
process.env.LOCALAPPDATA=path.join(sandbox,'adapter');
test.after(()=>{
 if(oldLocal==null)delete process.env.LOCALAPPDATA;else process.env.LOCALAPPDATA=oldLocal;
 assert.equal(path.dirname(sandbox),path.resolve(os.tmpdir()));
 assert.match(path.basename(sandbox),/^sk-hybrid-boundaries-[A-Za-z0-9_-]+$/);
 fs.rmSync(sandbox,{recursive:true,force:true});
});
const base='../../The bridge/';
const store=require(base+'Pr/src/store.cjs'),{client}=require(base+'shared/bridge-client.cjs');
const {journal}=require(base+'shared/journal.cjs'),policy=require(base+'shared/policy.cjs');
const auth=require(base+'shared/wire-access.cjs');
const {snapshot}=require(base+'Pr/src/persistence.cjs');
const {schemas}=require(base+'shared/schemas/catalog.cjs');
function fixture(ext='.prproj'){
 const dir=fs.mkdtempSync(path.join(sandbox,'job-'));
 const projectPath=path.join(dir,'اختبار & review'+ext);
 policy.grant(dir,['read','edit','export']);
 fs.writeFileSync(projectPath,ext==='.prproj'?'<PremiereData>before</PremiereData>':'RIFX1234Egg!before');
 return {dir,target:{projectPath,sessionId:'active',sequenceId:'S1'},ledger:journal(path.join(dir,'shared-ops'))};
}
test('each native credential authorizes just its scope, repeated refresh rotates write/export credentials',()=>{
 for(const app of ['pr','ae']){
  const s=auth.protect({token:crypto.randomBytes(32).toString('hex')},app);
  assert.equal(new Set([s.token,s.editToken,s.exportToken]).size,3);
  const verbs=['read','edit','export'];
  const old=s.editToken;
  for(const d of Object.values(schemas).filter(d=>(d.app==='me'?'pr':d.app)===app&&d.route.startsWith('/'))){
   const data=d.route==='/state'?undefined:{action:d.verb};
   const key=auth.tokenFor(s,d.route,data);
   const scope=auth.authenticate(s,null,{authorization:'Bearer '+key});
   assert.equal(scope,d.access,d.action);
   for(const v of verbs)assert.equal(auth.permits(s,v,d.route,data),v===d.access,d.action);
   assert.equal(auth.authenticate(s,null,{authorization:'Bearer '+key,origin:'https://invalid.example'}),null);
  }
  auth.protect(s,app);
  assert.equal(auth.authenticate(s,null,{authorization:'Bearer '+old}),null);
  assert.equal(auth.permits(s,'read','/project',{action:'save'}),false);
  for(const route of app==='ae'?['/preview','/render']:['/frames']){
   assert.equal(auth.permits(s,'edit',route,{action:'ignored'}),false);
   assert.equal(auth.tokenFor(s,route,{action:'ignored'}),s.exportToken);
  }
  assert.equal(store.clean(s).editToken,'[REDACTED]');
 }
});
test('both HTTP adapters refuse a read or export token on a write before host dispatch',async()=>{
 const root=fs.mkdtempSync(path.join(sandbox,'hosts-'));
 const pr=new (require(base+'Pr/src/server.cjs').Server)(root,()=>assert.fail('native dispatch'));
 const ae=new (require(base+'Ae/src/server.cjs').AEServer)(root,{},store,{});
 for(const [server,app] of [[pr,'pr'],[ae,'ae']]){
  server.session=auth.protect({token:server.token},app);
  for(const key of ['token','exportToken']){
   const q=Readable.from([Buffer.from('{"action":"save"}')]);
   Object.assign(q,{headers:{authorization:'Bearer '+server.session[key]},method:'POST',url:'/project'});
   let status,result;
   await server.handle(q,{writeHead(code){status=code},end(value){result=JSON.parse(value)}});
   assert.equal(status,403);
   assert.equal(result.code,'SCOPE_DENIED');
  }
 }
});
test('legacy Python and JS commands share the same route inventory and scoped tokens',()=>{
 const json=require(base+'shared/legacy-routes.json');
 const python=path.resolve(__dirname,'../../Tools/In use/Python/python.exe');
 const runner=fs.existsSync(python)?python:process.env.SK_TEST_PYTHON||'python';
 for(const app of ['Pr','Ae']){
  const cmds=require(base+app+'/client.cjs').commands;
  assert.deepEqual(cmds,json[app.toLowerCase()]);
  const s=auth.protect({token:crypto.randomBytes(32).toString('hex')},app.toLowerCase());
  const source='import runpy,json,sys; c=runpy.run_path(sys.argv[1]); s=json.load(sys.stdin); t=c["_wire"].token_for; assert t(s,"/state")==s["token"]; assert t(s,"/project",{"action":"save"})==s["editToken"]; print(json.dumps(c["COMMANDS"]))';
  const result=require('node:child_process').spawnSync(runner,['-I','-B','-c',source,path.resolve(__dirname,base+app+'/client.py')],{encoding:'utf8',input:JSON.stringify(s),windowsHide:true});
  assert.equal(result.status,0,(result.error||result.stderr)+'');
  assert.deepEqual(JSON.parse(result.stdout),cmds);
 }
});
test('action help probes once, reports explicit blockers and supports offline inspection',async()=>{
 let calls=0;
 const {invoke}=client({transport:{state:async()=>{calls++;return {connected:true,editorBuild:'27.0.1.7',uxpReady:false,sequenceId:'S1'}}}});
 const request={action:'pr.precision.add-transition'};
 assert.equal((await invoke('help',request)).availability.reason,'UXP_PANEL_NOT_CONNECTED');
 assert.equal((await invoke('help',{...request,live:false})).availability,undefined);
 await invoke('help',{topic:'precision'});
 assert.equal(calls,1);
 const live=await client({transport:{state:async()=>({connected:true,editorBuild:'99.0.0.0',sequenceId:'S1'})}}).invoke('help',{action:'pr.linked.cut'});
 assert.equal(live.availability.reason,'LINKED_RAZOR_HOST_BUILD_UNVERIFIED');
 assert.equal(live.undoable,false);assert.equal(live.mutatesDisk,true);
});
test('direct delivery help distinguishes a closed dedicated start from existing short-version BridgeTalk',async()=>{
 const help=require(base+'shared/discovery-help.cjs').describe({action:'me.export.composition'});
 const api=require(base+'shared/live-help.cjs');
 let running=false;
 const io={state:async app=>app==='me'?(running?{connected:true,appVersion:'27',encoderTarget:'ame-27.0'}:
  {connected:false,code:'AME_NOT_RUNNING'}):{connected:true,editorBuild:app==='pr'?'27.0.1.7':'27.0.1.10'}};
 const discovery={discover:()=>[],select:()=>({version:'27.0.1.6',processCheck:true,pid:running?57:null})};
 const cold=await api.lookup(io,help,discovery);
 assert.equal(cold.availability.mode,'dedicated');assert.equal(cold.template.input.dedicated,true);
 assert.equal(cold.template.input.enqueueOnly,false);assert.equal(help.template.input.enqueueOnly,true);
 running=true;
 const existing=await api.lookup(io,help,discovery);
 assert.equal(existing.availability.mode,'enqueue-only');assert.equal(existing.availability.build,'27.0.1.6');
 assert.equal(api.closedEncoder(discovery).code,'AME_DEDICATED_SESSION_REQUIRED');
});
test('dedicated AME starts only after a closed-host check and a fresh desktop check',async t=>{
 const {target,ledger}=fixture('.aep');target.sequenceId='AE-COMP-17';
 const io=require(base+'shared/transport.cjs'),quiet=require(base+'shared/quiet-boundary.cjs');
 const discovery=require(base+'shared/adobe-discovery.cjs');
 let running=true,active=true,sent=0;
 t.mock.method(discovery,'discover',()=>[]);
 t.mock.method(discovery,'select',()=>({version:'27.0.1.6',processCheck:true,pid:running?57:null}));
 t.mock.method(quiet,'desktopCheck',async()=>active?'DESKTOP_FULLSCREEN_OR_PRESENTING':null);
 t.mock.method(quiet,'guarded',async()=>{throw Error('UNEXPECTED_EXISTING_WINDOW')});
 t.mock.method(io,'request',async(app,path,data)=>{
  assert.equal(app,'me');assert.equal(path,'/media-encoder');assert.equal(data.dedicated,true);
  sent++;return {status:'pending',operationId:data.operationId};
 });
 const {invoke}=client({ledger,authorize:(d,t,p)=>p});
 const tpl=require(base+'shared/discovery-help.cjs').describe({action:'me.export.composition'}).template;
 const p={...tpl,target,input:{...tpl.input,dedicated:true,enqueueOnly:false}};
 assert.equal((await invoke('execute',p)).code,'AME_DEDICATED_SESSION_REQUIRED');
 running=false;
 assert.equal((await invoke('execute',{...p,resume:true})).code,'DESKTOP_FULLSCREEN_OR_PRESENTING');
 assert.equal(sent,0);active=false;
 assert.equal((await invoke('execute',{...p,resume:true})).status,'pending');
 assert.equal((await invoke('execute',p)).replayed,true);assert.equal(sent,1);
});
test('preview reads a transition without writing it and rejects an obsolete revision',async()=>{
 const {target,ledger}=fixture();let calls=0;
 const {invoke}=client({ledger,transport:{request:async(app,route,p)=>{
   calls++;
   assert.equal(route,'/precision');assert.equal(p.action,'inspect-transitions');
   return {status:'success',previewRevision:'a'.repeat(64),items:[]};
 }}});
 const p={operationId:'before',target,phase:'preview',return:'details',action:'pr.precision.remove-transition',
  input:{nodeId:'n',previewRevision:'a'.repeat(64),edge:'end',cutTicks:'22'}};
 const r=await invoke('execute',p);
 assert.equal(r.status,'success',JSON.stringify(r));assert.equal(r.result.hostChecked,true);
 assert.equal(r.result.dispatched,false);assert.equal(r.result.intended.nodeId,'n');
 p.input.previewRevision='b'.repeat(64);p.operationId='stale';
 assert.equal((await invoke('execute',p)).code,'EDIT_PREVIEW_CHANGED');
 assert.equal(calls,2);
});
test('lost transition response reconciles exact native proof and rejects subsequent disk changes',async()=>{
 for(const changed of [false,true]){
  const {target,ledger}=fixture();let calls=0;
  const native=new store.Store(path.join(sandbox,'tools'),{useJobPaths:true});
  const {invoke}=client({ledger,transport:{request:async(app,route,p)=>{
   calls++;
   store.atomic(native.journal(p.target,p.operationId),{kind:'precision-edit',status:'complete',fingerprint:store.hash(p),
    operationId:p.operationId,result:{verified:true,saved:true},saveEvidence:{after:snapshot(target.projectPath)}});
   throw Error('TRANSPORT_LOST_AFTER_SEND');
  }}});
  const p={action:'pr.precision.remove-transition',operationId:'edit-'+changed,target,
   input:{nodeId:'n',previewRevision:'a'.repeat(64),edge:'end',cutTicks:'22'}};
  assert.equal((await invoke('execute',p)).status,'uncertain');
  if(changed)fs.writeFileSync(target.projectPath,'<PremiereData>changed</PremiereData>');
  const r=await invoke('operations',{action:'reconcile',projectPath:target.projectPath,id:p.operationId});
  if(changed)assert.equal(r.code,'PROJECT_DISK_CHANGED',JSON.stringify(r));
  else{assert.equal(r.status,'success',JSON.stringify(r));assert.equal(r.progress.transitions,1);}
  assert.equal((await invoke('execute',p)).replayed,true);assert.equal(calls,1);
 }
});
test('AE reconciliation requires the matching native readback, never just an operation stage',async()=>{
 const {target,ledger}=fixture('.aep');
 let receipt,reads=0;
 const {invoke}=client({ledger,transport:{request:async(app,route,p)=>{
   if(route==='/operations'){
    reads++;
    return {status:'success',operation:receipt,reconciliation:reads>1?'confirmed':'unresolved',reason:'SOURCE_CHANGED'};
   }
   receipt={operationId:p.operationId,stage:'complete',kind:'save',fingerprint:store.hash(p),revision:3,persistence:'savedVerified'};
   throw Error('TRANSPORT_LOST_AFTER_SEND');
 }}});
 const request={action:'ae.project.save',operationId:'ae-save',target};
 assert.equal((await invoke('execute',request)).status,'uncertain');
 const op={action:'reconcile',id:'ae-save',projectPath:target.projectPath};
 assert.equal((await invoke('operations',op)).observed.reason,'SOURCE_CHANGED');
 const result=await invoke('operations',op);
 assert.equal(result.status,'success',JSON.stringify(result));assert.equal(result.afterRevision,3);
});
test('both editors round-trip an explicitly captured history pair with no overwrite or native undo',async()=>{
 for(const app of ['pr','ae']){
  const {dir,target,ledger}=fixture(app==='pr'?'.prproj':'.aep');
  const {projectPath}=target;
  const original=fs.readFileSync(projectPath);
  const live={connected:true,sessionId:target.sessionId,projectPath,dirty:false,revision:3};
  const native=new store.Store(path.join(sandbox,'tools'),{component:app==='ae'?'aftereffects-bridge':'premiere-bridge',useJobPaths:true});
  let writes=0;
  const {invoke}=client({ledger,transport:{
   state:async()=>live,
   request:async(app,route,p)=>{
    if(route==='/history'){
      if(app==='pr')return require(base+'Pr/src/history.cjs').execute(native,async()=>({ok:true,project:{dirty:false,documentId:'D'},items:[]}),p);
      return require(base+'Ae/src/history.cjs').execute({store:native,verifyProject(){},state:async()=>live},p);
    }
    writes++;
    fs.writeFileSync(projectPath,app==='pr'?'<PremiereData>after</PremiereData>':'RIFX1234Egg!after');
    return {status:'success',verified:true,saved:true,revision:3};
   }}});
  const plan={target,action:app+'.project.save',operationId:'pair-'+app,captureHistory:true};
  const result=await invoke('execute',plan);
  assert.equal(result.status,'success',JSON.stringify(result));
  assert.equal(result.history.changed,true,JSON.stringify(result));
  const updated=fs.readFileSync(projectPath);
  for(const action of ['undo','redo','checkpoint-restore']){
   const p={id:plan.operationId,action,projectPath};
   const preview=await invoke('operations',p);
   assert.equal(preview.preview,true,JSON.stringify(preview));assert.equal(fs.existsSync(preview.restoredPath),false);
   assert.equal((await invoke('operations',{...p,confirm:'f'.repeat(64)})).code,'HISTORY_CONFIRMATION_CHANGED');
   const next={...p,confirm:preview.plan};
   const done=await invoke('operations',next);
   assert.equal(done.verified,true,JSON.stringify(done));assert.equal(done.nativeUndo,false);
   assert.deepEqual(fs.readFileSync(done.restoredPath),action==='redo'?updated:original);
   assert.deepEqual(fs.readFileSync(projectPath),updated);
   assert.equal((await invoke('operations',next)).replayed,true);
   if(action==='undo'){
     fs.writeFileSync(done.restoredPath,'external changes');
     assert.equal((await invoke('operations',next)).status,'error');
     assert.equal(fs.readFileSync(done.restoredPath,'utf8'),'external changes');
   }
  }
  assert.equal(writes,1);assert.equal((await invoke('execute',plan)).replayed,true);
  const before=await invoke('operations',{action:'undo',id:plan.operationId,projectPath});
  fs.writeFileSync(projectPath,original);
  assert.equal((await invoke('operations',{action:'undo',id:plan.operationId,projectPath,confirm:before.plan})).code,'HISTORY_CONFIRMATION_CHANGED');
 }
});
