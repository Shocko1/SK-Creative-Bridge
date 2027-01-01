'use strict';
const {test}=require('node:test'), assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');
const {bind}=require('../../The bridge/Pr/src/listen.cjs');
function socket(successAt=Infinity,code='EADDRINUSE'){
 const server=new EventEmitter();server.attempts=[];
 server.listen=(port,host)=>{
   assert.equal(host,'127.0.0.1');server.attempts.push(port);
   queueMicrotask(()=>server.attempts.length===successAt?server.emit('listening'):server.emit('error',Object.assign(Error(code),{code})));
 };
 return server;
}
test('production retains its port allowlist across two bounded passes',async()=>{
 const server=socket(),ports=[56321,56322,56323,56324,56325];
 await assert.rejects(bind(server,true),{code:'UXP_PORTS_EXHAUSTED'});
 assert.deepEqual(server.attempts,ports.concat(ports));assert.deepEqual(server.eventNames(),[]);
 const retry=socket(6);await bind(retry,true);assert.deepEqual(retry.attempts,ports.concat(56321));
 assert.deepEqual(retry.eventNames(),[]);
});
test('isolated fixture can use 0, permission failures never trigger fallback',async()=>{
 const server=socket(1);await bind(server,false);assert.deepEqual(server.attempts,[0]);
 const denied=socket(2,'EACCES');await assert.rejects(bind(denied,true),{code:'EACCES'});
 assert.deepEqual(denied.attempts,[56321]);
});
