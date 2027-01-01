'use strict';
// Explicit fixture only. Never accepts a project, input clip or output filename.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),assert=require('node:assert/strict');
const {createRequire}=require('node:module'),{execFileSync}=require('node:child_process');
const [flag,root,expectedPid,outRoot]=process.argv.slice(2);
if(!['--run','--self-check'].includes(flag)||!outRoot||!Number.isSafeInteger(+expectedPid)||+expectedPid<1)throw Error('OPT_IN_REQUIRED');
const box=fs.realpathSync.native(root),use=createRequire(path.join(box,'The bridge/shared/cli.cjs'));
const policy=use('./policy.cjs'),{invoke}=use('./bridge-client.cjs'),quiet=use('./quiet-boundary.cjs'),tr=use('./transport.cjs');
const {snapshot}=use('../Pr/src/persistence.cjs'),shafile=file=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const parent=fs.realpathSync.native(outRoot);
assert.ok(!policy.inside(box,parent)&&parent!==path.parse(parent).root);
assert.equal(policy.scratch,fs.realpathSync.native(policy.scratch));
const name='sync-test-'+crypto.randomBytes(9).toString('hex');
let dir=path.join(policy.scratch,name);
const projectPath=path.join(dir,'Sync.prproj');
let sourcePath=path.join(dir,'Six.mp4');
const cfg=JSON.parse(fs.readFileSync(path.join(box,'Tools/tools.json'),'utf8').replace(/^\uFEFF/,''));
const ff=path.resolve(box,cfg.ffmpeg),fp=path.resolve(box,cfg.ffprobe),opts={windowsHide:true,timeout:90000};
const target={projectPath};let session,folder;
const op=label=>name+'-'+label,ticks=n=>String(BigInt(n*1000)*254016000n);
const log=(event,x={})=>{
 const row=JSON.stringify({event,...x,at:new Date().toISOString()});console.log(row);
 if(fs.existsSync(dir))fs.appendFileSync(path.join(dir,'events.ndjson'),row+'\n');
};
function record(r){if(fs.existsSync(dir))fs.appendFileSync(path.join(dir,'receipts.ndjson'),JSON.stringify(r)+'\n');return r}
async function raw(route,p){
 const r=record(await tr.request('pr','/'+route,p,session.id,120000));
 assert.ok(r.status==='success'||r.ok===true,r.code||route);return r;
}
async function bound(task,fn){
 const r=await quiet.guarded('pr',fn,{expected:session.owner});
 log('window',{task,visibleMs:r.window?.visibleMs,minimized:r.window?.minimized,focusFree:r.window?.focusFree,code:r.code});
 assert.ok(r.dispatched!==false&&r.window?.status==='success'&&r.window.hooksReleased&&r.window.minimized&&!r.window.blockingDialog,'CHECK_WINDOW');return r;
}
async function call(action,input,id){
 const plan={action,input,return:'summary',...(id?{operationId:op(id)}:{}),...(action.startsWith('pr.')?{target}:{})};
 let r=record(await invoke('execute',plan));
 for(let k=0;r.status==='pending'&&k<18;k++)r=record(await invoke('operations',{action:'wait',waitMs:9000,id:plan.operationId,projectPath}));
 log('step',{action,id,status:r.status,code:r.code,replayed:r.replayed,changed:r.last?.changed,count:r.last?.keyCount,checkpoint:r.last?.checkpointId,warning:r.last?.warning});
 assert.equal(r.status,'success',r.code||action);return r;
}
async function shut(){
 const v=await raw('project',{action:'status'});
 assert.equal(v.projectPath,projectPath);assert.equal(v.documentId,target.documentId);
 const r=await bound('close',()=>raw('project',{action:'close',projectPath,documentId:target.documentId}));
 assert.ok(r.closed);assert.equal(r.saveEvidence.after.sha256,snapshot(projectPath).sha256);
 const s=await tr.state('pr');assert.ok(s.connected&&s.uxpReady&&!s.projectPath&&s.sessionId===session.id);
 return r.saveEvidence.after.sha256;
}

