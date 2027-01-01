'use strict';
// Explicit isolated smoke test: only the disposable ae-targets-*/accepted render is accepted.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),cp=require('node:child_process');
const [flag,box,renderRoot,base,year='2026']=process.argv.slice(2);
if(flag!=='--run'||!['2026','2027'].includes(year))throw Error('EXPLICIT_RUN_REQUIRED');
const use=require('node:module').createRequire(path.join(box,'The bridge/shared/bridge-client.cjs'));
const {Store,hash,read}=use('../Pr/src/store.cjs'),pol=use('./policy.cjs'),tr=use('./transport.cjs');
const queue=use('../Me/queue-proof.cjs'),{invoke}=use('./bridge-client.cjs');
const {sha}=use('../Me/delivery.cjs'),{fingerprint}=use('../Me/presets.cjs'),jobs=use('./workspace.cjs');
const name=path.basename(renderRoot),projectPath=path.join(renderRoot,'SK Test.aep'),renderOperationId=name+'-accepted';
assert.ok(jobs.equal(fs.realpathSync.native(box),pol.root)&&jobs.equal(fs.realpathSync.native(renderRoot),renderRoot));
assert.ok(jobs.equal(path.dirname(renderRoot),pol.scratch)&&/^ae-targets-[a-z0-9]+$/i.test(name));
const store=new Store(box,{component:'aftereffects-bridge',useJobPaths:true});
const ref=read(jobs.runtime(renderRoot,'ae','by-id',hash(renderOperationId)+'.json'));
assert.equal(ref.operationId,renderOperationId);assert.ok(jobs.equal(ref.target.projectPath,projectPath));
const r=read(store.journal(ref.target,renderOperationId,false)),s=r.result,compId=s.composition.id;
assert.equal(s.composition.name,'Twin');assert.equal(r.target.sequenceId,'AE-COMP-'+compId);
assert.equal(s.frames,4);assert.equal(s.media.hasAlpha,true);assert.equal(s.media.fps,30);
assert.ok(jobs.equal(r.outputPath,path.join(renderRoot,'accepted')));
const ff=path.resolve(box,read(path.join(box,'Tools/tools.json')).ffmpeg);
const log=(event,data)=>console.log(JSON.stringify({event,at:new Date().toISOString(),...data}));
const major=year.slice(-2),presetPath=path.join(process.env.ProgramFiles,'Adobe','Adobe Premiere Pro '+year,
 'MediaIO/systempresets/4E49434B_48323634/Adobe Stock HD without Audio (20Mbps).epr');
