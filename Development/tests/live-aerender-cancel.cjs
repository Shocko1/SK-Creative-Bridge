'use strict';
// Manual Windows qualification. Start only with an already connected, empty AE editor.
// No existing project or user-supplied operation ID can be used as the cancel target.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {setTimeout:delay}=require('node:timers/promises');
const base='../../The bridge/';
const jobs=require(base+'shared/workspace.cjs'),tr=require(base+'shared/transport.cjs');
const supervisor=require(base+'Me/aerender-supervisor.cjs');
const {hash,read}=require(base+'Pr/src/store.cjs');
const {context,plate,opacity}=require(base+'Ae/tests/live-deep.cjs');
const {sha}=require(base+'Me/delivery.cjs');

function inspectFrames(directory){
 const frames=fs.readdirSync(directory,{withFileTypes:true}).filter(x=>x.isFile()&&/^frame_[0-9]{6,}\.(?:tif|png)$/.test(x.name));
 return frames.map(x=>x.name).sort();
}
function isolate(test,request){
 const runtime=jobs.runtime(test.dir,'me','renders',hash(request.operationId));
 const delivery=read(jobs.safe(runtime,'delivery.json'));
 assert.equal(delivery.kind,'aerender');
 assert.equal(delivery.request.operationId,request.operationId);
 assert.ok(jobs.equal(delivery.request.target.projectPath,test.projectPath));
 assert.ok(jobs.equal(delivery.outputPath,request.outputPath));
 const expected=jobs.safe(test.dir,'SK Temporary','Exports');
 const stage=jobs.physical(path.dirname(delivery.renderPath));
 assert.ok(jobs.equal(path.dirname(stage),expected));
 assert.match(path.basename(stage),/^\.sk-render-[A-Za-z0-9]{6}$/);
 assert.match(path.basename(delivery.renderPath),/^frame_\[######\]\.(?:png|tif)$/);
 return stage;
}
function lockFinishedFrame(folder,total){
 const files=inspectFrames(folder);
 if(files.length<3||files.length>=total)return;
 const file=jobs.safe(folder,files[0]);
 let fd;
 try{
  fd=fs.openSync(file,'r');
  if(fs.fstatSync(fd).size>32)return {file,fd,count:files.length};
 }catch(e){
  if(!['EBUSY','EPERM','EACCES','ENOENT'].includes(e.code))throw e;
 }
 if(fd!==undefined)fs.closeSync(fd);
}
async function run(){
 assert.equal(process.platform,'win32');
 const scratch=jobs.physical(path.join(jobs.toolbox,'One time use things'));
 const space=fs.statfsSync(scratch);
 assert.ok(space.bavail*space.bsize>=1024**3,'REQUIRE_1_GIB_SCRATCH');
 const t=context('cancel-live');
 const control=(op,action)=>tr.request('ae','/render-control',{operationId:op,projectPath:t.projectPath,action},t.session,30000);
 const {projectPath,dir,note}=t;
 try{
  await t.begin();
  const duration=12,total=duration*30;
  const compId=await t.comp('SK active cancellation',duration);
  const [layerId]=await t.layers(compId,[plate([.15,.55,.85],duration)]);
  await t.set('property','editKeys',{compId,layerId,path:opacity,mode:'merge',
   keys:[{at:0,value:50},{at:duration-1/30,value:100}],range:[0,duration]});
  const {templates}=await t.set('composition','createRenderTarget',{compId});
  assert.equal(templates.compId,compId);assert.equal(templates.enabled,false);
  const {queueIndex,outputModules,renderTemplates}=templates;
  const outputModule=['TIFF Sequence with Alpha','PNG Sequence'].find(name=>outputModules.includes(name));
  assert.ok(outputModule,'REQUIRE_LOSSLESS_SEQUENCE_TEMPLATE');
  const before=await t.save();
  const initial=await t.state();
  assert.ok(jobs.equal(initial.projectPath,projectPath)&&initial.dirty===false);
  const operationId=t.base+'-cancel-midway',outputPath=jobs.safe(dir,'test-output');
  const input={projectPath,operationId,compId,queueIndex,imageSequence:true,outputModule,
   ...(renderTemplates.includes('Best Settings')?{renderSettings:'Best Settings'}:{}),
   outputPath,startFrame:0,endFrame:total-1,expect:{width:640,height:360}};
  note('submission',{dir,projectPath,operationId,outputPath,outputModule,frames:total});
  const response=await tr.request('ae','/render?wait=false',input,t.session,60000);
  assert.equal(response.status,'accepted');assert.equal(response.operationId,operationId);
  assert.equal(response.snapshotVerified,true);
  const stage=isolate(t,input),key={root:jobs.toolbox,projectPath,operationId};
  const status=()=>{
   const j=supervisor.status(key);assert.equal(j.operationId,operationId);return j;
  };
  let held,blocked,prior;
  const deadline=Date.now()+120000;
  try{
   while(Date.now()<deadline){
    const job=status();
    if(job.phase!==prior){note('worker',{phase:job.phase,active:job.activeProcesses});prior=job.phase;}
    if(job.status!=='pending')break;
    if(job.phase==='rendering'&&job.isolated===true&&job.cancellable&&job.activeProcesses>0){
     held=lockFinishedFrame(stage,total);
     if(held)break;
    }
    await delay(90);
   }
   if(!held)throw Error('NO_LIVE_FRAME_WINDOW_INSPECT_ORIGINAL_ID');
   const live=status();
   assert.ok(live.phase==='rendering'&&live.isolated&&live.cancellable&&live.activeProcesses>0,'CANCEL_WINDOW_CLOSED');
   note('active-write',{operationId,stagedFrames:held.count,reader:path.basename(held.file),active:live.activeProcesses});
   const response=await control(operationId,'cancel');
   assert.equal(response.operationId,operationId);
   note('cancel-request',{phase:response.job?.phase});
   const limit=Date.now()+20000;
   while(Date.now()<limit){
    const job=status();
    if(job.phase==='checkingOutputs'&&job.isolated&&job.activeProcesses===0&&
       job.outputs?.some(x=>jobs.equal(x.path,held.file)&&x.sharing==='busy')){
     assert.equal(job.status,'pending');
     assert.equal(fs.existsSync(outputPath),false);
     blocked=true;note('reader-confirmed',{terminated:job.terminated,active:job.activeProcesses});break;
    }
    if(job.status!=='pending')break;
    await delay(175);
   }
  }finally{
   if(held){fs.closeSync(held.fd);note('reader-released');}
  }
  let result;
  const limit=Date.now()+75000;
  while(Date.now()<limit){
   result=await control(operationId,'status');
   if(['complete','failed','canceled','writerUnverified','publicationUnverified'].includes(result.operation?.stage))break;
   await delay(550);
  }
  const final=status(),end=result?.operation?.stage;
  note('result',{stage:end,code:result?.code,phase:final.phase,active:final.activeProcesses,outputs:final.outputs?.length,blocked:!!blocked});
  if(end==='complete')throw Error('OUTPUT_FINISHED_BEFORE_CANCEL_INSPECT_ORIGINAL');
  assert.equal(end,'canceled');
  assert.equal(result.code,'RENDER_CANCELLED');
  assert.equal(final.isolated,true);assert.equal(final.terminated,true);
  assert.equal(final.activeProcesses,0);
  assert.ok(final.outputs.length>0&&final.outputs.length<total);
  assert.ok(final.outputs.every(x=>jobs.equal(path.dirname(x.path),stage)&&['free','missing'].includes(x.sharing)));
  assert.equal(fs.existsSync(outputPath),false);
  assert.equal(blocked,true,'READER_WAS_NOT_VERIFIED');
  const after=await t.state();
  assert.ok(jobs.equal(after.projectPath,projectPath)&&after.dirty===false&&
   after.revision===initial.revision&&after.documentInstance===initial.documentInstance);
  assert.equal(await sha(projectPath),before);
  const observed=await control(operationId,'status');
  assert.equal(observed.operation?.stage,'canceled');assert.equal(observed.job?.activeProcesses,0);
  await t.close();
  note('complete',{operationId,partialFrames:final.outputs.length,published:false,editorUnchanged:true,readerVerified:true});
 }catch(e){
  note('failed',{message:e.message.slice(0,220)});
  throw e; // Keep evidence and the exact test project. Never resubmit automatically.
 }
}
if(require.main===module){
 if(process.argv.length!==3||process.argv[2]!=='--run'){
  console.log('Manual Windows test only. Connect an empty AE session with scripting enabled. Leave 1 GiB free for the unique fixture. Run node Development/tests/live-aerender-cancel.cjs --run. Inspect the existing operation ID on any failure.');
  if(process.argv[2]!=='--help')process.exitCode=2;
 }else run().catch(e=>{console.error(e.stack?.split('\n').slice(0,6).join('\n'));process.exitCode=1;}).finally(tr.close);
}
module.exports={isolate,lockFinishedFrame};
