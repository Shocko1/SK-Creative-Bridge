'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),path=require('node:path'),vm=require('node:vm'),os=require('node:os'),fs=require('node:fs');
const {Store}=require('../../Pr/src/store.cjs'),media=require('../media.cjs'),{fingerprint}=require('../presets.cjs'),{execute}=require('../bridge.cjs');
const jsx=fs.readFileSync(path.resolve(__dirname,'../premiere.jsx'),'utf8');
test('an isolated typed AME call binds its own output and treats paths as data',()=>{
 let apiCalls=0,foreign=0,src,events={};
 function File(){this.exists=true}
 const remote={$:{global:{}},File,Folder:File,app:{version:'27.0.1',getEncoderHost:()=>({getBatchEncoderStatus:()=>'stopped',runBatch:()=>foreign++}),getFrontend:()=>({addDLToBatch(){}}),
  getExporter:()=>({exportItem:(file,dir,preset)=>{apiCalls++;src=file;return {addEventListener:(name,fn)=>{events[name]=fn},outputFiles:[dir+'/out.mp4']}}})}};
 function Talk(){this.send=()=>this.onResult({body:vm.runInNewContext(this.body,remote)})}
 Talk.getSpecifier=()=> 'ame-27.0';Talk.isRunning=()=>true;
 const c={BridgeTalk:Talk};vm.runInNewContext(jsx,c);
 const run=p=>c.MeBridgePremiere.execute(p);
 const init=run({action:'encoder-status'});assert.ok(init.mediaExport);
 const payload={action:'media-submit',encoderSession:init.sessionId,monitorId:'a'.repeat(40),sourcePath:'مرحبا & 80% " );evil(\\x\\n.mkv',directory:'stage',presetPath:'preset.epr'};
 assert.equal(run({...payload,encoderSession:'restarted'}).code,'AME_SESSION_CHANGED');assert.equal(apiCalls,0);
 const r=run(payload);assert.equal(src,payload.sourcePath);assert.equal(r.sessionId,init.sessionId);
 assert.equal(r.phase,'submitted');events.onEncodeProgress({result:52});
 assert.equal(run({...payload,action:'media-status'}).progress,52);
 events.onEncodeFinished({result:'Done!'});events.onEncodeFinished({result:'Stopped!'});const after=run(payload);
 assert.equal(after.eventResults,'Done!,Stopped!');
 assert.equal(after.phase,'completed');assert.equal(after.outputCount,1);assert.equal(after.resultPath,'stage/out.mp4');
 assert.equal(apiCalls,1);assert.equal(foreign,0);
 assert.ok(run({...payload,action:'media-forget'}).ok);assert.equal(run({...payload,action:'media-status'}).code,'AME_JOB_RECEIPT_LOST');
 Talk.isRunning=()=>false;assert.equal(run({action:'encoder-status'}).code,'AME_NOT_RUNNING');
});
test('a newer installed encoder is never awakened in place of an older running one',()=>{
 let enabled=['ame-26.5'],sends=0;
 function Talk(){this.send=()=>{sends++;assert.equal(this.target,'ame-26.5');this.onResult({body:'SK|worker|stopped|26.5|1|1'})}}
 Talk.getTargets=()=>['ame-26.5','premierepro-26.5','amebeta-28.0','ame-27.0'];
 Talk.getSpecifier=()=> 'ame-27.0';Talk.isRunning=s=>enabled.includes(s);
 const c={BridgeTalk:Talk};vm.runInNewContext(jsx,c);
 const run=()=>c.MeBridgePremiere.execute({action:'encoder-status'});
 assert.equal(run().encoderTarget,'ame-26.5');assert.equal(sends,1);
 enabled.push('ame-27.0');assert.equal(run().code,'AME_MULTIPLE_SESSIONS');
 enabled=[];assert.equal(run().code,'AME_NOT_RUNNING');assert.equal(sends,1);
 enabled=['ame-26.5'];Talk.getTargets=()=>{throw Error('unavailable')};
 assert.equal(run().code,'AME_DISCOVERY_UNVERIFIED');assert.equal(sends,1);
});
test('an undefined AME app.version requires one compatible live executable and matching BridgeTalk address',()=>{
 const chosen={version:'27.0.1.10',pid:132,processCheck:true},d={discover:()=>[],select:()=>chosen};
 const session={appVersion:'undefined',encoderTarget:'ame-27.0'};
 assert.equal(media.resolveEncoder(session,d),chosen.version);
 assert.equal(media.resolveEncoder({encoderTarget:'ame'},d),chosen.version);
 for(const mismatch of [{appVersion:'26.5'},{encoderTarget:'ame-26.5'},{encoderTarget:'unknown'},{appVersion:'27 bad'}]){
  assert.throws(()=>media.resolveEncoder({...session,...mismatch},d),/AME_VERSION_UNVERIFIED/);
 }
 chosen.pid=null;assert.throws(()=>media.resolveEncoder(session,d),/AME_LAUNCH_REQUIRED/);
});
test('contradictory host event and parsed phase cannot be treated as a cancel or publish a file',()=>{
 const j={monitorId:'one',source:{sessionId:'example'}};
 const r={ok:true,sessionId:'example',monitorId:'one',jobId:'one',phase:'canceled',message:'Done!',eventResults:'Done!'};
 assert.throws(()=>media.bind(j,r),/AME_WRAPPER_EVENT_MISMATCH/);
 assert.equal(media.bind(j,{...r,message:'Stopped!',eventResults:'Stopped!'}).phase,'canceled');
});
function fixture(t){
 const home=fs.mkdtempSync(path.join(os.tmpdir(),'sk-exporter-')),root=path.join(home,'toolbox');fs.mkdirSync(root);
 t.after(()=>fs.rmSync(home,{recursive:true,force:true}));
 const store=new Store(root),projectPath=path.join(home,'fixture.prproj'),presetPath=path.join(home,'preset.epr'),sourcePath=path.join(home,'media.mp4'),outputPath=path.join(home,'new.mp4');
 for(const file of [projectPath,presetPath,sourcePath])fs.writeFileSync(file,'content');
 const request={action:'transcode',sourcePath,outputPath,presetPath,presetSha256:fingerprint({presetPath}),operationId:'test',target:{projectPath,sequenceId:'one'}};
 const job={ok:true,sessionId:'abc',phase:'rendering'},state={submits:0,batchStatus:'stopped',mediaExport:true};
 const host=async(_,p)=>{
  if(p.action==='encoder-status')return {...job,...state};
  if(p.action==='media-submit'){
   state.submits++;job.jobId=job.monitorId=p.monitorId;job.resultPath=path.join(p.directory,'media_1.mp4');fs.writeFileSync(job.resultPath,'checked');
  }
  return job;
 };
 const probe=async()=>({format:{duration:'3',format_name:'mov,mp4,m4a,3gp,3g2,mj2',tags:{major_brand:'mp42'}},
  streams:[{codec_type:'video',codec_name:'h264',codec_tag_string:'avc1',width:640,height:360,avg_frame_rate:'30/1'}]});
 return {store,call:p=>execute(store,host,p,probe),request,status:{action:'status',operationId:'test',target:request.target},state,job};
}
test('a completed wrapper can rename one generated filename exclusively within its reserved stage',async t=>{
 const f=fixture(t);assert.equal((await f.call(f.request)).status,'pending');
 Object.assign(f.job,{outputCount:1,phase:'completed'});
 const done=await f.call(f.status);assert.equal(done.verified,true,done.code);
 assert.equal(fs.readFileSync(f.request.outputPath,'utf8'),'checked');
 assert.ok((await f.call(f.request)).replayed);assert.equal(f.state.submits,1);
});
test('reject a project as a media file, changed preset, active queue, unrelated job and escaped output',async t=>{
 const f=fixture(t);
 const msg=async p=>(await f.call({...f.request,...p})).code;
 assert.equal(await msg({sourcePath:f.request.target.projectPath}),'MEDIA_FILE_REQUIRED');
 assert.equal(await msg({presetSha256:'a'.repeat(64)}),'EXPORT_PRESET_CHANGED');
 f.state.batchStatus='running';assert.equal(await msg({}),'AME_QUEUE_BUSY');assert.equal(f.state.submits,0);
 f.state.batchStatus='stopped';await f.call(f.request);
 Object.assign(f.job,{phase:'completed',outputCount:1,resultPath:f.request.sourcePath});
 assert.equal((await f.call(f.status)).code,'AME_COMPLETION_OUTPUT_MISMATCH');
 assert.ok(!fs.existsSync(f.request.outputPath));
 const z=fixture(t);await z.call(z.request);z.job.sessionId='alien';
 assert.equal((await z.call(z.status)).code,'AME_RECEIPT_MISMATCH');
});
test('a direct wrapper rechecks the saved AEP before delivery even without sourcePath',async t=>{
 for(const changed of [false,true]){
  const f=fixture(t);
  assert.equal((await f.call(f.request)).status,'pending');
  const file=f.store.journal(f.request.target,f.request.operationId);
  const row=JSON.parse(fs.readFileSync(file,'utf8'));
  const guid='00000011-0000-0000-0000-000000000000';
  row.request.action='composition';delete row.request.sourcePath;
  row.request.format='H.264';row.request.expect={videoCodec:'h264',width:640,height:360};
  row.source.composition={guid};row.source.type='ae-composition';
  row.source.sha256=row.source.projectSha256;
  fs.writeFileSync(file,JSON.stringify(row));
  if(changed)fs.appendFileSync(f.request.target.projectPath,'changed since submission');
  Object.assign(f.job,{outputCount:1,phase:'completed',direct:{guid}});
  const done=await f.call(f.status);
  if(changed){
   assert.equal(done.code,'MEDIA_SOURCE_CHANGED');
   assert.equal(fs.existsSync(f.request.outputPath),false);
  }else{
   assert.equal(done.verified,true,done.code);
   assert.equal(fs.readFileSync(f.request.outputPath,'utf8'),'checked');
  }
 }
});
