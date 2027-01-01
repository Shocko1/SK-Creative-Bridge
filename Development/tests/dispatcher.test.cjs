'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {dispatcher}=require('../../The bridge/Pr/src/dispatch.cjs');
const stuck=()=>new Promise(()=>{});
test('a lost close acknowledgement is resolved only by proof of an empty Home screen',async()=>{
 const calls=[];
 const d=dispatcher(async action=>{calls.push(action);return action==='projectStatus'?{ok:true,projectPath:null,unsavedDocument:false}:stuck()},{probeAfter:2,readTimeout:50});
 const v=await d.run('projectCloseSaved',{projectPath:'D:/fixture.prproj'});
 assert.equal(v.closed,true);assert.equal(v.confirmedByReadback,true);
 assert.deepEqual(calls,['projectCloseSaved','projectStatus']);
});
test('a lost open reply needs the exact requested project; no second open',async()=>{
 const calls=[],projectPath='D:/SK/test.prproj';
 const d=dispatcher(async action=>{calls.push(action);return action==='projectStatus'?{ok:true,projectPath}:stuck()},{probeAfter:1,readTimeout:60});
 const v=await d.run('projectLifecycle',{action:'open',projectPath});
 assert.equal(v.confirmedByReadback,true);assert.equal(v.projectPath,projectPath);
 assert.deepEqual(calls,['projectLifecycle','projectStatus']);
});
test('a slow, read-only timeline cannot create an uncertain mutation or a stuck write fence',async()=>{
 const d=dispatcher(async action=>action==='timeline'?stuck():{ok:true},{hostTimeout:10});
 await assert.rejects(d.run('timeline',{}),{code:'TIMELINE_READ_TIMEOUT'});
 assert.equal(d.health().fault,null);
 assert.equal((await d.run('projectStatus',{})).ok,true);
});
test('an uncertain write fences further writes while allowing a health read',async()=>{
 let writes=0;
 const d=dispatcher(async action=>{if(action==='state')return {ok:true};writes++;return stuck()},{hostTimeout:10,readTimeout:30});
 await assert.rejects(d.run('editApply',{}),/UNCERTAIN/);
 await assert.rejects(d.run('editApply',{}),/REVIEW/);
 assert.equal(writes,1);assert.equal((await d.run('state',{})).ok,true);assert.equal(d.health().fault.action,'editApply');
});
