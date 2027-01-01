'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const vm=require('node:vm');
const {execute}=require('../bridge.cjs');
const {Store}=require('../../Pr/src/store.cjs');

function harness(t,queueReply){
 const parent=fs.mkdtempSync(path.join(os.tmpdir(),'sk-ame-test-'));
 t.after(()=>fs.rmSync(parent,{recursive:true,force:true}));
 const root=path.join(parent,'root');
 fs.mkdirSync(root);
 const store=new Store(root);
 const target={projectPath:path.join(parent,'fixture.prproj'),sequenceId:'one'};
 fs.writeFileSync(target.projectPath,'project');
 const presetPath=path.join(parent,'preset.epr');
 fs.writeFileSync(presetPath,'preset fixture');
 const outputPath=path.join(parent,'export.mp4');
 const plan={action:'enqueue',target,operationId:'export-one',outputPath,presetPath,range:{kind:'full'}};
 const metadata={format:{duration:'2'},streams:[{codec_type:'video',width:1920,height:1080},{codec_type:'audio'}]};
 const probe=async()=>metadata;
 let staged,jobs=0,receipt={ok:true,jobId:'42',phase:'queued',duration:2,fps:25,rangeRestored:true};
 const actions=[];
 const host=async(name,parameters)=>{
  assert.equal(name,'mediaEncoder');
  actions.push(parameters.action);
  if(parameters.action==='target')return {ok:true,dirty:false,sessionId:'session'};
  if(parameters.action==='capabilities')return {ok:true,version:'27.0.0',queueStart:true};
  if(parameters.action==='submit'){
   assert.equal(parameters.target.sequenceId,'one');
   assert.equal(parameters.outputPath.startsWith(path.join(parent,'.sk-ame-')),true);
   assert.equal(parameters.presetPath,presetPath);
   staged=parameters.outputPath;
   receipt={...receipt,monitorId:parameters.monitorId,sessionId:parameters.sessionId,outputPath:staged};
   jobs++;
  }
  if(parameters.action==='start-queue')return {...receipt,queueStartAttempted:true,...queueReply};
  return receipt;
 };
 const invoke=(payload)=>execute(store,host,payload,probe);
 return {
  store,host,probe,plan,invoke,outputPath,actions,submissions:()=>jobs,lock:()=>store.lock(),
  setReceipt:changes=>{receipt={...receipt,...changes};},
  stage:(data='rendered mock')=>{fs.writeFileSync(staged,data);return staged;}
 };
}

test('queue-only releases the Premiere lock, ignores cancel, verifies output, and handles retries',async t=>{
 const fixture=harness(t),{invoke,plan,actions,outputPath}=fixture;
 const submitted=await invoke(plan);
 assert.equal(submitted.status,'pending');
 assert.equal(submitted.jobId,'42');
 fixture.lock()();
 const status={action:'status',target:plan.target,operationId:plan.operationId};
 assert.equal((await invoke(status)).phase,'queued');
 assert.equal((await invoke({...status,action:'cancel'})).code,'AME_PER_JOB_CANCEL_UNAVAILABLE');
 assert.deepEqual(actions,['capabilities','target','submit','status']);
 fixture.setReceipt({phase:'rendering',progress:.6});
 assert.equal((await invoke(status)).hostProgress,.6);
 const resultPath=fixture.stage();
 fixture.setReceipt({phase:'completed',resultPath});
 assert.equal((await invoke(status)).verified,true);
 assert.equal(fs.readFileSync(outputPath,'utf8'),'rendered mock');
 assert.equal((await invoke(plan)).replayed,true);
 assert.equal((await invoke({...plan,startQueue:true})).code,'OPERATION_CONFLICT');
 assert.equal(fixture.submissions(),1);
});

test('capability query distinguishes conditional dedicated mode from shared AME queue controls without opening AME',async()=>{
 const calls=[];
 const get=patch=>execute(null,async(name,p)=>{
  calls.push([name,p.action]);
  return {ok:true,version:'27.0.1',bridgeTalk:true,encoderTarget:null,...patch};
 },{action:'capabilities'});
 const cold=await get({});
 assert.equal(cold.directComposition,true);assert.equal(cold.dedicatedStartSupported,true);
 assert.equal(cold.compositionAction,'me.export.composition');assert.equal(cold.requiresPreflight,true);
 assert.equal(cold.queueStartSupported,false);assert.equal(cold.sharedQueueControls,false);
 assert.equal(cold.dedicatedStart.blockedByRunningEncoder,false);
 assert.equal(cold.dedicatedStart.dedicated,true);assert.equal(cold.dedicatedStart.enqueueOnly,false);
 assert.ok(cold.verifiedPairs.some(p=>p.premiere==='27.0.1.7'&&p.mediaEncoder==='27.0.1.6'&&p.afterEffects==='27.0.1.10'));
 const warm=await get({encoderTarget:'ame-27.0',version:'27.0.1x7'});
 assert.equal(warm.dedicatedStart.blockedByRunningEncoder,true);
 assert.deepEqual(warm.existingSession,{enqueueOnly:true,automaticStart:false});
 assert.equal(warm.cancellable,false);
 const patch=await get({version:'27.0.1.88'});
 assert.equal(patch.directComposition,true);assert.equal(patch.directVerified,false);assert.deepEqual(patch.verifiedPairs,[]);
 for(const p of [{bridgeTalk:false},{version:'26.5'},{version:'27.0.1.88x6'}]){
  const a=await get(p);assert.equal(a.directComposition,false);
  assert.equal(a.dedicatedStartSupported,false);assert.equal(a.dedicatedStart,undefined);
 }
 assert.ok(calls.length===6&&calls.every(([name,cmd])=>name==='mediaEncoder'&&cmd==='capabilities'));
});

