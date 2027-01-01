'use strict';
const {test}=require('node:test'), assert=require('node:assert/strict'), path=require('node:path'),os=require('node:os'),fs=require('node:fs'),vm=require('node:vm');
const bridge=path.resolve(__dirname,'../../The bridge');
const {client}=require('../../The bridge/shared/bridge-client.cjs');
const {journal}=require('../../The bridge/shared/journal.cjs');
const {select,compare}=require('../../The bridge/shared/adobe-discovery.cjs');
const {Client}=require('../../The bridge/Mcp/node_modules/@modelcontextprotocol/sdk/dist/cjs/client/index.js');
const {StdioClientTransport}=require('../../The bridge/Mcp/node_modules/@modelcontextprotocol/sdk/dist/cjs/client/stdio.js');
function fixture(t,send=async()=>({status:'success'})){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'sk-fixture-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const calls=[];
 const c=client({ledger:journal(dir),transport:{request:async(...args)=>{calls.push(args);return send(...args)}},authorize:(d,t,i)=>i});
 return {invoke:c.invoke,calls,dir};
}
test('SDK starts over stdio and exposes exactly four tools with valid state and help',async t=>{
 const c=new Client({name:'test',version:'1.0.0'});
 await c.connect(new StdioClientTransport({command:process.execPath,args:[path.join(bridge,'Mcp/server.cjs')],env:{LOCALAPPDATA:process.env.LOCALAPPDATA,SystemRoot:process.env.SystemRoot,APPDATA:process.env.APPDATA}}));
 t.after(()=>c.close());
 const tools=(await c.listTools()).tools.map(v=>v.name);
 assert.deepEqual(tools,['adobe_state','adobe_help','adobe_execute','adobe_operations']);
 for(const [name,args] of [['adobe_state',{app:'pr'}],['adobe_help',{action:'ae.property.setProperty'}],['adobe_operations',{action:'list'}]]){
  const reply=await c.callTool({name,arguments:args});
  assert.equal(JSON.parse(reply.content[0].text).status,'success');
 }
 const bad=await c.callTool({name:'adobe_execute',arguments:{action:'system.exec'}});
 assert.ok(bad.isError);
});
test('15-step batch executes once, resumes by ID across clients and separates previews',async t=>{
 const {invoke,calls,dir}=fixture(t,async()=>({status:'success',revision:'R2'}));
 const plan={operationId:'batch-15',target:{projectPath:'D:/sample.prproj',sessionId:'live'},
   steps:Array.from({length:15},(_,i)=>({action:'pr.project.save',id:'save'+i}))};
 assert.equal((await invoke('execute',{...plan,phase:'preview'})).count,15);
 assert.equal(calls.length,0);
 assert.equal((await invoke('execute',plan)).count,15);
 assert.equal((await invoke('execute',plan)).replayed,true);
 assert.equal(calls.length,15);
 assert.equal(new Set(calls.map(c=>c[2].operationId)).size,15);
 const next=client({ledger:journal(dir)});
 assert.equal((await next.invoke('operations',{id:plan.operationId})).count,15);
 assert.equal((await invoke('execute',{...plan,steps:plan.steps.slice(0,1)})).code,'OPERATION_CONFLICT');
});
test('lost reply never tries a second mutation',async t=>{
 const {invoke,calls}=fixture(t,async()=>{throw Error('TRANSPORT_LOST_AFTER_SEND')});
 const plan={operationId:'save-it',target:{projectPath:'D:/sample.prproj',sessionId:'live'},action:'pr.project.save'};
 assert.equal((await invoke('execute',plan)).status,'uncertain');
 assert.equal((await invoke('execute',plan)).replayed,true);
 assert.equal(calls.length,1);
});
test('valid prior result reference and rejections for invalid dependencies or unknown fields',async t=>{
 const {invoke,calls}=fixture(t,async()=>({status:'success',id:'item-3',revision:'r'}));
 const plan={operationId:'ref',target:{projectPath:'D:/sample.prproj',sessionId:'live'},
  steps:[{id:'source',action:'pr.project.tree'},{id:'rename',action:'pr.project.rename-item',input:{name:'سلام',itemId:{fromStep:'source',field:'id'}}}]};
 const result=await invoke('execute',plan);
 assert.equal(result.status,'success');
 assert.equal(calls[1][2].itemId,'item-3');
 assert.equal(calls[1][2].expectedRevision,'r');
 plan.steps[1].input.itemId.fromStep='bad';
 assert.equal((await invoke('execute',plan)).code,'INVALID_STEP_REFERENCE');
 assert.equal((await invoke('execute',{action:'pr.project.status',input:{action:'save'}})).code,'INVALID_INPUT');
 assert.equal(calls.length,2);
});
test('scoped plans cannot read outside roots or bypass session checks',async()=>{
 const {invoke}=client();
 assert.equal((await invoke('execute',{action:'pr.project.save',operationId:'q'})).code,'SESSION_REQUIRED');
 assert.equal((await invoke('execute',{action:'local.media.probe',input:{sourcePath:process.execPath}})).code,'PROJECT_SCOPE_REQUIRED');
 assert.equal((await invoke('execute',{planFile:process.execPath,planSha256:'a'.repeat(64)})).code,'PROJECT_SCOPE_REQUIRED');
});
test('ES3 parser treats data as inert JSON with no global JSON implementation',()=>{
 const c={JSON:null,$:{global:{JSON:null}}};
 vm.runInNewContext(fs.readFileSync(path.join(bridge,'Pr/host/base.jsx'),'utf8'),c);
 assert.deepEqual(JSON.parse(c.PrBridgeJSON.stringify({a:NaN,b:Infinity,c:-Infinity})),{a:null,b:null,c:null});
 const text={word:'سلام\n"hi"\t',ar:[true,null,1.4e-4,false]};
 assert.deepEqual(JSON.parse(c.PrBridgeJSON.stringify(c.PrBridgeJSON.parse(JSON.stringify(text)))),text);
 for(const bad of ['({a:1})','[01]','{"x":1,}','"\\z"','{"__proto__":1}','{"x":evil()}','null()'])assert.throws(()=>c.PrBridgeJSON.parse(bad));
});
test('CEP wire parser keeps exact primitive types in a host with a third-party JSON object',()=>{
 const globalCodec={parse(){return {ok:1}},stringify(){return '1'}};
 const c={JSON:globalCodec,$:{global:{JSON:globalCodec}}};
 vm.runInNewContext(fs.readFileSync(path.join(bridge,'Pr/host/base.jsx'),'utf8'),c);
 assert.equal(c.JSON,globalCodec);
 const sample={ok:true,values:[false,0,1,'true',null,'0',-1.237e-8,2e16],rows:Array.from({length:500},(_,n)=>({index:n,ok:n%2===0}))};
 const value=c.PrBridgeJSON.parse(JSON.stringify(sample));
 assert.equal(value.ok,true);assert.equal(value.values[0],false);assert.equal(value.values[4],null);
 assert.deepEqual(JSON.parse(c.PrBridgeJSON.stringify(value)),sample);
 for(const bad of ['{"ok":true,"ok":1}','[truefalse]','1e309','1e-','-','[-.1]','012','3.','[.2]','-e0','0x1','{"__proto__":1}'])
  assert.throws(()=>c.PrBridgeJSON.parse(bad),/INVALID_JSON/);
});
test('explicit launch preview works without an existing editor but never bypasses editing guards',async t=>{
 const {invoke,calls}=fixture(t);
 for(const app of ['pr','ae','me']){
  const p={operationId:'launch-'+app,phase:'preview',action:app+'.host.launch'};
  assert.equal((await invoke('execute',p)).status,'success');
 }
 const steps=[{id:'start',action:'pr.host.launch'},{id:'save',action:'pr.project.save'}];
 assert.equal((await invoke('execute',{operationId:'guard',phase:'preview',steps})).code,'SESSION_REQUIRED');
 assert.equal(calls.length,0);
});
test('discovery defaults to the newest official version and rejects an older running editor',()=>{
 const h=(version,sessions=[],tag='')=>({app:'ae',product:'After Effects '+tag,company:'Adobe',version,sessions});
 const items=[h('26.5.4',[{pid:20,roleKnown:true}]),h('27.0.1x10',[{pid:30,helper:true,roleKnown:true}]),h('28.0',[],'Beta')];
 assert.throws(()=>select(items,'ae'),/OLDER_EDITOR_RUNNING/);
 assert.equal(select(items,'ae','2026').pid,20);
 assert.equal(select([items[0],items[2]],'ae').pid,20);
 assert.throws(()=>select([items[0],h('27.0.1',[{pid:42,roleKnown:true}])],'ae'),/MULTIPLE_EDITORS/);
 assert.throws(()=>select([items[0],h('26.5.5')],'ae','2026'),/OLDER_EDITOR_RUNNING/);
 assert.equal(select([h('27.0.1x9'),h('27.0.1x10'),items[2]],'ae').version,'27.0.1x10');
 assert.equal(select(items.slice(1),'ae').version,'27.0.1x10');
 assert.throws(()=>select(items,'ae','2027'),/INCOMPATIBLE/);
 assert.ok(compare('27.0.1x10','27.0.1x9')>0);
});
