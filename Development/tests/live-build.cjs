'use strict';
// Explicit opt-in disposable Premiere qualification. No real project is an input.
// The client can be a restored release. The editor and scratch share the live install.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const {execFileSync}=require('node:child_process'),{createRequire}=require('node:module');
const [mode,install,build,outputParent,clientRoot=install,priorName]=process.argv.slice(2);
const finishing=mode==='--finish-export';
if(!outputParent||(!finishing&&mode!=='--run')||finishing&&!/^build-check-[a-f0-9]{24}$/.test(priorName)||!/^\d+\.\d+\.\d+\.\d+$/.test(build))throw Error('REQUIRES_RUN_INSTALL_BUILD');
const box=fs.realpathSync(install),client=fs.realpathSync(clientRoot);
const use=createRequire(path.join(box,'The bridge/shared/cli.cjs')),fresh=createRequire(path.join(client,'The bridge/shared/cli.cjs'));
const tr=use('./transport.cjs'),bound=use('./quiet-boundary.cjs'),{snapshot}=use('../Pr/src/persistence.cjs');
const policy=use('./policy.cjs'),{invoke}=fresh('./bridge-client.cjs');
const scratch=fs.realpathSync(path.join(box,'One time use things')),read=f=>JSON.parse(fs.readFileSync(f,'utf8').replace(/^\uFEFF/,''));
const conf=read(path.join(box,'Tools/tools.json')),ffmpeg=path.resolve(box,conf.ffmpeg),probe=path.resolve(box,conf.ffprobe);
const name=finishing?priorName:'build-check-'+crypto.randomBytes(12).toString('hex'),dir=path.join(scratch,name),projectPath=path.join(dir,'Qualification.prproj');
const target={projectPath},op=s=>name+'-'+s,windows=[],sleep=ms=>new Promise(r=>setTimeout(r,ms));
const file=path.join(dir,'events.ndjson'),flags={windowsHide:true,encoding:'utf8',timeout:65000};
let session,editor,stamp,ticket,outputDir,clientGranted=false;
const digest=f=>crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
function releaseGrant(p){if(p)policy.grant(p,[],true)}
function log(event,data={}){
 const row=JSON.stringify({at:new Date().toISOString(),event,...data});
 console.log(row);if(fs.existsSync(dir))fs.appendFileSync(file,row+'\n');
}
function generate(suffix,params){
 const dest=path.join(dir,suffix);
 execFileSync(ffmpeg,['-nostdin','-n','-loglevel','error','-filter_threads','2',...params,'-threads','3',dest],flags);
 return dest;
}
function fixture(){
 const sourcePath=generate('Stems.mp4',['-f','lavfi','-i','testsrc2=size=1080x1920:rate=60:duration=3',
  ...[440,660,880].flatMap(n=>['-f','lavfi','-i','sine=f='+n+':r=48000:d=3']),'-map','0:v:0','-map','1:a','-map','2:a','-map','3:a',
  '-c:v','libx264','-preset','ultrafast','-crf','27','-pix_fmt','yuv420p','-c:a','aac','-ac','2']);
 const mono=generate('mono.wav',['-f','lavfi','-i','sine=f=880:r=48000:d=4','-c:a','pcm_s16le','-ac','1']);
 const stereo=generate('stereo.wav',['-f','lavfi','-i','anullsrc=r=48000:cl=stereo','-t','4','-c:a','pcm_s16le']);
 const silent=generate('silent.mp4',['-f','lavfi','-i','color=c=navy:s=320x180:r=30:d=3','-c:v','libx264','-pix_fmt','yuv420p']);
 const still=generate('still.png',['-f','lavfi','-i','color=c=gold:s=256x144:r=1:d=1','-frames:v','1']);
 const captionPath=path.join(dir,'Test.srt');
 fs.writeFileSync(captionPath,'\uFEFF1\n00:00:00,200 --> 00:00:00,800\nSK A 123\n\n2\n00:00:01,600 --> 00:00:02,800\nSK B 456\n',{flag:'wx'});
 return {sourcePath,captionPath,sources:[mono,stereo,silent,still]};
}
async function raw(route,p,allowError=false){
 const r=await tr.request('pr','/'+route,p,session.id,150000);
 if(fs.existsSync(dir))fs.appendFileSync(path.join(dir,'receipts.ndjson'),JSON.stringify({route,action:p.action,r})+'\n');
 if(!allowError&&(r.status==='error'||r.ok===false||!r.status&&!r.ok))throw Error(r.code||'INVALID_RESULT_'+route);
 return r;
}
async function isolated(label,fn){
 const t=Date.now();
 let r;
 if(label==='decode'||label==='export'){
  // Record the shared client's actual guard once. A second monitor could issue
  // a second minimize and would give a misleading timing for real clients.
  const observed=fresh('./quiet-boundary.cjs'),original=observed.guarded,views=[];
  try{
   observed.guarded=async(...args)=>{const value=await original(...args);views.push(value.window);return value};
   r=await fn();
  }finally{observed.guarded=original}
  assert.equal(views.length,1,'EXPECTED_ONE_GUARD');
  r={...r,window:views[0]};
 }else r=await bound.guarded('pr',fn,{expected:session.owner,
   insideProject:['tracks+captions','neighbor','effect','cut'].includes(label)});
 if(!r.window||r.dispatched===false)throw Error(r.code||'WINDOW_NOT_GUARDED');
 const view={label,...r.window,ms:Date.now()-t};
 windows.push(view);log('window',view);
 assert.ok(view.pid===editor.pid&&view.status==='success'&&view.minimized&&view.hooksReleased&&!view.blockingDialog,'QUIET_WINDOW_NOT_RESTORED');
 return r;
}
async function empty(){
 const s=await raw('project',{action:'status'});
 assert.ok(!s.projectPath&&!s.unsavedDocument);
}
const nativeTarget=()=>({projectPath,sequenceId:target.sequenceId});
const timeline=()=>raw('timeline',{target:nativeTarget(),limit:100});
const group=nodeId=>raw('timeline-items',{action:'resolve-linked-clips',target:nativeTarget(),nodeId});
const captions=()=>raw('precision',{action:'captions',target:nativeTarget()});
async function shutdown(label){
 const s=await raw('project',{action:'status'});
 assert.equal(s.projectPath,projectPath);
 assert.equal(s.documentId,target.documentId);
 const r=await isolated(label,()=>raw('project',{action:'close',projectPath,documentId:s.documentId}));
 assert.ok(r.closed);assert.equal(r.saveEvidence.after.sha256,snapshot(projectPath).sha256);
 log('closed-receipt',{source:r.saveEvidence.closeAdapter,projectCount:r.saveEvidence.projectsBeforeClose,sha:r.saveEvidence.after.sha256});
 await sleep(540);await empty();return r.saveEvidence.after.sha256;
}
function checkFile(file){
 const info=JSON.parse(execFileSync(probe,['-v','error','-show_streams','-show_format','-of','json',file],{windowsHide:true,encoding:'utf8',timeout:30000}));
 const video=info.streams.find(t=>t.codec_type==='video'),audio=info.streams.find(t=>t.codec_type==='audio');
 assert.equal(video.width,1080);assert.equal(video.height,1920);assert.equal(video.codec_name,'h264');assert.equal(audio.channels,2);
 assert.ok(Math.abs(Number(video.duration)-4)<=1/60);
 execFileSync(ffmpeg,['-v','error','-nostdin','-xerror','-threads','2','-i',file,'-f','null','-'],{windowsHide:true,timeout:60000});
 return {width:video.width,height:video.height,fps:video.avg_frame_rate,frames:video.nb_frames,channels:audio.channels,decoded:true};
}
const picture=rows=>rows.items.find(i=>i.type==='video'&&i.track===0&&i.startTicks==='0');
const selector=rows=>({type:'video',track:0,index:0,expected:picture(rows)});
const ticks=t=>String(t*254016000000);
async function checkCuts(neighbors){
 const rows=await timeline();
 assert.equal(rows.totalItems,12);
 for(const item of neighbors)assert.deepEqual(rows.items.find(i=>i.nodeId===item.nodeId),item);
 for(const [a,b] of [[0,1],[1,3]]){
  const piece=rows.items.find(i=>i.startTicks===ticks(a)&&i.type==='video');
  const linked=await group(piece.nodeId);assert.equal(linked.items.length,4);
  assert.deepEqual(linked.items.filter(i=>i.type==='audio').map(i=>i.track).sort(),[0,1,2]);
  assert.ok(linked.items.every(i=>i.startTicks===ticks(a)&&i.endTicks===ticks(b)&&i.inTicks===ticks(a)&&i.outTicks===ticks(b)));
 }
 return rows;
}
async function qualify(){
 const discovery=use('./adobe-discovery.cjs');
 editor=discovery.select(discovery.discover(),'pr');
 assert.ok(editor.processCheck&&editor.eligible&&editor.pid&&editor.version===build);
 const s=await tr.state('pr');assert.ok(s.connected&&s.uxpReady&&(finishing?s.projectPath===projectPath:!s.projectPath)&&s.editorPid===editor.pid&&s.editorBuild===build,'CHECK_EDITOR');
 session=tr.session('pr');assert.equal(s.sessionId,session.id);
 const h=await tr.request('pr','/health',undefined,session.id);
 assert.equal(h.uxpTransport,'websocket-v3');assert.ok(h.uxpVersion&&!h.uxpBusy);
 if(!finishing)await empty();
 const parent=fs.realpathSync(outputParent);
 assert.ok(!policy.inside(box,parent)&&!policy.inside(client,parent)&&parent!==path.parse(parent).root,'EXTERNAL_TEST_OUTPUT_REQUIRED');
 const presetPath=path.join(path.dirname(session.owner.exePath),'MediaIO/systempresets/4E49434B_48323634/00 - Match Source - High bitrate.epr');
 assert.ok(fs.existsSync(presetPath),'MATCH_SOURCE_PRESET_REQUIRED');
 assert.equal(policy.scratch,scratch);assert.equal(fs.realpathSync(scratch),scratch);
 if(finishing){
  assert.equal(fs.realpathSync(dir),dir);assert.equal(fs.realpathSync(projectPath),projectPath);
  const events=fs.readFileSync(file,'utf8').trim().split('\n').map(JSON.parse);
  const start=events[0];assert.ok(start.event==='begin'&&start.dir===dir&&start.build===build&&start.pid===editor.pid);
  assert.ok(events.at(-1)?.message==='EXPORT_OUTPUT_MUST_BE_OUTSIDE_TOOLBOX'&&!events.some(r=>r.event==='complete'));
  const rows=fs.readFileSync(path.join(dir,'receipts.ndjson'),'utf8').trim().split('\n').map(JSON.parse);
  const opened=rows.filter(r=>r.action==='open').at(-1).r;
  const sha=events.find(r=>r.event==='reopened').sha;assert.equal(snapshot(projectPath).sha256,sha);
  assert.ok(opened.projectPath===projectPath&&opened.documentId===s.documentId&&s.sequenceId===opened.activeSequenceId);
  Object.assign(target,{sessionId:session.id,documentId:s.documentId,sequenceId:s.sequenceId});
  const inspected=await timeline();
  const verified=await checkCuts(inspected.items.filter(i=>i.startTicks===ticks(3)));
  assert.equal((await captions()).count,6);
  assert.ok((await raw('effects',{action:'inspect',target:nativeTarget(),clip:selector(verified)})).components.some(i=>/Lumetri/i.test(i.matchName)));
  windows.push(...events.filter(e=>e.event==='window'));
  const checkpoint=snapshot(path.join(dir,'empty-checkpoint.prproj')).sha256;
  return finish(parent,presetPath,h,sha,checkpoint,events.find(r=>r.event==='new-project').result,events.find(r=>r.event==='preview').adapter);
 }
 fs.mkdirSync(dir);
 log('begin',{dir,build,adapter:h.uxpVersion,pid:editor.pid,restoredClient:client!==box});
 const assets=fixture();
 if(client!==box){fresh('./policy.cjs').grant(dir,['edit','export']);clientGranted=true}
 ticket=path.join(tr.user,'Pr','qualify-'+name+'.json');
 stamp=JSON.stringify({session:session.id,pid:editor.pid,build,project:projectPath,adapter:session.pid,issued:Date.now()});
 fs.writeFileSync(ticket,stamp,{flag:'wx'});
 await empty();
 const opened=await isolated('create',()=>raw('project',{action:'create',projectPath,testOnly:true}));
 assert.equal(opened.sequenceCount,0);
 target.documentId=opened.documentId;target.sessionId=session.id;
 assert.ok(target.documentId);
 log('new-project',{result:opened.saveEvidence?.hostReturn,bytes:fs.statSync(projectPath).size});
 const tree=()=>raw('project',{action:'tree',projectPath,documentId:target.documentId});
 const initial=await tree();
 const rollback=path.join(dir,'empty-checkpoint.prproj');
 fs.copyFileSync(projectPath,rollback,fs.constants.COPYFILE_EXCL);
 const checkpoint=snapshot(rollback).sha256;
 assert.equal(checkpoint,snapshot(projectPath).sha256);
 const bin=await raw('project',{action:'create-bin',projectPath,operationId:op('bin'),name:'SK imports',expectedRevision:initial.revision});
 const payload={action:'import-media',projectPath,operationId:op('import'),sources:assets.sources,binId:bin.item.id,expectedRevision:(await tree()).revision};
 const imported=await isolated('import',()=>raw('project',payload));
 assert.equal(imported.items.length,4);assert.ok(!imported.partial);
 assert.equal((await raw('project',payload)).replayed,true);
 if(process.env.SK_TEST_EMPTY_REOPEN==='1'){
  const prior=await tree();
  assert.equal(prior.project.sequenceCount,0);
  const sha=await shutdown('close-without-sequence');
  const saved=await isolated('open-without-sequence',()=>raw('project',{action:'open',projectPath}));
  assert.equal(saved.sequenceCount,0);
  assert.equal(saved.documentId,target.documentId);
  const replay=await raw('project',payload);
  assert.equal(replay.replayed,true);
  const next=await tree();assert.deepEqual(next.items,prior.items);
  assert.equal(next.items.filter(x=>x.parentId===bin.item.id).length,4);
  log('zero-sequence-reopened',{sha,items:next.totalItems,replayed:replay.replayed});
 }
 const made=await isolated('tracks+captions',()=>raw('tracks-fixture',{projectPath,testOnly:true,sourcePath:assets.sourcePath,captionPath:assets.captionPath}));
 target.sequenceId=made.target.sequenceId;
 const sample=await timeline();
 assert.equal(sample.totalItems,4);
 const cues=await captions();assert.equal(cues.count,6);assert.equal(made.captionTracksCreated,3);
 const add=await isolated('neighbor',()=>raw('place',{target:nativeTarget(),operationId:op('neighbor'),kind:'media',sourcePath:assets.sourcePath,start:3,duration:1,in:1,videoTrack:0,audioTrack:0}));
 assert.equal(add.items.length,4);
 const before=await timeline(),v=picture(before),neighbors=before.items.filter(i=>i.startTicks===ticks(3));
 assert.equal(neighbors.length,4);
 assert.equal((await group(v.nodeId)).items.length,4);
 const clipArgs={target:nativeTarget(),nodeId:v.nodeId,ticks:ticks(1)};
 const preview=await raw('timeline-items',{action:'preview-linked-razor',...clipArgs});
 assert.equal(preview.items.length,4);log('preview',{adapter:preview.adapter,trackItems:preview.items.length});
 const cmd={action:'linked-razor',...clipArgs,previewRevision:preview.previewRevision,operationId:op('cut')};
 const done=await isolated('cut',()=>raw('timeline-items',cmd));
 assert.ok(done.saved&&done.verified);assert.equal(done.left.length,4);assert.equal(done.right.length,4);
 assert.equal((await raw('timeline-items',cmd)).replayed,true);
 const after=await checkCuts(neighbors);
 const list=await raw('effects',{action:'catalog',mediaType:'video',query:'Lumetri'});
 const matchName=list.items.find(n=>/Lumetri/i.test(n));assert.ok(matchName);
 const effect=await isolated('effect',()=>raw('effects',{action:'add',target:nativeTarget(),clip:selector(after),matchName,operationId:op('effect')}));
 assert.equal(effect.added.matchName,matchName);
 const refused=await raw('timeline-items',{action:'preview-linked-razor',target:nativeTarget(),nodeId:picture(await timeline()).nodeId,ticks:ticks(0.5)},true);
 if(preview.adapter==='qe-relink')assert.equal(refused.code,'RAZOR_QE_EFFECT_UNSUPPORTED');
 log('linked-cut',{verified:true,replayed:true,effect:matchName,refusal:refused.code,untouched:neighbors.length});
 const sha=await shutdown('return-home');
 const again=await isolated('reopen',()=>raw('project',{action:'open',projectPath}));
 assert.equal(again.activeSequenceId,target.sequenceId);target.documentId=again.documentId;
 const persisted=await checkCuts(neighbors);assert.deepEqual((await captions()).items,cues.items);
 const inspection=await raw('effects',{action:'inspect',target:nativeTarget(),clip:selector(persisted)});
 assert.ok(inspection.components.some(t=>t.matchName===matchName));
 log('reopened',{sha,tracks:persisted.totalItems,cues:cues.count,groups:2,effect:true});
 return finish(parent,presetPath,h,sha,checkpoint,opened.saveEvidence?.hostReturn,preview.adapter);
}
async function finish(parent,presetPath,h,sha,checkpoint,saveResult,razor){
 const rollback=path.join(dir,'empty-checkpoint.prproj');
 const output=fs.mkdtempSync(path.join(parent,'build-output-'));
 policy.grant(output,['export']);outputDir=output;
 const outputPath=path.join(outputDir,'Verified.mp4');
 const exe=async (label,action,input)=>{
  const id=op(label),plan={target,action,input,operationId:id,return:'summary',...(label==='frame'&&process.env.SK_TEST_ATTACHED_PREVIEW==='1'?{attachedOnly:true}:{})};
  let result=await invoke('execute',plan);
  for(let n=0;result.status==='pending'&&n<30;n++)result=await invoke('operations',{action:'wait',waitMs:12000,id,projectPath});
  if(result.status!=='success'){log('operation-error',{action,code:result.code,problem:result.problem});throw Error(result.code||'VERIFY_DELIVERY')}
  return result;
 };
 // A restored client treats the installed host's scratch as an external project.
 // Pin its preview to the same fresh, external output grant as the delivery.
 if(!finishing){const frame=await isolated('decode',()=>exe('frame','pr.frames.preview',{timeTicks:ticks(.5),width:180,height:320,...(client!==box?{outputRoot:outputDir,outputPath:path.join(outputDir,'Timeline.png')}:{})}));
 assert.equal(frame.last.decoded,1);log('frame-preview',{attachedOnly:process.env.SK_TEST_ATTACHED_PREVIEW==='1',minimized:frame.window.minimized,visibleMs:frame.window.visibleMs,focusFree:frame.window.focusFree,frames:frame.last.decoded})}
 await isolated('export',()=>exe(finishing?'external-export':'export','pr.export.start',{range:{kind:'full'},presetPath,outputPath,expect:{width:1080,height:1920,fps:60,audioChannels:2,videoStreams:1,audioStreams:1}}));
 const delivery=checkFile(outputPath);
 assert.equal(Number(delivery.frames),240);
 const last=await shutdown('final-close');
 assert.equal(snapshot(rollback).sha256,checkpoint);
 const result=await tr.state('pr');
 assert.ok(result.connected&&result.uxpReady&&!result.projectPath&&result.sessionId===session.id);
 const proof={build,adapter:h.uxpVersion,result:saveResult,razor,checkpoint,sha,last,output:delivery,windows,deliveryHash:digest(outputPath),
              coldLaunchTested:false,focusFree:windows.every(w=>w.focusFree)};
 fs.writeFileSync(path.join(dir,'result.json'),JSON.stringify(proof,null,2)+'\n',{flag:'wx'});
 if(razor==='qe-relink')use('./qualification.cjs').recordRazor({projectPath,sessionId:session.id,build,proof,outputPath});
 log('complete',{output:delivery,outputPath,focusFree:proof.focusFree,interrupted:windows.filter(w=>!w.focusFree).map(w=>w.label),sha:digest(path.join(dir,'result.json'))});
}
qualify().catch(e=>{log('failed',{message:e.message,stack:e.stack?.split('\n').slice(1,3)});process.exitCode=1})
 .finally(()=>{
  if(ticket&&fs.existsSync(ticket)&&fs.readFileSync(ticket,'utf8')===stamp)fs.unlinkSync(ticket);
  releaseGrant(outputDir);
  if(clientGranted)fresh('./policy.cjs').grant(dir,[],true);
  tr.close();fresh('./transport.cjs').close();
 });
