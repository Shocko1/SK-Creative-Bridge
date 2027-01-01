'use strict';
// Developer-only. No automatic grants, user projects, queue controls, retries or app exits.
// The prepared external directory and Adobe sessions stay intact for evidence/recovery.
const path=require('node:path'),fs=require('node:fs'),{execFileSync}=require('node:child_process');
const {createRequire}=require('node:module'),root=path.resolve(__dirname,'../..');
const use=createRequire(path.join(root,'The bridge/shared/bridge-client.cjs'));
const tr=use('./transport.cjs'),policy=use('./policy.cjs'),jobs=use('./workspace.cjs'),quiet=use('./quiet-boundary.cjs');
const {hash,read}=use('../Pr/src/store.cjs'),delivery=use('../Me/delivery.cjs'),{probeFile}=use('../Pr/src/media.cjs');
const discovery=use('./adobe-discovery.cjs'),qualification=use('./qualification.cjs');
const {fingerprint}=use('../Me/presets.cjs'),{revision}=use('../Me/direct-format.cjs');
const tools=read(path.join(root,'Tools/tools.json'));
const ffmpeg=path.resolve(root,tools.ffmpeg);
const fail=reason=>{throw Error(reason)};
const check=(ok,reason)=>{if(!ok)fail(reason)};
const visual=(videoCodec,width=1280,height=720)=>({videoCodec,width,height,videoStreams:1,audioStreams:1,fps:25});
const audio=audioCodec=>({audioStreams:1,audioCodec,audioChannels:2,videoStreams:0});
const profiles={
 h264:['H.264','mp4','4E49434B_48323634/00 - Match Source - High bitrate.epr',visual('h264')],
 hevc:['HEVC (H.265)','mp4','4A454646_48455643/01 - Match Source - High Bitrate.epr',visual('hevc')],
 hevc720:['HEVC (H.265)','mp4','4A454646_48455643/HD 720p.epr',visual('hevc')],
 prores:['QuickTime','mov','3F3F3F3F_4D6F6F56/Apple ProRes 422.epr',visual('prores')],
 mxf:['MXF OP1a','mxf','4d584620_444d5846/DNX HQ 720p 25.epr',visual('dnxhd')],
 avi:['AVI','avi','3F3F3F3F_41564956/PAL DV.epr',visual('dvvideo',720,576)],
 gif:['Animated GIF','gif','47494666_47494666/Animated GIF (Match Source).epr',{...visual('gif'),audioStreams:0}],
 wav:['Waveform Audio','wav','3F3F3F3F_57415645/Waveform Audio 48kHz 16-bit.epr',audio('pcm_s16le')],
 mp3:['MP3','mp3','3F3F3F3F_4D503320/MP3 128kbps.epr',audio('mp3')],
 aiff:['AIFF','aif','3F3F3F3F_41494646/AIFF 48kHz.epr',audio('pcm_s16be')]
};
function profile(key,encoder){
 check(Object.hasOwn(profiles,key),'UNKNOWN_DIRECT_FORMAT');
 const [format,ext,name,expect]=profiles[key];
 const dir=path.join(path.dirname(encoder.path),'MediaIO','systempresets');
 const presetPath=fs.realpathSync.native(path.resolve(dir,name));
 check(policy.inside(dir,presetPath),'PRESET_OUTSIDE_ADOBE');
 return {format,ext,presetPath,presetSha256:fingerprint({presetPath}),expect};
}
function checkHidden(sessions){
 const script=[
  'import json,sys','sys.path.insert(0,sys.argv[1])','import quiet_launch as q',
  'views=[q.hidden_desktop_view(int(pid)) for pid in sys.argv[2:]]',
  'print(json.dumps(all(x and x["isolatedDesktop"] == q.HIDDEN_DESKTOP and x["minimized"] and not x["blockingDialog"] for x in views)))'
 ].join('\n');
 const args=['-I','-B','-c',script,path.join(root,'The bridge/shared'),...sessions.map(s=>String(s.owner.pid))];
 const value=execFileSync(path.resolve(root,tools.python),args,{encoding:'utf8',timeout:20000,windowsHide:true});
 check(JSON.parse(value)===true,'HIDDEN_EDITORS_REQUIRED');
}
async function context(dir,encoder,start){
 check(/^sk-direct-[a-f0-9]{12}$/.test(path.basename(dir))&&!policy.inside(root,dir),'EXTERNAL_DISPOSABLE_JOB_REQUIRED');
 const projectPath=jobs.safe(dir,'Qualification.aep'),plate=jobs.safe(dir,'clock.mp4');
 for(const permission of ['read','edit','export'])policy.allowed(dir,permission);
 check(jobs.equal(jobs.job(projectPath,{requireGrant:true}),dir),'GRANT_EXACT_JOB_DIRECTORY');
 const pr=tr.session('pr'),ae=tr.session('ae');
 check(pr.owner&&ae.owner,'ADOBE_PROCESS_IDENTITY_REQUIRED');
 if(start){
  check(encoder.processCheck&&!encoder.pid,'AME_CLOSED_AND_IDENTIFIED_REQUIRED');
  use('../Me/queue-proof.cjs').verify(encoder.version);
  checkHidden([pr,ae]);
  const p=await tr.request('pr','/project',{action:'status'},pr.id,15000);
  check(p.status==='success'&&p.projectCount===0&&!p.projectPath&&p.unsavedDocument===false,'VERIFIED_PREMIERE_HOME_REQUIRED');
 }
 const state=()=>tr.request('ae','/state',undefined,ae.id,15000);
 return {dir,projectPath,plate,ae,pr,state,encoder,prefix:path.basename(dir)};
}
function runFF(args){
 return execFileSync(ffmpeg,['-nostdin','-n','-v','error','-xerror',...args],
  {windowsHide:true,maxBuffer:2000000,timeout:30000});
}
async function guarded(session,app,send){
 checkHidden([session]);
 const r=await quiet.guarded(app,send,{expected:session.owner,requireQuiet:true});
 check(r.window?.status==='success'&&r.window.isolatedDesktop&&r.window.hooksReleased,r.window?.code||'PROJECT_WINDOW_UNVERIFIED');
 return r;
}
function createPlate(plate){
 // Blue then red, plus a continuous 1 kHz reference. Generated locally.
 runFF(['-f','lavfi','-i',"color=blue:s=1280x720:r=25:d=2,drawbox=color=red:t=fill:enable='gte(t,1)'",
   '-f','lavfi','-i','sine=frequency=1000:sample_rate=48000:duration=2','-threads','2','-c:v','libx264',
   '-pix_fmt','yuv420p','-c:a','aac','-ac','2',plate]);
}
async function prepare(c){
 const {dir,plate,ae,projectPath,prefix,state}=c;
 check(!fs.readdirSync(dir).length,'EMPTY_DISPOSABLE_JOB_REQUIRED');
 const blank=await state();
 check(blank.status==='success'&&blank.fileAccess&&blank.readiness==='emptyProject'&&!blank.projectPath&&
   blank.dirty===false&&blank.items===0,'EMPTY_AE_WITH_FILE_ACCESS_REQUIRED');
 createPlate(plate);
 let expectedRevision;
 async function send(route,action,extra={}){
  const request={action,projectPath,operationId:prefix+'-'+action,...extra,...(expectedRevision!=null?{expectedRevision}:{})};
  const r=await guarded(ae,'ae',()=>tr.request('ae','/'+route,request,ae.id,60000));
  check(r.status==='success',r.code||'AE_FIXTURE_WRITE_FAILED');
  const actual=await state();
  check(actual.status==='success'&&actual.projectPath&&jobs.equal(actual.projectPath,projectPath)&&
    actual.revision===(r.afterRevision??r.revision),'AE_FIXTURE_REVISION_CHANGED');
  expectedRevision=actual.revision;
  return r;
 }
 await send('project','create');
 const comp=await send('composition','addComposition',{composition:{name:prefix,width:1280,height:720,fps:25,duration:2}});
 const compId=comp.composition.id;
 await send('layer','addLayers',{compId,layers:[{kind:'footage',name:'Clock',position:[640,360],sourcePath:plate,
   start:0,end:2,audioEnabled:true,videoEnabled:true}]});
 await send('project','save');
 const s=await state();
 check(s.documentInstance&&s.dirty===false&&s.revision===expectedRevision,'SAVED_TEST_PROJECT_REQUIRED');
 const fixture={compId,projectPath,source:await delivery.sha(projectPath),plate:await delivery.sha(plate),
   ae:ae.id,pr:c.pr.id,revision:s.revision,document:s.documentInstance};
 fs.writeFileSync(jobs.safe(dir,'fixture.json'),JSON.stringify(fixture),{flag:'wx'});
 return {status:'prepared',dir,compId};
}
function verifyPattern(file,media){
 const result={};
 if(media.videoStreams){
  const rgb=runFF(['-i',file,'-map','0:V:0','-vf','scale=1:1','-fps_mode','passthrough','-f','rawvideo','-pix_fmt','rgb24','-']);
  result.frames=rgb.length/3;
  check(result.frames===50,'DIRECT_CLOCK_FRAME_COUNT');
  for(let i=0;i<50;i++){
   const [red,green,blue]=rgb.subarray(i*3,i*3+3);
   check(green<65&&(i<25?blue>190&&red<65:red>190&&blue<65),'DIRECT_CLOCK_COLOUR');
  }
 }
 if(media.audioStreams){
  const pcm=runFF(['-i',file,'-map','0:a:0','-ac','1','-ar','48000','-f','s16le','-']);
  result.samples=pcm.length/2;
  check(Math.abs(result.samples-96000)<2600,'DIRECT_CLOCK_AUDIO_DURATION');
  let crossings=0;
  for(let i=24000;i<72000;i++)if(pcm.readInt16LE((i-1)*2)<0&&pcm.readInt16LE(i*2)>=0)crossings++;
  check(Math.abs(crossings-1000)<5,'DIRECT_CLOCK_TONE');
  result.hz=crossings;
 }
 return result;
}
async function fixture(c){
 const f=read(jobs.safe(c.dir,'fixture.json')),s=await c.state();
 check(f&&f.projectPath===c.projectPath&&Number.isSafeInteger(f.compId)&&f.compId>0&&f.pr===c.pr.id&&f.ae===c.ae.id&&
  s.status==='success'&&s.projectPath&&jobs.equal(s.projectPath,c.projectPath)&&s.revision===f.revision&&s.dirty===false&&
  s.documentInstance===f.document&&await delivery.sha(c.projectPath)===f.source&&await delivery.sha(c.plate)===f.plate,
  'FIXTURE_OR_SESSION_CHANGED');
 return f;
}
// A definitive failure should not leave this test awaiting a result forever.
// Never consume uncertain evidence, change a receipt, or grant qualification here.
function finishFailedTrial(p,version,r){
 if(r?.status!=='error'||!['failed','canceled'].includes(r.phase)||r.operationId!==p.operationId)return false;
 const {Store}=use('../Pr/src/store.cjs');
 const store=new Store(root,{useJobPaths:true}).recorder('me');
 const j=read(store.journal(p.target,p.operationId,false));
 check(j?.kind==='media-encoder-export'&&j.status===r.phase&&j.code===r.code&&
   j.source?.version===version&&j.source?.sessionId===r.source?.sessionId&&j.monitorId&&j.monitorId===r.monitorId&&
   j.outputPath===p.outputPath&&j.fingerprint===hash(p)&&hash(j.request)===hash(p),'FAILED_TRIAL_IDENTITY_UNVERIFIED');
 qualification.directTrial(p,version,true).close();
 return true;
}
async function execute(c,key,resume){
 const {dir,projectPath,prefix,encoder,pr,ae}=c;
 const f=await fixture(c);
 const {ext,...preset}=profile(key,encoder);
 const target={projectPath,sequenceId:'AE-COMP-'+f.compId};
 const p={action:'composition',operationId:prefix+'-'+key,target,aeSessionId:ae.id,aeRevision:f.revision,
  ...preset,outputPath:jobs.safe(dir,key+'.'+ext),dedicated:true,enqueueOnly:false};
 const file=jobs.safe(dir,key+'.request.json');
 const binding={request:p,encoder:encoder.version,project:f.source};
 const pending=reason=>({pending:true,operationId:p.operationId,reason});
 const send=data=>tr.request('pr','/media-encoder',data,pr.id,170000);
 async function outcome(r){
  if(r.status==='pending')return pending(r.observationError?.code||r.phase);
  check(r.status==='success'&&r.verified===true&&r.directContract===revision,r.code||'DIRECT_STATUS_UNVERIFIED');
  check(r.operationId===p.operationId&&jobs.equal(r.outputPath,p.outputPath)&&r.presetSha256===p.presetSha256&&
   await delivery.sha(p.outputPath)===r.sha256,'DIRECT_RECEIPT_MISMATCH');
  const media=delivery.checkMedia(await probeFile(root,p.outputPath),{duration:2,fps:25},p.expect,p);
  const clock=verifyPattern(p.outputPath,media);
  await fixture(c);
  return {decoded:true,formatVerified:true,operationId:p.operationId,outputPath:p.outputPath,sha256:r.sha256,clock};
 }
 if(resume){
  check(hash(read(file))===hash(binding),'DIRECT_TRIAL_REQUEST_CHANGED');
  const result=await send({action:'status',operationId:p.operationId,target});
  finishFailedTrial(p,encoder.version,result);
  const proof=await outcome(result);
  if(!proof.pending)qualification.confirmDirect(p,encoder.version,proof);
  return proof;
 }
 check(!fs.existsSync(file)&&!fs.existsSync(p.outputPath),'CHECK_EXISTING_OPERATION_FIRST');
 use('../Me/media.cjs').preflight({root,useJobPaths:true},p);
 return qualification.qualifyDirect(p,encoder.version,async request=>{
  fs.writeFileSync(file,JSON.stringify(binding),{flag:'wx'});
  try{
   const result=await guarded(pr,'pr',()=>send(request));
   return outcome(result);
  }catch(e){
   // Never submit again after a lost reply. Keep the pending marker for status.
   if(['TRANSPORT_LOST_AFTER_SEND','QUIET_HELPER_INCOMPLETE','PROJECT_WINDOW_UNVERIFIED'].includes(e.message))return pending(e.message);
   throw e;
  }
 });
}
async function main([mode,dir,key,...rest]){
 check(['--list','--prepare','--run','--status'].includes(mode)&&!rest.length,'EXPLICIT_MODE_REQUIRED');
 const encoder=discovery.select(discovery.discover(),'me');
 if(mode==='--list'){
  const presets={};
  for(const k of Object.keys(profiles)){
   try{presets[k]=profile(k,encoder)}catch(e){presets[k]={error:e.code||e.message}}
  }
  return {version:encoder.version,known:encoder.processCheck,running:!!encoder.pid,presets};
 }
 check(mode==='--prepare'?!key:Object.hasOwn(profiles,key),'SELECT_EXACT_FORMAT');
 const c=await context(jobs.physical(dir),encoder,mode!=='--status');
 return mode==='--prepare'?prepare(c):execute(c,key,mode==='--status');
}
if(require.main===module)main(process.argv.slice(2)).then(result=>console.log(JSON.stringify(result)))
 .catch(e=>{console.error(JSON.stringify({status:'blocked',code:e.code||e.message,detail:e.details}));process.exitCode=1})
 .finally(()=>tr.close());
module.exports={profiles,profile,verifyPattern,createPlate,finishFailedTrial};