const frequencies=[240,410,580,750,920,1090];
let wav=path.join(dir,'External.wav'),silent=path.join(dir,'Silent.mp4');
const spec=file=>JSON.parse(execFileSync(fp,['-v','error','-show_streams','-of','json',file],opts));
function fixture(existing=false){
 if(!existing)fs.mkdirSync(dir);
 assert.equal(fs.realpathSync.native(dir),dir);
 const generate=(dst,args)=>execFileSync(ff,['-nostdin','-n','-v','error','-filter_threads','2',...args,'-threads','2',dst],opts);
 const video=['-c:v','libx264','-threads:v','2','-preset','ultrafast','-pix_fmt','yuv420p'];
 generate(sourcePath,['-f','lavfi','-i','testsrc2=size=640x360:rate=60:duration=2',
  ...frequencies.flatMap(f=>['-f','lavfi','-i','sine=f='+f+':r=48000:d=2']),'-map','0:v:0',
  ...frequencies.flatMap((f,i)=>['-map',(i+1)+':a:0']),...video,'-c:a','aac','-ac','2','-b:a','192k']);
 generate(wav,['-f','lavfi','-i','sine=f=1280:r=48000:d=3','-ac','2','-c:a','pcm_s16le']);
 generate(silent,['-f','lavfi','-i','color=c=navy:s=640x360:r=60:d=2',...video]);
 const audio=spec(sourcePath).streams.filter(s=>s.codec_type==='audio');
 assert.equal(audio.length,6);assert.ok(audio.every(s=>s.channels===2&&Number(s.sample_rate)===48000));
 assert.equal(spec(silent).streams.length,1);
}
function levels(file,at,index=0){
 const raw=execFileSync(ff,['-nostdin','-v','error','-xerror','-ss',String(at),'-i',file,'-map','0:a:'+index,
  '-t','0.1','-vn','-ac','1','-ar','48000','-f','f32le','-'],opts);
 assert.equal(raw.length,4800*4);
 return [...frequencies,1280].map(hz=>{
  let a=0,b=0;
  for(let i=0;i<4800;i++){
   const sample=raw.readFloatLE(i*4),phase=2*Math.PI*hz*i/48000;
   a+=sample*Math.sin(phase);b+=sample*Math.cos(phase);
  }
  return 20*Math.log10(Math.max(1e-9,Math.hypot(a,b)/2400));
 });
}
function reference(){
 const base=frequencies.map((f,i)=>levels(sourcePath,.6,i));
 for(const [i,row] of base.entries())assert.ok(row[i]>-35&&row.every((v,j)=>i===j||v<row[i]-35));
 return base.map((row,i)=>row[i]);
}
const files=()=>[sourcePath,silent,wav,path.join(dir,'before.prproj')].map(shafile);
const seq=()=>({projectPath,sequenceId:target.sequenceId});
const timeline=()=>raw('timeline',{target:seq(),limit:80});
const group=nodeId=>raw('timeline-items',{target:seq(),nodeId,action:'resolve-linked-clips'});
const picture=(v,n)=>v.items.find(c=>c.type==='video'&&c.startTicks===ticks(n));
async function inspect(){
 const v=await timeline();assert.equal(v.totalItems,23);
 for(const t of [0,1,2]){
  const lead=picture(v,t);assert.ok(lead);
  const g=(await group(lead.nodeId)).items;assert.equal(g.length,7);
  assert.ok(g.every(c=>c.startTicks===ticks(t)&&c.endTicks===ticks(t+1)));
  assert.deepEqual(g.filter(c=>c.type==='audio').map(c=>c.track).sort(),[0,1,2,3,4,5]);
 }
 const ext=v.items.find(c=>c.sourcePath===wav),video=picture(v,3.25);
 assert.ok(video&&ext);assert.equal(video.sourcePath,silent);
 assert.equal(ext.startTicks,ticks(3));assert.equal(ext.endTicks,ticks(5.5));
 assert.equal(video.endTicks,ticks(5.25));assert.equal(ext.inPointTicks,ticks(.25));
 const stem=v.items.filter(c=>c.startTicks===ticks(2)&&c.type==='audio');
 assert.equal(stem.length,6);
 for(const a of stem){
  assert.equal(a.inPointTicks,ticks(.5));assert.equal(a.outPointTicks,ticks(1.5));
  assert.ok(!a.disabled&&Number.isFinite(a.gain)&&a.gain>0);
  assert.ok(Math.abs(20*Math.log10(a.gain)+15-(a.track===1?-6:0))<.001,'LEVEL_READBACK');
 }
 return v.items.map(({gain,...row})=>row);
}