const profile=use('../Me/presets.cjs').metadata({path:presetPath},fs.readFileSync(presetPath));
assert.equal(profile.audioChannels,0);
assert.match(profile.name,/HD without Audio/i);
function blue(file){
 const buf=cp.execFileSync(ff,['-v','error','-nostdin','-xerror','-i',file,'-map','0:v:0','-vf','crop=16:16:20:20,scale=1:1',
  '-fps_mode','passthrough','-f','rawvideo','-pix_fmt','rgb24','-'],{windowsHide:true,timeout:30000});
 assert.equal(buf.length,s.frames*3);
 const samples=[];
 for(let n=0;n<buf.length;n+=3){
  assert.ok(buf[n]<20&&buf[n+1]<20&&buf[n+2]>225,JSON.stringify(Array.from(buf)));
  samples.push(Array.from(buf.subarray(n,n+3)));
 }
 return samples;
}
async function main(){
 const guard=queue.verify(major+'.0'),before=await sha(projectPath);
 const pr=await tr.state('pr'),me=await tr.state('me');
 assert.ok(pr.connected&&pr.uxpReady&&!pr.projectPath&&pr.dirty!==true);
 assert.ok(me.connected&&me.readiness==='stopped'&&me.sessionId===pr.sessionId);
 const build=use('../Me/media.cjs').resolveEncoder(me);assert.equal(build.split('.')[0],major);
 const dir=fs.mkdtempSync(path.join(fs.realpathSync.native(base),'twin-'));
 pol.grant(dir,['export']);
 const outputPath=path.join(dir,'Blue 2.mp4'),mov=path.join(dir,'Blue alpha.mov');
 const plan={operationId:path.basename(dir)+'-deliver',target:{projectPath,sequenceId:ref.target.sequenceId,sessionId:me.sessionId},
  steps:[{id:'pack',action:'local.media.pack-frames',input:{renderOperationId,compId,outputPath:mov,sourceSha256:s.sha256}},
   {id:'encode',action:'me.export.transcode',input:{sourcePath:{fromStep:'pack',field:'outputPath'},
     sourceSha256:{fromStep:'pack',field:'sha256'},outputPath,presetPath,presetSha256:fingerprint({presetPath}),
     expect:{width:1920,height:1080,videoStreams:1,audioStreams:0,videoCodec:'h264',fps:30}}}]};
 fs.writeFileSync(path.join(dir,'submission.json'),JSON.stringify(plan),{flag:'wx'});
 log('input',{dir,compId,build,frames:s.frames,operationId:plan.operationId});
 const preview=await invoke('execute',{...plan,phase:'preview'});log('preview',{status:preview.status,code:preview.code});
 assert.equal(preview.status,'success');assert.ok(!fs.existsSync(mov)&&!fs.existsSync(outputPath));
 const start=Date.now();
 let a=await invoke('execute',plan);
 log('submitted',{stage:a.stage,status:a.status,code:a.code,problem:a.problem});
 while(a.status==='pending'&&Date.now()-start<90000){
  a=await invoke('operations',{action:'wait',id:plan.operationId,projectPath,waitMs:7000});
  log('observation',{stage:a.stage,status:a.status,code:a.code,problem:a.problem});
 }
 assert.equal(a.status,'success');assert.equal(a.count,2);
 const repeated=await invoke('execute',plan);assert.ok(repeated.replayed&&repeated.count===2);
 assert.equal(a.last.sha256,await sha(outputPath));assert.equal(before,await sha(projectPath));
 const intermediate=blue(mov),delivery=blue(outputPath);
 const probe=await use('../Pr/src/media.cjs').probeFile(box,mov);
 assert.match(probe.streams[0].pix_fmt,/^yuva/);
 assert.equal(guard,queue.verify(build));assert.equal((await tr.state('me')).readiness,'stopped');
 const compact=path.join(dir,'Blue stereo.mp4');
 const matchPreset=path.join(path.dirname(presetPath),'00 - Match Source - High bitrate.epr');
 const follow={operationId:path.basename(dir)+'-match',target:plan.target,action:'me.export.transcode',input:{
  sourcePath:mov,sourceSha256:await sha(mov),outputPath:compact,presetPath:matchPreset,presetSha256:fingerprint({presetPath:matchPreset}),
  expect:{width:s.media.width,height:s.media.height,audioStreams:1,audioChannels:2,audioCodec:'aac',videoStreams:1,videoCodec:'h264',fps:s.media.fps}}};
 fs.writeFileSync(path.join(dir,'stereo.json'),JSON.stringify(follow),{flag:'wx'});
 let c=await invoke('execute',follow);
 while(c.status==='pending'&&Date.now()-start<150000)c=await invoke('operations',{action:'wait',id:follow.operationId,projectPath,waitMs:7000});
 log('match',{status:c.status,code:c.code});
 assert.equal(c.status,'success');assert.equal(c.last.sha256,await sha(compact));blue(compact);
 const pcm=cp.execFileSync(ff,['-v','error','-nostdin','-i',compact,'-map','0:a:0','-f','s16le','-'],{windowsHide:true});
 assert.ok(pcm.length>0&&pcm.every(value=>value===0));
 assert.equal(guard,queue.verify(build));assert.equal((await tr.state('me')).readiness,'stopped');
 pol.grant(dir,[],true);
 log('verified',{matchSha256:c.last.sha256,silentBytes:pcm.length,sha256:a.last.sha256,elapsed:Date.now()-start,intermediate,delivery,sourceUnchanged:true,queueUnchanged:true});
}
main().catch(e=>{log('failed',{reason:e.message,trace:e.stack?.split('\n').slice(1,4)});process.exitCode=1}).finally(tr.close);