test('global queue start is rejected even on explicit request',async t=>{
 const fixture=harness(t);
 const reply=await fixture.invoke({...fixture.plan,startQueue:true});
 assert.equal(reply.code,'AME_SHARED_QUEUE_UNSAFE');
 assert.deepEqual(fixture.actions,[]);
});

test('an unexpected output path or busy destination cannot replace a file',async t=>{
 const fixture=harness(t);
 const {invoke,plan,outputPath}=fixture;
 await invoke(plan);
 fixture.stage();
 fixture.setReceipt({phase:'completed',resultPath:outputPath});
 const payload={action:'status',target:plan.target,operationId:plan.operationId};
 assert.equal((await invoke(payload)).code,'AME_COMPLETION_OUTPUT_MISMATCH');
 assert.equal(fs.existsSync(outputPath),false);

 const competing=harness(t);
 await competing.invoke(competing.plan);
 const resultPath=competing.stage();
 fs.writeFileSync(competing.outputPath,'another job');
 competing.setReceipt({phase:'completed',resultPath});
 const target=competing.plan.target;
 const reply=await competing.invoke({...payload,target});
 assert.equal(reply.code,'EXPORT_OUTPUT_EXISTS');
 assert.equal(fs.readFileSync(competing.outputPath,'utf8'),'another job');
 assert.equal(fs.readFileSync(resultPath,'utf8'),'rendered mock');
});

test('Premiere host matches callbacks by job id and restores in/out before returning',()=>{
 const callbacks={};
 let inPoint=0,outPoint=2,queueStartCount=0;
 const sequence={
  timebase:10160640000,end:'508032000000',zeroPoint:'0',
  getExportFileExtension:()=>'.mp4',getInPointAsTime:()=>({seconds:inPoint}),getOutPointAsTime:()=>({seconds:outPoint}),
  setInPoint:value=>{inPoint=value;},setOutPoint:value=>{outPoint=value;}
 };
 const app={
  version:'27.0.0',
  encoder:{
   bind:(name,callback)=>{callbacks[name]=callback;},
   launchEncoder:()=>{},
   encodeSequence:(actual,output,preset,kind,remove,immediate)=>{
    assert.equal(actual,sequence);
    assert.equal(inPoint,.28);
    assert.equal(outPoint,1.2);
    assert.equal(kind,1);
    assert.equal(immediate,false);
    callbacks.onEncoderJobQueued('45');
    callbacks.onEncoderJobProgress('unrelated',0.52);
    return '45';
   },
   startBatch:()=>{queueStartCount++;return 1;}
  }
 };
 const script=fs.readFileSync(path.resolve(__dirname,'../premiere.jsx'),'utf8');
 const context={app,PrBridgeHost:{target:()=>sequence},File:function(file){this.fsName=file;this.name=path.basename(file);this.exists=file.endsWith('.epr');}};
 vm.runInNewContext(script,context);
 const run=p=>context.MeBridgePremiere.execute(p);
 context.MeBridgePremiere.encoderCall=()=>({ok:true,sessionId:'live',batchStatus:'stopped'});
 const job=run({
  action:'submit',encoderRunning:true,encoderSession:'live',monitorId:'sample-job',target:{},range:{kind:'in-out',start:.29,end:1.21},
  outputPath:'output.mp4',presetPath:'preset.epr'
 });
 assert.equal(job.jobId,'45');
 assert.equal(job.phase,'queued');
 assert.equal(job.rangeRestored,true);
 assert.equal(inPoint,0);
 assert.equal(outPoint,2);
 const identity={monitorId:'sample-job',jobId:'45'};
 callbacks.onEncoderJobComplete('unrelated','unrelated.mp4');
 assert.equal(run({action:'status',...identity}).phase,'queued');
 run({action:'start-queue',...identity});
 run({action:'start-queue',...identity});
 assert.equal(queueStartCount,0);
 vm.runInNewContext(script,context);
 callbacks.onEncoderJobProgress('45',50);
 assert.equal(run({action:'status',...identity}).progress,50);
 callbacks.onEncoderJobComplete('45','output.mp4');
 assert.equal(run({action:'status',...identity}).resultPath,'output.mp4');
 run({action:'forget',...identity});
 assert.equal(run({action:'status',...identity}).code,'AME_JOB_RECEIPT_LOST');
});
