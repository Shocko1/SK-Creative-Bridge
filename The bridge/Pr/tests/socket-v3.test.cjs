'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),{once}=require('node:events');
const {Server}=require('../src/server.cjs'),{read}=require('../src/store.cjs');
const WS=require('../vendor/ws');
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function waitFor(fn){for(let i=0;i<200;i++){if(fn())return;await pause(10);}throw Error('WAIT_TIMEOUT');}
async function fixture(t){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'sk-ws-'));
 const server=new Server(root,async()=>({ok:true}),{appVersion:'27.0.1',appData:root});
 t.after(async()=>{await server.stop();fs.rmSync(root,{recursive:true,force:true});});
 await server.start();
 const transport=server.uxp,ep=read(transport.endpoint);
 async function connect(extra={},endpoint=ep){
  const socket=new WS('ws://127.0.0.1:'+endpoint.port+'/uxp-ws');
  const messages=[];
  socket.on('message',data=>messages.push(JSON.parse(String(data))));
  await once(socket,'open');
  const send=m=>socket.send(JSON.stringify({role:'worker',workerStartedAt:123,protocol:3,serverSessionId:endpoint.serverSessionId,...m}));
  send({type:'hello',hostVersion:'27.0.1',workerVersion:'0.4.0',token:endpoint.uxpToken,...extra});
  return {send,messages,socket};
 }
 return {root,server,transport,connect,ep};
}
test('loopback websocket authenticates and recovers after a dropped response without redispatch',async t=>{
 const {connect,transport,server}=await fixture(t);
 const invalid=await connect({token:'f'.repeat(64)});
 await once(invalid.socket,'close');
 assert.equal(transport.ready(),false);
 const one=await connect();
 await waitFor(()=>one.messages.length===1);
 const result=transport.call('linked-razor',{operationId:'cut1',target:{sequenceId:'S'}});
 await waitFor(()=>one.messages.length===2);
 const job=one.messages[1];
 assert.equal(job.type,'dispatch');
 assert.equal(read(transport.current).state,'running');
 const claim={type:'claim',operationId:job.operationId,stepId:job.stepId,requestId:job.requestId};
 one.send({...claim,state:'running'});
 one.socket.close();
 await waitFor(()=>!transport.ready());
 const two=await connect();
 await waitFor(()=>two.messages.length===2);
 assert.equal(two.messages[1].type,'query-claim');
 assert.equal(two.messages[1].requestId,job.requestId);
 assert.throws(()=>server.store.lock(),/reconciliation/);
 two.send({...claim,state:'completed',result:{segments:2}});
 assert.equal((await result).segments,2);
 assert.equal(transport.inspect({requestId:job.requestId}).receipt.state,'completed');
 assert.equal(fs.existsSync(transport.current),false);
 await server.stop();
 assert.equal(fs.existsSync(transport.endpoint),false);
});
test('worker restart leaves uncertain claims isolated across server and file-mode restarts',async t=>{
 const {connect,transport,server,root}=await fixture(t);
 const one=await connect();
 await waitFor(()=>transport.ready());
 const result=transport.call('effects',{operationId:'op',action:'add'}).catch(e=>e.message);
 await waitFor(()=>one.messages.length===2);
 one.socket.terminate();
 await waitFor(()=>!transport.ready());
 await connect({workerStartedAt:456});
 assert.equal(await result,'UNCERTAIN_HOST_RESTARTED');
 await server.stop();
 const next=new Server(root,async()=>({ok:true}),{appVersion:'27.0.1',appData:root,transport:'file-v2'});
 try{await next.start();assert.throws(()=>next.store.lock(),/reconciliation/);}finally{await next.stop();}
});
async function interrupted(t,action='catalog',inJob=false){
 const f=await fixture(t),one=await f.connect();
 await waitFor(()=>f.transport.ready());
 const input={operationId:'lost',action,readOnly:true};
 if(inJob){
  f.transport.jobOptions={box:f.root,home:path.join(f.root,'user')};
  const dir=path.join(f.root,'One time use things','fixture');
  fs.mkdirSync(dir,{recursive:true});
  input.target={projectPath:path.join(dir,'fixture.prproj')};
 }
 const result=f.transport.call('effects',input)
  .then(()=>assert.fail('A stale read must not become a successful reply'),e=>e.message);
 await waitFor(()=>one.messages.length===2);
 const {requestId,stepId,operationId,workerStartedAt}=one.messages[1];
 one.socket.terminate();
 await waitFor(()=>!f.transport.ready());
 const terminal={type:'claim',requestId,stepId,operationId,workerStartedAt,state:'completed',hostMs:4,result:{items:[]}};
 const file=path.join(f.transport.dir,'claim-'+requestId+'.json');
 const output=path.join(f.transport.runtime,requestId+'.json');
 const restart=async()=>{
  const next=await f.connect({workerStartedAt:456});
  await waitFor(()=>next.messages.length===1);
  assert.equal(await result,'UNCERTAIN_HOST_RESTARTED');
  assert.deepEqual(next.messages.map(m=>m.type),['ready']);
  return next;
 };
 return {...f,terminal,file,output,restart,result};
}
test('only a terminal matching private read receipt retires the transport pointer, without replay',async t=>{
 for(const failed of [false,true]){
  const {transport,server,terminal,file,restart}=await interrupted(t);
  if(failed){terminal.state='failed';terminal.code='FILTER_REQUIRED';delete terminal.result;}
  fs.writeFileSync(file,JSON.stringify(terminal));
  await restart();
  const check=transport.inspect({requestId:terminal.requestId});
  assert.equal(check.pending,null);
  assert.equal(fs.existsSync(transport.current),false);
  assert.equal(check.receipt.recoveredProbe,true);
  for(const key of ['requestId','operationId','stepId','workerStartedAt','state','code','result'])
   assert.deepEqual(check.receipt[key],terminal[key]);
  assert.deepEqual(read(file),terminal);
  server.store.lock()();
 }
});
test('a fresh server recovers an old probe into its original registered job only',async t=>{
 const {transport,server,root,terminal,file,output,connect,result}=await interrupted(t,'inspect',true);
 const {projectPath}=read(transport.current);
 fs.writeFileSync(file,JSON.stringify(terminal));
 await server.stop();
 assert.equal(await result,'UXP_RESULT_UNCERTAIN');
 const fresh=new Server(root,async()=>({ok:true}),{appVersion:'27.0.1',appData:root});
 fresh.uxp.jobOptions=transport.jobOptions;
 try{
  await fresh.start();
  const peer=await connect({workerStartedAt:456},read(fresh.uxp.endpoint));
  await waitFor(()=>peer.messages.length===1);
  assert.equal(fresh.uxp.pending,null);
  const local=path.join(path.dirname(projectPath),'SK Runtime','Premiere','UXP',terminal.requestId+'.json');
  assert.equal(read(local).projectPath,projectPath);
  assert.deepEqual(fresh.uxp.inspect({requestId:terminal.requestId}).receipt,read(local));
  assert.equal(fs.existsSync(output),false);
  assert.equal(fs.existsSync(transport.current),false);
  assert.deepEqual(peer.messages.map(m=>m.type),['ready']);
 }finally{await fresh.stop();}
});
test('a restarted worker cannot acknowledge a write belonging to its predecessor',async t=>{
 const {transport,server,terminal,file,output,restart}=await interrupted(t,'add');
 fs.writeFileSync(file,JSON.stringify(terminal));
 const next=await restart();
 next.send({...terminal,workerStartedAt:456});
 await new Promise(resolve=>{next.socket.once('pong',resolve);next.socket.ping();});
 assert.equal(transport.inspect({}).workerChanged,true);
 assert.equal(fs.existsSync(output),false);
 assert.throws(()=>server.store.lock(),/reconciliation/);
});
test('missing, running, malformed, conflicting or substituted probe evidence keeps the dispatch guard',async t=>{
 const {transport,server,terminal,file,output,restart}=await interrupted(t);
 const original=read(transport.current);
 await restart();
 function blocked(){
  transport.recoverProbe();
  assert.equal(transport.pending.requestId,terminal.requestId);
  assert.throws(()=>server.store.lock(),/reconciliation/);
 }
 for(const patch of [{state:'running'},{state:'failed'},{hostMs:-1},{operationId:'other'},
  {workerStartedAt:456},{requestId:'f'.repeat(32)},{stepId:'0'.repeat(64)},{result:null}]){
  fs.writeFileSync(file,JSON.stringify({...terminal,...patch}));
  blocked();
 }
 fs.writeFileSync(file,'{');
 blocked();
 fs.writeFileSync(file,JSON.stringify(terminal));
 fs.writeFileSync(transport.current,JSON.stringify({...original,operationId:'changed'}));
 blocked();
 fs.writeFileSync(transport.current,JSON.stringify(original));
 assert.equal(fs.existsSync(output),false);
 fs.writeFileSync(output,JSON.stringify({state:'different'}));
 blocked();
 assert.deepEqual(read(output),{state:'different'});
});
test('real worker module round trip persists the claim before the host and handles busy reconnects',async t=>{
 const {transport,ep}=await fixture(t);
 const worker=require('../uxp/socket.js'),files=new Map();
 let count=0;
 const helpers={
  read:async(_,name)=>files.get(name),
  write:async(_,name,data)=>files.set(name,data),
  dispatch:async(_,job)=>{count++;assert.equal(files.get('claim-'+job.id+'.json').state,'running');return {ok:true};}
 };
 const previous=global.WebSocket;
 global.WebSocket=WS;
 try{
  const connection=worker.connect(null,ep,{hostVersion:'27.0.1',workerVersion:'0.4.0',startedAt:900},helpers);
  await waitFor(()=>transport.ready());
  assert.equal((await transport.call('effects',{operationId:'new',action:'add'})).ok,true);
  assert.equal(count,1);
  assert.equal([...files.values()][0].state,'completed');
  worker.disconnect();
  await connection;
 }finally{global.WebSocket=previous;}
});