async function main(){
 if(flag==='--self-check'){
  const temp=fs.mkdtempSync(path.join(parent,'sync-source-'));
  dir=temp;sourcePath=path.join(dir,'Six.mp4');wav=path.join(dir,'External.wav');silent=path.join(dir,'Silent.mp4');
  fixture(true);log('generated',{base:reference(),external:levels(wav,.3).at(-1)});return;
 }
 const s=await tr.state('pr');
 assert.ok(s.connected&&s.uxpReady&&!s.projectPath&&s.dirty!==true&&s.editorPid===+expectedPid,'OPEN_EDITOR_REQUIRED');
 session=tr.session('pr');assert.equal(session.id,s.sessionId);
 assert.ok(!(await raw('project',{action:'status'})).unsavedDocument);
 const presetPath=path.join(path.dirname(session.owner.exePath),'MediaIO/systempresets/4E49434B_48323634/00 - Match Source - High bitrate.epr');
 assert.ok(fs.existsSync(presetPath));
 fixture();log('begin',{build:s.editorBuild,pid:s.editorPid,dir,base:reference()});
 target.sessionId=s.sessionId;
 const created=await bound('new',()=>raw('project',{action:'create',projectPath,testOnly:true}));
 target.documentId=created.documentId;assert.ok(target.documentId);
 const made=await bound('six',()=>raw('tracks-fixture',{projectPath,testOnly:true,sourcePath}));
 target.sequenceId=made.target.sequenceId;
 const tl=await timeline();
 assert.equal(tl.totalItems,7);const v=picture(tl,0);assert.ok(v&&v.endTicks===ticks(2));
 const initial=await group(v.nodeId);assert.equal(initial.items.length,7);
 fs.copyFileSync(projectPath,path.join(dir,'before.prproj'),fs.constants.COPYFILE_EXCL);
 const before=files();assert.equal(before.at(-1),snapshot(projectPath).sha256);
 log('checkpoint',{dir,hashes:before,target:seq(),nodeId:v.nodeId,doc:target.documentId});
 const cut={nodeId:v.nodeId,ticks:ticks(1)};
 const preview=await call('pr.linked.preview',cut);
 assert.ok(preview.last.previewRevision);
 const razor={...cut,previewRevision:preview.last.previewRevision};
 await call('pr.linked.cut',razor,'razor');
 assert.equal((await call('pr.linked.cut',razor,'razor')).replayed,true);
 const rows=await timeline();assert.equal(rows.totalItems,14);
 const append={clips:[{sourcePath,in:.5,out:1.5}],audio:{trackCount:6,tracks:[{index:1,gainDb:-6}]},
  destination:{kind:'append',expectedEnd:2}};
 await call('pr.batch.preflight',append);
 await call('pr.batch.insert',append,'batch');
 assert.equal((await call('pr.batch.insert',append,'batch')).replayed,true);
 const place=(file,start,duration,offset,key)=>call('pr.timeline.place',{kind:'media',sourcePath:file,start,duration,in:offset,videoTrack:0,audioTrack:0},key);
 await place(silent,3.25,2,0,'silent');
 await place(wav,3,2.5,.25,'wav');
 const clips=await inspect(),sha=await shut();
 log('saved',{sha,clips:clips.length,links:3,externalOffsetFrames:15});
 const re=await bound('reopen',()=>raw('project',{action:'open',projectPath}));
 assert.equal(re.documentId,target.documentId);assert.equal(re.activeSequenceId,target.sequenceId);
 assert.deepEqual(await inspect(),clips);
 folder=fs.mkdtempSync(path.join(parent,'six-'));policy.grant(folder,['export']);
 const outputPath=path.join(folder,'Stems.mp4');
 await call('pr.export.start',{presetPath,outputPath,range:{kind:'full'},expect:{width:640,height:360,fps:60,videoStreams:1,audioChannels:2,audioStreams:1}},'export');
 validateDelivery(outputPath);
 assert.deepEqual(files(),before);
 const final=await shut();log('complete',{final,outputPath,sha256:shafile(outputPath),sourceUnchanged:true});
}
function validateDelivery(outputPath){
 const probe=spec(outputPath).streams;
 assert.equal(Number(probe.find(s=>s.codec_type==='video').nb_frames),330);
 const base=levels(outputPath,.6),gain=levels(outputPath,2.3);
 const compare=frequencies.map((f,i)=>Math.round((gain[i]-base[i])*100)/100);
 const extra=[2.8,3.05,4,5.32].map(at=>Math.round(levels(outputPath,at).at(-1)*100)/100);
 log('tone-proof',{outputPath,compare,extra});
 assert.ok(base.slice(0,6).every(x=>x>-45));
 assert.ok(compare.every((v,i)=>Math.abs(v-(i===1?-6:0))<.65),'MIX_LEVEL_MISMATCH');
 assert.ok(extra.slice(1).every(x=>x>-35&&Math.abs(x-extra[2])<.6)&&extra[0]<extra[2]-35,'EXTERNAL_AUDIO_SHIFT');
}
main().catch(e=>{log('failed',{message:e.message.slice(0,400),atLine:e.stack.split('\n').find(v=>v.includes('live-sync'))});process.exitCode=1})
 .finally(()=>{if(folder)policy.grant(folder,[],true);tr.close()});
