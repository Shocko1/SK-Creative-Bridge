'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),path=require('path'),fs=require('fs'),os=require('os');
const proof=require('../src/render-plan.cjs'),renders=require('../src/render.cjs');
const seq=require('../src/render-sequence.cjs');
const {Store,read,atomic}=require('../../Pr/src/store.cjs'),jobs=require('../../shared/workspace.cjs');
function fixture(t){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'sk-render-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const folder=path.join(root,'One time use things','video 1 & شغل');
 fs.mkdirSync(folder,{recursive:true});
 const store=new Store(root,{component:'aftereffects-bridge',useJobPaths:true,userDirectory:path.join(root,'user')});
 const projectPath=path.join(folder,'Video.aep'),sourcePath=path.join(folder,'source.mov');
 fs.writeFileSync(projectPath,'RIFX1234Egg!abc');fs.writeFileSync(sourcePath,'movie');
 const target={projectPath,sequenceId:'AE-COMP-23'};
 const composition={name:'same',id:23,width:96,height:48,fps:24,duration:2};
 const scene={projectPath,composition,queueIndex:null,media:[sourcePath],displayStartFrame:4,revision:3};
 const input={projectPath,operationId:'test-001',compId:23,outputModule:'Lossless',outputPath:path.join(folder,'test.avi')};
 const server={root,store,verifyProject:()=>{},host:{command:async()=>scene},
   state:async()=>({projectPath,dirty:false,revision:3,documentInstance:'doc'})};
 return {root,folder,projectPath,sourcePath,target,scene,input,server};
}
test('inclusive range and one explicitly verified queue item resolve duplicate nested names',t=>{
 const {scene:s,input:p}=fixture(t);s.ambiguous=true;
 assert.throws(()=>proof.plan(s,p),/AMBIGUOUS/);
 s.queueIndex=3;s.outputModules=['Lossless'];s.renderTemplates=['Best Settings'];
 const a=proof.plan(s,{...p,queueIndex:3,startFrame:5,endFrame:10,renderSettings:'Best Settings'});
 assert.deepEqual(a.args,['-rqindex','3','-s','5','-e','10','-RStemplate','Best Settings','-OMtemplate','Lossless']);
 assert.equal(a.frames,6);assert.equal(a.duration,.25);
 assert.throws(()=>proof.plan(s,{...p,queueIndex:4}),/QUEUE_TARGET/);
 assert.throws(()=>proof.plan(s,{...p,compId:9}),/RENDER_TARGET/);
 s.outputModules.push('Lossless');assert.throws(()=>proof.plan(s,p),/AMBIGUOUS_RENDER_TEMPLATE/);
});
test('no invented ranges, extra render switches or unsafe composition names',t=>{
 const {scene:s,input:p}=fixture(t);
 assert.equal(proof.plan(s,p).frames,48);
 for(const patch of [{startFrame:3},{endFrame:52},{startFrame:12,endFrame:11},{startFrame:9.8},{queueIndex:0},
    {renderSettings:'-reuse'},{outputModule:'a\nb'},{imageSequence:true},{expect:{x:3}}])
     assert.throws(()=>proof.plan(s,{...p,...patch}));
 s.composition.name=' -reuse';assert.throws(()=>proof.plan(s,p),/INVALID_RENDER_ARGUMENT/);
});
test('capture pins a verified project and detects source substitution without touching the edit',async t=>{
 const {input,server,target,projectPath,sourcePath}=fixture(t);
 const copy=await proof.snapshot(server,input,target);
 assert.equal(path.dirname(path.dirname(copy.copy)),path.join(path.dirname(projectPath),'SK Temporary'));
 fs.writeFileSync(projectPath,'Changed separate edit');
 assert.equal(fs.readFileSync(copy.copy,'utf8'),'RIFX1234Egg!abc');
 await proof.unchanged(copy.files);fs.writeFileSync(sourcePath,'different content');
 await assert.rejects(proof.unchanged(copy.files),/RENDER_MEDIA_CHANGED/);
});
test('dirty or switched active project cannot be claimed as a stable snapshot',async t=>{
 const {input,server,target}=fixture(t);
 const s=await server.state();server.state=async()=>({...s,dirty:null});
 await assert.rejects(proof.snapshot(server,input,target),/SAVED_PROJECT/);
 let n=0;server.state=async()=>({...s,revision:3+n++});
 await assert.rejects(proof.snapshot(server,input,target),/RENDER_SOURCE_CHANGED/);
});
test('sequence frame continuity and filename identity are both required',t=>{
 const {folder}=fixture(t),dir=path.join(folder,'frames');fs.mkdirSync(dir);
 for(const n of [4,5])fs.writeFileSync(path.join(dir,'frame_00000'+n+'.png'),'x');
 const range={first:4,frames:2};
 assert.equal(seq.sequence(dir,range).length,2);
 fs.renameSync(path.join(dir,'frame_000005.png'),path.join(dir,'frame_000007.png'));
 assert.throws(()=>seq.sequence(dir,range),/GAP/);
 fs.writeFileSync(path.join(dir,'other.png'),'x');
 assert.throws(()=>seq.sequence(dir,range),/INCOMPLETE/);
});
test('a TIFF sequence uses the same continuous numbering checks and rejects mixed formats',t=>{
 const {folder}=fixture(t),dir=path.join(folder,'alpha');fs.mkdirSync(dir);
 for(const n of [3,4])fs.writeFileSync(path.join(dir,'frame_00000'+n+'.tif'),'x');
 const range={first:3,frames:2,frameExtension:'tif'};
 assert.equal(seq.sequence(dir,range).length,2);
 assert.throws(()=>seq.sequence(dir,{...range,frameExtension:'jpg'}),/TYPE_INVALID/);
 fs.renameSync(path.join(dir,'frame_000004.tif'),path.join(dir,'frame_000004.png'));
 assert.throws(()=>seq.sequence(dir,range),/INCOMPLETE/);
});
test('a cancelled render needs isolation, zero active workers and positively resolved output locks',async t=>{
 const {server,target,folder}=fixture(t);
 const record={operationId:'j',target,stage:'rendering',status:'pending',snapshot:{}};
 const {file}=renders.context(server,record);atomic(file,record);
 for(const change of [{activeProcesses:1},{isolated:false},{outputs:[{sharing:'busy'}]},{outputs:[{sharing:'denied'}]}]){
  const result=await renders.finish(server,record,{status:'error',code:'RENDER_CANCELLED',activeProcesses:0,
   isolated:true,outputs:[{path:path.join(folder,'q'),sharing:'free'}],...change});
  assert.equal(result.stage,'writerUnverified');assert.equal(read(file).status,'uncertain');
 }
});
