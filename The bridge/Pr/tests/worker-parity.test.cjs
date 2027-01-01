'use strict';
// In-memory protocol regression. It never binds a socket, opens Premiere or writes a claim to disk.
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {createRequire}=require('node:module'),{EventEmitter}=require('node:events'),vm=require('node:vm');
const file=rel=>path.resolve(__dirname,'..',rel);
const source=rel=>fs.readFileSync(file(rel),'utf8');
const manifest=JSON.parse(source('uxp/manifest.json'));
function load(rel,extra,locals={}){
 const cx={module:{exports:{}},require:createRequire(file(rel)),Buffer,setTimeout,clearTimeout,...locals};
 vm.runInNewContext(source(rel)+'\n'+extra,cx,{filename:rel});
 return cx.module.exports;
}
const {SocketTransport,allowed}=load('src/socket.cjs','module.exports.allowed=Array.from(allowed);');
function worker(){
 // Check that dispatch points to actual exported functions, but substitute their native execution.
 const local=createRequire(file('uxp/worker.js'));
 return load('uxp/worker.js','module.exports={dispatch,startedAt,workerVersion,hostVersion};',{
  require(name){
   if(name==='uxp')return {host:{version:'27.1'},storage:{localFileSystem:{}},entrypoints:{setup(){}}};
   if(name==='premierepro')return {};
   const real=local(name);
   return new Proxy(real,{get(obj,k){
    assert.equal(typeof obj[k],'function',name+' missing '+k);
    return ()=>({name,method:k});
   }});
  }
 });
}
test('server allowed, worker permitted and the dispatched action names are identical',()=>{
 const {permitted}=load('uxp/socket.js','module.exports.permitted=permitted;');
 const names=Array.from(source('uxp/worker.js').matchAll(/job\.action\s*===\s*['"]([^'"]+)['"]/g),m=>m[1]);
 assert.ok(allowed.includes('encoder')&&allowed.includes('advanced')&&allowed.includes('frames'));
 assert.deepEqual(Array.from(permitted).sort(),Array.from(allowed).sort());
 assert.deepEqual(names.sort(),Array.from(allowed).sort());
 assert.match(source('uxp/'+manifest.main),/<script\s+src=["']worker\.js["']/);
});
test('packaged worker passes an in-memory socket handshake and every permitted operation resolves a handler',async()=>{
 const w=worker();assert.equal(w.workerVersion,manifest.version);
 const endpoint={protocol:3,port:56000,serverSessionId:'a'.repeat(32),uxpToken:'1'.repeat(64)};
 const folder={nativePath:'simulated'},claims=new Map(),sent=[];
 let client;
 class LocalSocket{
  constructor(){client=this;this.readyState=1;}
  send(text){sent.push(JSON.parse(text));}
  close(){this.readyState=3;this.onclose();}
 }
 const socket=load('uxp/socket.js','',{WebSocket:LocalSocket});
 const connected=socket.connect(folder,endpoint,w,{read:async(_,key)=>claims.get(key),write:async(_,key,v)=>claims.set(key,v),dispatch:w.dispatch});
 const server=Object.assign(Object.create(SocketTransport.prototype),{session:endpoint.serverSessionId,major:'27',token:endpoint.uxpToken});
 const peer=Object.assign(new EventEmitter(),{readyState:1,terminate(){this.emit('close')},send(text){this.output=text}});
 try{
  server.connect(peer);client.onopen();peer.emit('message',JSON.stringify(sent.shift()),false);
  assert.equal(server.worker?.workerVersion,manifest.version,'The server must accept the packaged UXP version');
  await client.onmessage({data:peer.output});
  for(const [n,action] of allowed.entries()){
   const requestId=String(n+1).padStart(32,'0'),stepId=requestId.repeat(2);
   server.send({type:'dispatch',requestId,stepId,operationId:'local-'+n,action,
    payload:{frames:[{seconds:0}],request:{},receipt:{}}});
   await client.onmessage({data:peer.output});
   const result=sent.shift();
   assert.equal(result?.state,'completed',action+' failed: '+result?.code);
   assert.equal(result.requestId,requestId);
   assert.equal(claims.get('claim-'+requestId+'.json').state,'completed');
   if(action==='encoder')assert.deepEqual(result.result,{name:'./encoder.js',method:'immediate'});
   if(action==='advanced')assert.deepEqual(result.result,{name:'./advanced.js',method:'execute'});
  }
 }finally{peer.emit('close');client.close();}
 assert.equal(await connected,true);
});
test('advanced service accepts the packaged worker version before requesting a shot',async()=>{
 const {execute}=require('../src/advanced.cjs');
 let calls=0;
 const response=await execute({lock:()=>()=>{}},async action=>{
  assert.equal(action,'advancedContext');return {ok:true,clip:{type:'video',index:0,track:0}};
 },{heartbeat:()=>({workerVersion:manifest.version}),call:async action=>{
  assert.equal(action,'advanced');calls++;return {effects:[]};
 }},{action:'inspect',mode:'effects',nodeId:'clip',target:{projectPath:path.join(__dirname,'sample.prproj'),sequenceId:'seq'}});
 assert.equal(response.status,'success',response.code);assert.equal(calls,1);
});
test('the encoder refuses legacy workers before creating a claim and accepts the packaged version',async()=>{
 const server=Object.assign(Object.create(SocketTransport.prototype),{active:{readyState:1},pending:{},worker:{workerVersion:'0.5.6'}});
 await assert.rejects(server.call('encoder',{}),/UXP_ENCODER_0_5_7_REQUIRED/);
 server.worker.workerVersion=manifest.version;
 // Stop at a simulated pending request, before any journal or network operation.
 await assert.rejects(server.call('encoder',{}),/UXP_OPERATION_STILL_RUNNING/);
});
