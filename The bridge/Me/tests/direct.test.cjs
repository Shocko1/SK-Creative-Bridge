'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),vm=require('node:vm');
const api=require('../direct.cjs'),media=require('../media.cjs');
const guid='dc6ae102-f2f4-469c-8acc-e80ac3667cb1',sid='7'.repeat(24);
const request={action:'composition',target:{projectPath:path.resolve('test.aep'),sequenceId:'AE-COMP-17'},
 aeSessionId:sid,aeRevision:3,presetPath:path.resolve('test.epr'),presetSha256:'1'.repeat(64),operationId:'direct-test',
 outputPath:path.resolve('test.mp4'),expect:{videoCodec:'h264',width:640,height:360},format:'H.264',enqueueOnly:true};
test('direct delivery rejects a toolbox destination before any encoder contact',async t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'direct-scope-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const p={...request,enqueueOnly:false,dedicated:true,outputPath:path.join(root,'bad.mp4')};
 let calls=0;
 await assert.rejects(media.prepare({root,useJobPaths:true},()=>{calls++},p),/EXPORT_OUTPUT_MUST_BE_OUTSIDE_TOOLBOX/);
 assert.equal(calls,0);
});
test('direct requires explicit enqueue-only, original project, ID, preset and output contract',()=>{
 media.validate(request);
 for(const patch of [{startQueue:true},{enqueueOnly:false},{format:''},{format:'auto'},{aeRevision:0},{aeSessionId:'changed'},
  {sourcePath:path.resolve('other.aep')},{target:{...request.target,sequenceId:'Twin'}},{presetSha256:null},{expect:{}}])
   assert.throws(()=>media.validate({...request,...patch}));
});
test('direct rechecks the exact composition in a clean project on the qualified pair',async t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'sk-dl-test-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const projectPath=path.join(root,'test.aep');fs.writeFileSync(projectPath,'source');
 const p={...request,target:{...request.target,projectPath},presetSha256:'8e146441a78703d87cae8ef02f874fd7e1313a07d51257da6703961dca13893c'};
 const meta={status:'success',projectPath,revision:3,documentInstance:'A',dirty:false,appVersion:'27.0.1x10'};
 const c={id:17,dynamicLinkGUID:guid,duration:4,fps:30};
 const probe=(patch={},state={},version='27.0.1.6')=>{
   let n=0;return api.prove(p,version,{session:app=>({id:sid,pid:process.pid,owner:{build:app==='ae'?'27.0.1.10':'27.0.1.7'}}),request:async(a,r,q)=>{
     if(r==='/state')return n++?{...meta,...state}:meta;
     assert.equal(q.compId,17);return {status:'success',composition:{...c,...patch}};
   }});
 };
 assert.equal((await probe()).guid,guid);
 await assert.rejects(probe({dynamicLinkGUID:'17'}),/GUID/);
 await assert.rejects(probe({id:4}),/GUID/);
 await assert.rejects(probe({},{dirty:true}),/SNAPSHOT/);
 await assert.rejects(probe({},{documentInstance:'B'}),/SNAPSHOT/);
 await assert.rejects(probe({},{} ,'26.5.4.3'),/PAIR/);
});
test('typed native enqueue never touches the global batch and binds its wrapper to the requested GUID across formats',()=>{
 for(const [format,ext] of [['H.264','.mp4'],['HEVC (H.265)','.mp4'],['QuickTime','.mov'],['Waveform Audio','.wav']])for(const missing of [[],['offline.mov']]){
  const events={},added={},sent=[],starts=[];
  function File(){this.exists=true}
  const front={addEventListener(n,fn){added[n]=fn},removeEventListener(n){delete added[n]},
   addDLToBatch(...vals){sent.push(vals);added.onItemAddedToBatch({});
    return {outputFiles:[],getMissingAssets:()=>missing,setWorkArea:()=>true,addEventListener:(n,fn)=>events[n]=fn}}};
  const remote={$:{global:{}},File,Folder:File,app:{version:'27.0.1',getFrontend:()=>front,getExporter:()=>({}),
    getEncoderHost:()=>({getBatchEncoderStatus:()=>'stopped',runBatch:()=>starts.push(true)})}};
  function Talk(){this.send=()=>this.onResult({body:vm.runInNewContext(this.body,remote)})}
  Talk.getSpecifier=()=> 'ame-27.0';Talk.isRunning=()=>true;
  const context={BridgeTalk:Talk};
  vm.runInNewContext(fs.readFileSync(path.resolve(__dirname,'../premiere.jsx'),'utf8'),context);
  const run=p=>context.MeBridgePremiere.execute(p);
  const init=run({action:'encoder-status'});
  const op={action:'composition-submit',guid,format,extension:ext,sourcePath:'nested.aep',presetPath:'p.epr',directory:'stage',monitorId:'d'.repeat(40),encoderSession:init.sessionId};
  const a=run(op);
  assert.equal(a.direct.guid,guid);assert.equal(a.direct.created,1);assert.equal(a.phase,missing.length?'uncertain':'queued');
  assert.deepEqual(sent[0],['nested.aep',format==='HEVC (H.265)'?'':format,'p.epr',guid,'stage\\SK-DL-'+op.monitorId+ext]);
  assert.equal(Object.keys(added).length,0);
  if(!missing.length){
   events.onEncodeProgress({result:46});assert.equal(run({...op,action:'media-status'}).progress,46);
   events.onEncodeFinished({result:'Done!'});assert.equal(run(op).phase,'completed');
  }
  assert.equal(sent.length,1);assert.equal(starts.length,0);
 }
});
