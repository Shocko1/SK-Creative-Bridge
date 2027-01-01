'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const gate=require('../src/queue-gate.cjs');
const ae='27.0.1.10',me='27.0.1.6',hostVersion='27.0.1x10';
const record={ae,me,hostVersion,evidence:'c'.repeat(64),cleanExit:true,enqueueOnly:true};
const state={documentInstance:'doc',appVersion:hostVersion,revision:12,dirty:false};
const input={compId:35,startQueue:false};
const getEncoder=()=>({version:me,app:'me',eligible:true,pid:300,processCheck:true});
const readQueue=async version=>({version,sessionId:'test',hash:'2'.repeat(64)});
const mock={pairs:[record],getEncoder,readQueue};
test('a historical build, failed close, encoder mismatch or unsafe queue cannot issue a proof',async()=>{
 const check=ctx=>gate.prove(state,{build:ae},input,{...mock,...ctx});
 for(const change of [{ae:'27.0.1.9'},{hostVersion:'27.0x78'},{evidence:''},{cleanExit:false},{enqueueOnly:false}])
  await assert.rejects(check({pairs:[{...record,...change}]}),/REQUIRES_VERIFIED_BUILD/);
 for(const change of [{version:'27.0.1.7'},{app:'ae'},{pid:0},{eligible:false},{processCheck:false}])
  await assert.rejects(check({getEncoder:()=>({...getEncoder(),...change})}),/REQUIRES_VERIFIED_PAIR/);
 await assert.rejects(check({readQueue:async()=>({})}),/QUEUE_STATE_UNAVAILABLE/);
 await assert.rejects(check({readQueue:async()=>{throw Error('AME_QUEUE_BUSY')}}),/AME_QUEUE_BUSY/);
 await assert.rejects(gate.prove({...state,dirty:true},{build:ae},input,mock),/SAVED_PROJECT/);
 await assert.rejects(gate.prove(state,{build:ae},{...input,startQueue:true},mock),/SHARED_QUEUE_UNSAFE/);
});
test('rechecking the identity of the project, target, build and encoder is mandatory',async()=>{
 const x=await gate.prove(state,{build:ae},input,mock);
 assert.equal(gate.recheck(x,x),x);
 for(const [k,value] of Object.entries({sessionId:'new',encoderPid:42,revision:13,document:'new',compId:12,mode:'send',me:'26.5.4.3'}))
  assert.throws(()=>gate.recheck(x,{...x,[k]:value}),/CONTEXT_CHANGED/);
});
