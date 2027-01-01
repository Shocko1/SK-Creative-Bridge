'use strict';
// Opt-in integration. A completed live-hybrid/single fixture supplies project identity only.
// No UI actions, queue Start/Stop, project changes, overwrites, or use of outside media.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const cp=require('node:child_process'),assert=require('node:assert/strict');
const [flag,install,fixture,configuration,mode='one',year='2027']=process.argv.slice(2);
assert.match(year,/^202[67]$/);const major=year.slice(2);
if(flag!=='--run'||!['one','series','restart'].includes(mode))throw Error('EXPLICIT_RUN_REQUIRED');
const box=fs.realpathSync(install),work=fs.realpathSync(fixture),guardFile=fs.realpathSync(configuration);
const use=require('node:module').createRequire(path.join(box,'The bridge/shared/cli.cjs'));
const tr=use('./transport.cjs'),pol=use('./policy.cjs'),{fingerprint}=use('../Me/presets.cjs');
const read=file=>JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,''));
const digest=file=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const delay=ms=>new Promise(r=>setTimeout(r,ms));
const plan=read(path.join(work,'plan.json')),source=path.join(work,'single.prproj');
assert.match(path.basename(path.dirname(work)),/^hybrid-[A-Za-z0-9]+$/);assert.equal(plan.target.projectPath,source);
const before=digest(source),guard=digest(guardFile);
assert.equal(path.basename(path.dirname(guardFile)),major+'.0');
const guardLive=use('../Me/queue-proof.cjs');assert.equal(guardLive.verify(major+'.0'),guard);
const exe=path.resolve(box,read(path.join(box,'Tools/tools.json')).ffmpeg);
const presetPath=path.join(process.env.ProgramFiles,'Adobe','Adobe Premiere Pro '+year,'MediaIO/systempresets/4E49434B_48323634/00 - Match Source - High bitrate.epr');
const presetSha256=fingerprint({presetPath});
let dir,session,projectPath,target;
const emit=(event,p={})=>{
 const row=JSON.stringify({event,at:new Date().toISOString(),...p});console.log(row);
 if(dir)fs.appendFileSync(path.join(dir,'evidence.ndjson'),row+'\n');
};
function assertQueue(){
 const xml=fs.readFileSync(guardFile,'utf8');
 if(!/^\s*(?:<\?xml[^?]*\?>)?\s*<PremiereData Version="\d+">\s*<BatchVersion>\d+<\/BatchVersion>\s*<\/PremiereData>\s*$/.test(xml)||guard!==digest(guardFile))throw Error('QUEUE_NO_LONGER_PRISTINE');
}
const send=p=>tr.request('me','/media-encoder',p,session,60000);
async function ready(){
 const info=await send({action:'encoder-status'});
 emit('encoder',{batch:info.batchStatus,version:info.appVersion,target:info.encoderTarget,api:info.mediaExport,code:info.code});
 assert.equal(info.status,'success');
 const fileVersion=use('../Me/media.cjs').resolveEncoder(info);
 assert.equal(fileVersion.split('.')[0],major);emit('resolved',{fileVersion,presetSha256});assert.equal(info.mediaExport,true);assert.equal(info.batchStatus,'stopped');
 let last=info;
 for(let tries=0;tries<4;tries++){
  const check=await send({action:'encoder-status'});
  const stable=check.status==='success'&&!!check.sessionId&&check.sessionId===last.sessionId;
  emit('stability',{stable,batch:check.batchStatus,code:check.code,identities:[last.sessionId,check.sessionId]});
  if(stable){assert.ok(check.mediaExport&&check.batchStatus==='stopped');return check}
  if(check.batchStatus&&check.batchStatus!=='stopped')throw Error('NOT_IDLE');
  last=check;await delay(900);
 }
 throw Error('AME_IDENTITY_UNSTABLE');
}
async function refresh(){
 const s=await tr.state('pr');assert.equal(s.sessionId,session);assert.ok(s.connected&&!s.projectPath&&s.readiness!=='busy');
 const value=await tr.request('pr','/project',{action:'status'},session);
 assert.ok(!value.projectPath&&!value.unsavedDocument&&value.status==='success');
 const r=await tr.request('pr','/refresh',{},session);
 assert.equal(r.status,'success');
 for(let i=0;i<40;i++){
  await delay(650);const h=await tr.state('pr');
  if(h.connected&&h.uxpReady&&h.sessionId!==session){session=h.sessionId;emit('observer-restarted');return}
 }
 throw Error('RESTART_NOT_VERIFIED');
}
function media(n,width,height,seconds){
 const file=path.join(dir,'Source '+n+'.mp4');
 cp.execFileSync(exe,['-nostdin','-hide_banner','-loglevel','error','-n','-f','lavfi','-i',
 'testsrc2=size='+width+'x'+height+':rate=30:duration='+seconds,'-f','lavfi','-i',
 'aevalsrc=0.08*sin(2*PI*'+(375+n*18)+'*t)|0.07*sin(2*PI*'+(485+n*7)+'*t):s=48000:d='+seconds,
 '-vf','hue=h='+n*15,'-c:v','libx264','-threads','2','-crf','21','-preset','veryfast','-pix_fmt','yuv420p','-c:a','aac','-shortest',file],
 {windowsHide:true,timeout:90000});
 return file;
}
async function attempt(n,restart=false,fault=false){
 const [width,height]=restart?[1280,720]:[[640,360],[360,640],[512,512],[720,480],[608,448]][n%5];
 const sourcePath=media(n,width,height,restart?22:2),outputPath=path.join(dir,'Delivery '+n+'.mp4');
 const operationId=path.basename(dir)+'-'+n;
 const task={action:'transcode',operationId,sourcePath,sourceSha256:digest(sourcePath),presetPath,presetSha256,outputPath,
  expect:{width:fault?width+32:width,height,videoStreams:1,audioStreams:1,fps:30,videoCodec:'h264',audioChannels:2},target};
 let pre;
 for(let i=0;i<20;i++){
  pre=await send({action:'encoder-status'});if(pre.batchStatus==='stopped')break;
  await delay(700);
 }
 assert.equal(pre.batchStatus,'stopped');assertQueue();
 fs.writeFileSync(path.join(dir,'request-'+n+'.json'),JSON.stringify(task),{flag:'wx'});
 const start=Date.now();let r=await send(task);
 emit('submitted',{n,code:r.code,id:r.jobId,phase:r.phase,status:r.status});
 if(restart&&r.status==='pending')await refresh();
 const query={action:'status',operationId,target};
 let previous='';
 while(r.status==='pending'&&Date.now()-start<180000){
  await delay(1200);r=await send(query);
  const state=r.phase+' '+r.observationError?.code;
  if(state!==previous){emit('observe',{n,phase:r.phase,code:r.code,issue:r.observationError?.code,progress:r.hostProgress});previous=state}
 }
 emit('receipt',{n,code:r.code,phase:r.phase,reason:r.message,elapsedMs:Date.now()-start,hash:r.sha256,width:r.width,height:r.height,details:r.details});
 if(fault){
  assert.equal(r.code,'EXPORT_FRAME_SIZE_MISMATCH');assert.ok(!fs.existsSync(outputPath));return;
 }
 assert.equal(r.status,'success');assert.equal(r.verified,true);assert.equal(r.sha256,digest(outputPath));assert.equal(r.width,width);assert.equal(r.height,height);
 assert.equal(task.sourceSha256,digest(sourcePath));
 const again=await send(task);
 assert.ok(again.replayed&&again.verified&&again.sha256===r.sha256&&again.jobId===r.jobId);
 assert.equal((await send({...task,expect:{width:12}})).code,'OPERATION_CONFLICT');
 assertQueue();
 return r.sha256;
}
async function main(){
 assertQueue();
 const a=await tr.state('pr');assert.ok(a.connected&&a.readiness!=='busy'&&!a.projectPath);
 session=a.sessionId;
 await ready();
 dir=fs.mkdtempSync(path.join(path.dirname(path.dirname(work)),'media-'));
 projectPath=path.join(dir,'Transcode.prproj');
 fs.copyFileSync(source,projectPath,fs.constants.COPYFILE_EXCL);
 target={projectPath,sequenceId:plan.target.sequenceId};pol.grant(dir,['export']);
 emit('begin',{dir,mode,presetSha256});
 const hashes=new Set(),count=mode==='series'?20:1;
 for(let i=0;i<count;i++){
  if(mode==='series'&&i===6)await attempt(25,false,true);
  hashes.add(await attempt(i,mode==='restart'||mode==='series'&&i===9));
 }
 assert.equal(hashes.size,count);assert.equal(digest(projectPath),before);assert.equal(digest(source),before);
 assertQueue();assert.equal(guardLive.verify(major+'.0'),guard);pol.grant(dir,[],true);emit('verified',{count,distinct:hashes.size,queueUnchanged:true});
}
main().catch(e=>{emit('failed',{message:e.message,where:e.stack?.split('\n').slice(1,3)});process.exitCode=1}).finally(tr.close);
