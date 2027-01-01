'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),path=require('path'),fs=require('fs'),os=require('os');
const {guard,snapshot}=require('../src/persistence.cjs');
const {geometry,verifyStored,verifyTransition}=require('../src/precision.cjs');
function fixture(t){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'sk-boundary-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const projectPath=path.join(dir,'test.prproj'),documentId='doc';
 const data={items:[],baseline:'[]',documentId,activeSequenceId:'seq',epoch:2,instance:'boot',read:0,dirty:null};
 const project=()=>({projectPath,documentId:data.documentId,activeSequenceId:data.activeSequenceId,dirty:data.dirty});
 const save=()=>fs.writeFileSync(projectPath,'<PremiereData><Body>'+data.epoch+'</Body></PremiereData>');
 save();
 const host=guard(async action=>{
  if(action==='state')return {status:'success',project:{path:projectPath,documentId:data.documentId,dirty:data.dirty},activeSequence:{sequenceID:data.activeSequenceId}};
  if(action==='timeline')return {ok:true,baseline:data.baseline};
  if(action==='projectTree')return {ok:true,project:project(),items:data.items};
  if(action==='projectLifecycle'){save();return {ok:true,saveResult:0,...project()}}
  throw Error('UNKNOWN_COMMAND');
 },{call:async(kind,payload)=>{
  assert.equal(kind,'library');assert.equal(payload.action,'saved-boundary');data.read++;
  return {documentId:data.documentId,sequenceId:data.activeSequenceId,epoch:data.epoch,instance:data.instance};
 }});
 return {data,projectPath,save:captureRevision=>host('projectLifecycle',{action:'save',projectPath,captureRevision}),proof:async()=>(await host('verifiedState')).project};
}
test('a regular save does not start the watcher, a handoff proof needs all independent observations',async t=>{
 const x=fixture(t);assert.equal((await x.save(false)).ok,true);assert.equal(x.data.read,0);
 assert.equal((await x.proof()).savedRevisionVerified,false);
 assert.equal((await x.save(true)).saveEvidence.revisionCaptured,true);
 assert.ok((await x.proof()).savedRevisionVerified);
 for(const pair of [['documentId','unrelated'],['activeSequenceId','other'],['instance','next'],['items',[{id:1}]],['baseline','[1]'],['epoch',3]]){
  const [key,v]=pair,b=x.data[key];x.data[key]=v;
  assert.equal((await x.proof()).savedRevisionVerified,false,key);x.data[key]=b;
 }
 x.data.epoch++;assert.equal((await x.save(false)).saveEvidence.revisionCaptured,true);
 assert.ok((await x.proof()).savedRevisionVerified);
 fs.writeFileSync(x.projectPath,'<PremiereData><Body>different</Body></PremiereData>');
 assert.equal((await x.proof()).savedRevisionVerified,false);
});
test('a missing Premiere UXP transition object can be proven against an independent edge and serialized effect',t=>{
 const {projectPath}=fixture(t);
 const edge={name:'Dissolve',startTicks:'10',endTicks:'20',matchName:null};
 const info={transitionItems:[edge]},items=geometry([null],info);
 assert.deepEqual(items,[edge]);assert.throws(()=>geometry([],info),/INVENTORY/);
 assert.throws(()=>geometry([{startTicks:'11',endTicks:'21'}],info),/INVENTORY/);
 const req={cutTicks:'15',durationTicks:'10',matchName:'fade',action:'add-transition'};
 verifyTransition([],items,req);assert.throws(()=>verifyTransition([],items,{...req,cutTicks:'17'}),/GEOMETRY/);
 fs.writeFileSync(projectPath,'<PremiereData><VideoTransitionTrackItem ObjectID="2"><Start>10</Start><End>20</End><MatchName>fade</MatchName></VideoTransitionTrackItem></PremiereData>');
 const digest=snapshot(projectPath).sha256;verifyStored(projectPath,edge,'fade',digest);
 assert.throws(()=>verifyStored(projectPath,edge,'wrong',digest),/IDENTITY/);
 assert.throws(()=>verifyStored(projectPath,edge,'fade','stale'),/FILE_CHANGED/);
});
