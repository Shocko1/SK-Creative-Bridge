'use strict';
// Live test profiles. Run on a new authenticated editor at Home, with the pinned vertical fixture only.
const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process'),assert=require('node:assert/strict');
const [flag,install,folder,profile]=process.argv.slice(2);
const continuing=flag==='--continue-markers'&&profile==='markers-library';
if((!continuing&&flag!=='--run')||!['markers-library','markers','proof','survey','settings','slip','captions','effects','keys','media','saveas','duplicate','library','transition','linked','preset','reopen'].includes(profile))throw Error('CHOOSE_A_TEST_PROFILE');
const box=fs.realpathSync(install),fx=fs.realpathSync(folder);
const use=require('node:module').createRequire(path.join(box,'The bridge/shared/cli.cjs'));
const tr=use('./transport.cjs'),policy=use('./policy.cjs'),{snapshot}=use('../Pr/src/persistence.cjs');
const read=file=>JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,''));
const fixture=read(path.join(fx,'fixture.json')),root=policy.scratch;
assert.ok(/^vertical-[A-Za-z0-9]+$/.test(path.basename(fx))&&path.dirname(fx)===root);
// For markers-library, run the library profile first. Set SK_LIBRARY_RUN
// to the pr-library-XXXXXX folder name printed by that successful test.
function checkedLibrary(scratch,name){
 assert.ok(typeof name==='string'&&/^pr-library-[A-Za-z0-9]{6}$/.test(name),'SET_SK_LIBRARY_RUN_TO_COMPLETED_LIBRARY_TEST_NAME');
 const home=path.join(scratch,name),baseline=path.join(home,'Independent.prproj'),receipt=path.join(home,'evidence.ndjson');
 for(const file of [receipt,baseline]){
  const st=fs.lstatSync(file);
  assert.ok(st.isFile()&&st.nlink===1&&fs.realpathSync.native(file)===file,'INVALID_LIBRARY_FIXTURE_PATH');
 }
 const events=fs.readFileSync(receipt,'utf8').trim().split('\n').map(JSON.parse);
 const last=events.at(-1),closed=events.at(-2);
 assert.ok(events.some(e=>e.event==='begin'&&e.dir===home&&e.profile==='library')&&
  last?.event==='done'&&last.profile==='library'&&closed?.event==='closed'&&closed.remaining===false,
  'COMPLETED_LIBRARY_PROFILE_REQUIRED');
 const proof=closed.sha256;
 assert.equal(snapshot(baseline).sha256,proof);
 return {baseline,proof};
}
const libraryFixture=profile==='markers-library'?checkedLibrary(root,process.env.SK_LIBRARY_RUN):null;
const checkpointDir=path.join(fx,'SK Checkpoints'),meta=fs.readdirSync(checkpointDir).filter(s=>s.endsWith('.meta.json')).map(s=>read(path.join(checkpointDir,s))).find(r=>r.operationId.endsWith('-before')&&r.operationId.startsWith('benchmark-'));
const original=path.join(checkpointDir,meta.checkpointId+'.prproj');
assert.equal(snapshot(original).sha256,meta.disk.sha256);
const delay=ms=>new Promise(r=>setTimeout(r,ms)),cli=path.join(box,'The bridge/shared/quiet_launch.py');
const python=path.join(box,'Tools/In use/Python/python.exe');
const ff=path.resolve(box,read(path.join(box,'Tools/tools.json')).ffmpeg);
const dir=continuing?fs.realpathSync(process.argv[7]):fs.mkdtempSync(path.join(root,'pr-'+profile+'-')),file=path.join(dir,'SK Test.prproj'),op=path.basename(dir);
assert.ok(path.dirname(dir)===root&&new RegExp('^pr-'+profile+'-[a-zA-Z0-9]+$').test(op));
let active=file,target={projectPath:file,sequenceId:fixture.sequenceId},session,windowPid;
const log=(event,data={})=>{const m=JSON.stringify({event,time:new Date().toISOString(),...data});fs.appendFileSync(path.join(dir,'evidence.ndjson'),m+'\n');console.log(m)};
async function send(route,p,allowFailure=false){
 const t=Date.now(),r=await tr.request('pr','/'+route,p,session,160000);
 fs.appendFileSync(path.join(dir,'receipts.ndjson'),JSON.stringify({route,action:p.action,r})+'\n');
 if(!(r.status==='success'||!r.status&&r.ok===true)){
  log('host-result',{route,action:p.action,code:r.code,phase:r.stage,status:r.status,detail:r.diagnostics});
  if(!allowFailure)throw Error(r.code||r.status||'INVALID_REPLY');
 }
 return r;
}
function view(...args){
 let raw;
 try{raw=cp.execFileSync(python,['-I','-B',cli,'pr',...args],{encoding:'utf8',windowsHide:true,timeout:115000})}
 catch(e){if(!e.stdout)throw e;raw=e.stdout.toString()}
 return JSON.parse(raw);
}
function pause(){
 if(process.argv[6]==='--archive-failed-copy')cp.execFileSync(python,['-I','-B',path.join(__dirname,'quiet-interval.py')],{windowsHide:true,timeout:56000});
}
async function open(name){
 pause();
 const before=await send('project',{action:'status'});assert.ok(!before.projectPath&&!before.unsavedDocument);
 const result=view('--project',name,'--timeout','80');
 assert.equal(result.pid,windowPid);
 if(result.status!=='success')log('window-issue' ,{code:result.code,opening:result.projectOpen?.events,events:result.events});
 assert.equal(result.status,'success',result.code);
 assert.ok(result.hooksReleased&&!result.blockingDialog);
 log('opened',{minimized:result.minimized,focusFree:result.openFocusFree,visibleMs:result.projectOpen?.visibleMs,foregroundMs:result.projectOpen?.foregroundMs,events:result.projectOpen?.events});
 const s=await send('project',{action:'status'});
 assert.equal(s.projectPath,name);assert.notEqual(s.dirty,true);active=name;target={projectPath:name,sequenceId:s.activeSequenceId};
 return s;
}
async function close(name){
 pause();
 const s=await send('project',{action:'status'});
 assert.ok(path.dirname(name)===dir&&s.projectPath===name&&s.dirty!==true&&s.documentId);
 const r=await use('./quiet-boundary.cjs').guarded('pr',()=>send('project',{action:'close',projectPath:name,documentId:s.documentId}),{requireQuiet:true});
 log('close-window',r.window);
 assert.ok(r.window.minimized&&r.window.hooksReleased&&!r.window.blockingDialog);
 assert.equal(r.closed,true);assert.equal(r.saveEvidence.after.sha256,snapshot(name).sha256);
 const next=await send('project',{action:'status'});
 log('closed',{sha256:r.saveEvidence.after.sha256,remaining:!!next.projectPath});
 return next;
}
const timeline=()=>send('timeline',{target,limit:100});
const library=(action,body={},optional)=>send('library',{projectPath:active,action,...body},optional);
const precision=(action,body={},optional)=>send('precision',{target,action,...body},optional);
async function mutation(action,p,optional=false){
 const index=await library('index');
 const input={projectGuid:index.projectGuid,expectedRevision:index.revision,operationId:op+'-'+action,...p};
 if(['open-library','focus-project','create-preset','duplicate-sequence','save-as','import-sequences','extract-range'].includes(action)){
  const result=await use('./quiet-boundary.cjs').guarded('pr',()=>library(action,input,optional),{requireQuiet:true});
  log('mutation-window',{action,...result.window});return result;
 }
 return library(action,input,optional);
}
async function reopenViaLibrary(){
 const primary=active,primarySeq=target.sequenceId,primaryGuid=(await library('index')).projectGuid;
 const {baseline,proof}=libraryFixture;
 assert.equal(snapshot(baseline).sha256,proof);
 const side=path.join(dir,'Independent.prproj');
 fs.copyFileSync(baseline,side,fs.constants.COPYFILE_EXCL);
 assert.equal(snapshot(side).sha256,proof);
 const switchTo=async (from,dest,guid,seq,verb,tag)=>{
  pause();active=from;
  const ix=await library('index'),input={operationId:op+'-'+tag,expectedRevision:ix.revision,
   projectGuid:ix.projectGuid,sourcePath:dest,...(seq?{otherGuid:guid,otherSequenceId:seq}:{})};
  const result=await use('./quiet-boundary.cjs').guarded('pr',()=>library(verb,input),{requireQuiet:true});
  log('handoff',{verb,tag,...result.window});
  assert.ok(result.window.minimized&&result.window.hooksReleased&&!result.window.blockingDialog);
  const s=await send('project',{action:'status'});assert.ok([dest,from].includes(s.projectPath));
  active=s.projectPath;target={projectPath:active,sequenceId:s.activeSequenceId};
  if(verb==='focus-project'){assert.equal(active,dest);assert.equal(s.activeSequenceId,seq)}
  return result;
 };
 const opened=await switchTo(primary,side,null,null,'open-library','open-side');
 assert.notEqual(opened.source.projectGuid,primaryGuid);
 if(active===side)await switchTo(side,primary,primaryGuid,primarySeq,'focus-project','select-primary');
 const remains=await close(primary);assert.equal(remains.projectPath,side);
 const digest=snapshot(primary).sha256;
 const second=await switchTo(side,primary,null,null,'open-library','reopen-primary');
 assert.equal(second.source.projectGuid,primaryGuid);
 if(active===side)await switchTo(side,primary,primaryGuid,primarySeq,'focus-project','reselect-primary');
 assert.equal(active,primary);assert.equal(target.sequenceId,primarySeq);assert.equal(snapshot(primary).sha256,digest);
 assert.equal(snapshot(baseline).sha256,proof);
 return {side,timeline:await timeline()};
}
async function reopen(){
 const prev=active;await close(prev);await delay(1150);await open(prev);return timeline();
}
const shape=t=>t.items.map(i=>[i.type,i.track,i.startTicks,i.endTicks,i.inPointTicks,i.outPointTicks]);
async function main(){
 const w=view('--inspect');log('window',{minimized:w.minimized,foreground:w.foreground,blockingDialog:w.blockingDialog,checked:w.status});
 assert.ok(w.minimized&&!w.blockingDialog&&w.status==='success'&&w.hooksReleased);
 windowPid=w.pid;
 const initial=await tr.state('pr');assert.ok(initial.connected&&(!initial.projectPath||continuing&&initial.projectPath===file)&&initial.uxpReady);session=initial.sessionId;
 const h=await tr.request('pr','/health',undefined,session);
 assert.ok(h.uxpVersion&&!h.uxpBusy);assert.equal(h.uxpTransport,'websocket-v3');
 let history,state;
 if(continuing){
  const events=fs.readFileSync(path.join(dir,'evidence.ndjson'),'utf8').trim().split('\n').map(JSON.parse);
  assert.ok(events.some(e=>e.event==='begin'&&e.dir===dir&&e.profile===profile)&&events.some(e=>e.event==='failed'));
  assert.ok(events.some(e=>e.event==='marker-update')&&!events.some(e=>e.event==='marker-clear'));
  history=fs.readFileSync(path.join(dir,'receipts.ndjson'),'utf8').trim().split('\n').map(JSON.parse);
  const last=history.filter(i=>i.action==='close'&&i.r.closed).at(-1);
  assert.equal(last.r.saveEvidence.after.sha256,snapshot(file).sha256);
  state=initial.projectPath?await send('project',{action:'status'}):await open(file);
  assert.equal(state.projectPath,file);
 }else{
  log('begin',{profile,version:initial.appVersion,worker:h.uxpVersion,dir});
  fs.copyFileSync(original,file,fs.constants.COPYFILE_EXCL);
  state=await open(file);
 }
 assert.equal(state.activeSequenceId,fixture.sequenceId);
 const first=await timeline();assert.equal(first.totalItems,4);
 const clips=first.items.filter(x=>x.type==='video'),v=clips[0],nodeId=v.nodeId;
 const keySelector={nodeId,componentIndex:0,propertyIndex:0,propertyName:'Opacity',expectedMatchName:'AE.ADBE Opacity'};
 if(profile==='proof'){
  const check=async()=> (await tr.request('pr','/state?verifySaved=1',undefined,session,45000)).state.project;
  const initial=await check();assert.ok(initial.dirty===false||!initial.savedRevisionVerified);
  const save=await send('project',{action:'save',projectPath:file,documentId:state.documentId,captureRevision:true,operationId:op+'-checkpoint'});
  const after=await check();
  log('proof',{captured:save.saveEvidence?.revisionCaptured,issue:save.saveEvidence?.revisionIssue,after});
  assert.ok(after.dirty===false||after.savedRevisionVerified===true);
  assert.equal(after.savedFileSha256||save.saveEvidence.after.sha256,snapshot(file).sha256);
  await reopen();
  const fresh=await check();assert.ok(fresh.dirty===false||!fresh.savedRevisionVerified);
  log('proof-forgotten-after-close');
 }else if(['markers','markers-library'].includes(profile)){
  const marks=(action,input={},optional=false)=>send('markers',{action,target,...input},optional);
  const baseline=continuing?history.find(r=>r.route==='markers'&&r.action==='list').r.items:(await marks('list',{limit:200})).items;
  const add=(name,ticks)=>continuing?history.find(r=>r.route==='markers'&&r.action==='add'&&r.r.name===name).r:marks('add',{operationId:op+'-'+name,name,startTicks:String(ticks)});
  const guide=await add('Guide',127008000000),erase=await add('Erase',254016000000),keep=await add('Boundary',381024000000);
  assert.ok(guide.saved&&guide.verified&&keep.guid&&erase.guid);
  const invalid=await marks('preview-change',{mode:'clear'},true);
  assert.equal(invalid.code,'MARKER_SCOPE_REQUIRED');
  const change=async input=>{
   const pre=await marks('preview-change',input);
   assert.equal(pre.count,1);
   const request={...input,previewRevision:pre.previewRevision,operationId:op+'-'+input.mode};
   const x=await marks('change',request);
   assert.equal(x.after,pre.after);assert.ok(x.saved&&x.verified);
   const repeat=await marks('change',request);assert.equal(repeat.replayed,true);
   log('marker-'+input.mode,{count:pre.count,saved:x.saved,verified:x.verified,replayed:repeat.replayed});
  };
  const values={name:'Reviewed',comments:'SK | مقدّمة 01',colorIndex:2,endTicks:'190512000000'};
  if(!continuing){
   await change({mode:'update',guid:guide.guid,values});
   assert.deepEqual(shape(await reopen()),shape(first));
  }else assert.deepEqual(shape(history.find(r=>r.route==='timeline').r),shape(first));
  const found=await marks('findOne',{name:values.name});
  assert.equal(found.guid,guide.guid);
  for(const [k,v] of Object.entries(values))assert.equal(found[k],v,k);
  await change({mode:'clear',fromTicks:guide.startTicks,toTicks:erase.startTicks,colorIndex:2});
  assert.equal((await marks('list',{guid:guide.guid})).total,0);
  await change({mode:'remove',guid:erase.guid});
  const compared=profile==='markers-library'?await reopenViaLibrary():null;
  assert.deepEqual(shape(compared?compared.timeline:await reopen()),shape(first));
  const rows=(await marks('list',{limit:200})).items;
  assert.deepEqual(rows.filter(i=>i.guid!==keep.guid),baseline);
  assert.equal(rows.filter(i=>i.guid===keep.guid).length,1);
  log('marker-result',{reopened:true,unrelatedMarkersKept:true,clipsKept:true});
  if(compared){
   const remains=await close(active);assert.equal(remains.projectPath,compared.side);active=compared.side;
  }
 }else if(profile==='survey'){
  for(const [action,input] of [['index',{}],['inspect',{sequenceId:target.sequenceId}],['list-media',{}],['list-offline',{}]]){
   const x=await library(action,input,true);log('project-'+action,{guid:x.projectGuid,sequence:x.sequence,items:x.total,code:x.code});
  }
  for(const [action,input] of [['capabilities',{}],['discover-transitions',{query:'Dissolve'}],['inspect-speed',{nodeId}],['inspect-transitions',{nodeId}],['transcript',{nodeId}],['inspect-keys',keySelector],['captions',{}]]){
   const x=await precision(action,input,true);log(action,{result:x.status,code:x.code,speed:x.clip?.speed,canWriteSpeed:x.writeSpeed,supported:x.supported,languages:x.supportedLanguages?.length,count:x.count??x.total,items:x.items?.slice(0,4)});
  }
  await send('parameters',{target,nodeId});
  await send('timeline-items',{action:'preview-replace-video',target,replacementNodeId:nodeId},true);
 }else if(profile==='settings'){
  const x=await mutation('update-settings',{sequenceId:target.sequenceId,settings:{zeroTicks:'2540160000000'}});
  log('settings',{sequence:x.sequence});const rows=await reopen();
  assert.deepEqual(shape(rows),shape(first));assert.equal((await library('inspect',{sequenceId:target.sequenceId})).sequence.zeroTicks,'2540160000000');
 }else if(profile==='duplicate'){
  const x=await mutation('duplicate-sequence',{sequenceId:target.sequenceId});assert.equal(x.created.length,1);
  log('duplicate',{created:x.created,tab:x.tabRestored});await reopen();assert.equal((await library('index')).sequences.length,2);
 }else if(profile==='saveas'){
  const before=snapshot(file).sha256,name=path.join(dir,'New project.prproj');
  const x=await mutation('save-as',{outputPath:name});assert.equal(before,snapshot(file).sha256);
  assert.equal(x.projectPath,name);active=name;
  const rows=await reopen();assert.deepEqual(shape(rows),shape(first));assert.equal(before,snapshot(file).sha256);
 }else if(profile==='captions'){
  const captionPath=path.join(dir,'Synthetic.srt');
  fs.writeFileSync(captionPath,'\uFEFF1\n00:00:00,200 --> 00:00:01,100\nSK A 123\n\n2\n00:00:01,600 --> 00:00:02,800\nSK B 456\n',{flag:'wx'});
  const src=path.join(dir,'synthetic.mp4');fs.copyFileSync(fixture.sources[0],src,fs.constants.COPYFILE_EXCL);
  const result=await use('./quiet-boundary.cjs').guarded('pr',()=>send('tracks-fixture',{testOnly:true,projectPath:active,sourcePath:src,captionPath}),{requireQuiet:true});
  log('fixture-window',result.window);
  target=result.target;const seq=target.sequenceId;
  assert.equal(result.captionTracksCreated,3);const rows=await precision('captions');
  log('captions',{count:rows.count,tracks:result.captionTracksCreated});
  await reopen();target.sequenceId=seq;
  const readback=await precision('captions');assert.equal(readback.count,6);
  assert.deepEqual(rows.items,readback.items);
 }else if(profile==='keys'){
  const read=await precision('inspect-keys',keySelector);
  const x=await precision('set-keys',{...keySelector,previewRevision:read.previewRevision,operationId:op+'-keys',
   keys:[{ticks:'0',value:40},{ticks:'127008000000',value:90}]});
  log('keys',{stored:x.keys});await reopen();
  const after=await precision('inspect-keys',keySelector);assert.deepEqual(x.keys,after.keys);
 }else if(profile==='slip'){
  for(const [n,frames] of [15,-15].entries()){
   const read=await precision('inspect-speed',{nodeId});
   const r=await precision('slip-video',{nodeId,frames,operationId:op+'-'+n,previewRevision:read.previewRevision});
   log('slip',{in:r.clip.inTicks,out:r.clip.outTicks,links:read.linkedNodeIds});
  }
  assert.deepEqual(shape(await reopen()),shape(first));
 }else if(profile==='effects'){
  const selector={type:'video',track:0,index:0,expected:v};
  const filters=await send('effects',{action:'catalog',mediaType:'video',query:'Lumetri'});
  const matchName=filters.items.find(n=>/Lumetri/i.test(n));assert.ok(matchName);
  const request={action:'add',target,clip:selector,operationId:op+'-add',matchName};
  const x=await send('effects',request);assert.equal(x.added.matchName,matchName);
  log('effect',{name:x.added.matchName,index:x.added.index});
  const r=await send('effects',{action:'parameters',target,clip:selector,componentIndex:x.added.index,expectedMatchName:matchName});
  log('controls',{count:r.parameters.length,names:r.parameters.filter(p=>/temperature|exposure|saturation|contrast|vignette/i.test(p.name)).map(p=>p.name)});
  assert.deepEqual(shape(await reopen()),shape(first));
  const y=await send('effects',{action:'inspect',target,clip:selector});assert.ok(y.components.some(t=>t.matchName===matchName));
 }else if(profile==='media'){
  const x=await library('list-media');
  const row=x.items.find(r=>path.basename(r.mediaPath)==='SK-60.mp4');assert.ok(row);
  const itemGuid=row.itemGuid,guard=await library('proxy-status',{itemGuid});
  assert.equal(guard.references.length,4);
  const wrong=path.join(dir,'SK-60.mp4'),ok=path.join(dir,'Match');fs.mkdirSync(ok);
  const sourcePath=path.join(ok,'SK-60.mp4');
  fs.copyFileSync(fixture.sources[0],sourcePath,fs.constants.COPYFILE_EXCL);
  fs.copyFileSync(fixture.sources[3],wrong,fs.constants.COPYFILE_EXCL);
  const mismatch=await library('preview-relink',{itemGuid,sourcePath:wrong});assert.equal(mismatch.eligible,false);
  const preview=await library('preview-relink',{itemGuid,sourcePath});assert.equal(preview.eligible,true);
  const relinked=await mutation('relink',{sourcePath,itemGuid,previewRevision:preview.previewRevision});
  assert.equal(relinked.mediaPath,sourcePath);
  const rows=await reopen();assert.deepEqual(shape(rows),shape(first));assert.ok(rows.items.every(i=>i.sourcePath===sourcePath));
  const proxy=path.join(dir,'Light.mp4');
  cp.execFileSync(ff,['-v','error','-nostdin','-n','-i',sourcePath,'-vf','scale=540:960','-threads','2','-c:v','libx264','-preset','ultrafast','-c:a','copy',proxy],{windowsHide:true,timeout:40000});
  const prep=await library('preview-proxy',{itemGuid,sourcePath:proxy});assert.equal(prep.eligible,true);
  await mutation('attach-proxy',{itemGuid,sourcePath:proxy,previewRevision:prep.previewRevision});
  await reopen();const final=await library('proxy-status',{itemGuid});
  assert.ok(final.hasProxy&&final.proxyPath===proxy&&final.mediaPath===sourcePath);
  log('media',{references:guard.references.length,mismatch:mismatch.differences,attached:true});
 }else if(profile==='linked'){
  const sourcePath=path.join(dir,'Three stereo stems.mp4');
  cp.execFileSync(ff,['-nostdin','-v','error','-n','-i',fixture.sources[0],'-map','0:v:0','-map','0:a:0','-map','0:a:0','-map','0:a:0','-c','copy',sourcePath],{windowsHide:true,timeout:20000});
  const bundle=await send('place',{target,operationId:op+'-place',kind:'media',sourcePath,start:4,duration:2,in:1,videoTrack:0,audioTrack:0});
  assert.equal(bundle.items.length,4);
  const before=await timeline(),picture=before.items.find(i=>i.type==='video'&&i.start===4);
  const links=nodeId=>send('timeline-items',{action:'resolve-linked-clips',target,nodeId});
  const group=await links(picture.nodeId);
  assert.equal(group.items.length,4);
  assert.deepEqual(group.items.filter(i=>i.type==='audio').map(i=>i.track).sort(),[0,1,2]);
  const args={target,nodeId:picture.nodeId,ticks:String(5*254016000000)};
  const preview=await send('timeline-items',{action:'preview-linked-razor',...args});
  assert.equal(preview.items.length,4);
  const cmd={action:'linked-razor',...args,previewRevision:preview.previewRevision,operationId:op+'-cut'};
  const changed=await send('timeline-items',cmd);
  assert.ok(changed.saved&&changed.verified);
  assert.equal(changed.left.length,4);assert.equal(changed.right.length,4);
  assert.equal((await send('timeline-items',cmd)).replayed,true);
  const rows=await reopen();
  assert.equal(rows.totalItems,12);
  for(const item of first.items)assert.deepEqual(rows.items.find(i=>i.nodeId===item.nodeId),item);
  for(const x of [4,5]){
   const piece=rows.items.find(i=>i.start===x&&i.type==='video');
   const after=await links(piece.nodeId);assert.equal(after.items.length,4);
   assert.ok(after.items.every(i=>i.startTicks===String(254016000000*x)&&i.endTicks===String(254016000000*(x+1))&&
      i.inTicks===String(254016000000*(x-3))&&i.outTicks===String(254016000000*(x-2))));
  }
  log('linked-cut',{adapter:preview.adapter,total:rows.totalItems,before:group.items.length,verifiedGroups:2,untouched:4});
 }else if(profile==='transition'){
  const neighborNodeId=clips[1].nodeId;
  const list=await precision('discover-transitions',{query:'Cross Dissolve'});
  const matchName=list.items.find(x=>x==='AE.ADBE Cross Dissolve New');assert.ok(matchName);
  const base={nodeId,edge:'end',cutTicks:v.endTicks,neighborNodeId,matchName,singleSided:false,alignment:.5};
  const frame=4233600000;
  for(const [action,n] of [['add-transition',12],['update-transition',20],['remove-transition',0]]){
   const x=await precision('inspect-transitions',{nodeId});
   const r=await precision(action,{...base,operationId:op+'-'+action,previewRevision:x.previewRevision,durationTicks:String(n*frame)});
   log('dissolve',{action,items:r.items});
   const after=await reopen();assert.deepEqual(shape(after),shape(first));
   const saved=await precision('inspect-transitions',{nodeId});
   assert.deepEqual(saved.items,r.items);assert.equal(saved.items.length,n?1:0);
  }
 }else if(profile==='preset'){
  const presetPath=path.join(dir,'Vertical.sqpreset');
  fs.copyFileSync(path.join(box,'The bridge/Pr/presets/Portrait 1080x1920 60 six tracks.sqpreset'),presetPath,fs.constants.COPYFILE_EXCL);
  const result=await mutation('create-preset',{name:'SK Portrait 60',presetPath});
  const seq=result.created[0];log('preset',{seq,restored:result.tabRestored});
  assert.deepEqual([seq.width,seq.height,seq.fps,seq.audioRate,seq.audioTracks],[1080,1920,60,48000,6]);
  await reopen();
  assert.equal((await library('inspect',{sequenceId:seq.sequenceId})).sequence.audioTracks,6);
 }else if(profile==='library'){
  const srcSeq=target.sequenceId,srcGuid=(await library('index')).projectGuid;
  await close(file);
  const asset=path.join(dir,'Asset.prproj');fs.copyFileSync(file,asset,fs.constants.COPYFILE_EXCL);
  const digest=snapshot(asset).sha256,libView=path.join(dir,'Viewed library.prproj');
  fs.copyFileSync(asset,libView,fs.constants.COPYFILE_EXCL);
  const dest=path.join(dir,'Independent.prproj');pause();
  const created=await use('./quiet-boundary.cjs').guarded('pr',()=>send('project',{action:'create',projectPath:dest,testOnly:true}),{requireQuiet:true});
  assert.equal(created.projectPath,dest);active=dest;target={projectPath:active};
  const presetPath=path.join(dir,'Vertical.sqpreset');
  fs.copyFileSync(path.join(box,'The bridge/Pr/presets/Portrait 1080x1920 60 six tracks.sqpreset'),presetPath,fs.constants.COPYFILE_EXCL);
  const seq=await mutation('create-preset',{name:'SK Vertical',presetPath});
  const firstDest=seq.created[0].sequenceId;
  const dst=(await library('index')).projectGuid;
  assert.notEqual(dst,srcGuid);assert.notEqual(firstDest,srcSeq);
  log('independent-project',{source:srcGuid,dest:dst,firstDest,sourceSeq:srcSeq});
  const opened=await mutation('open-library',{sourcePath:libView});
  assert.equal(opened.source.projectGuid,srcGuid);assert.equal(opened.destination.projectGuid,dst);
  assert.equal(opened.source.sequences[0].name,seq.created[0].name);
  const switchTo=async (from,sourcePath,otherGuid,otherSequenceId,tag)=>{
   active=from; const ix=await library('index');
   const r=await use('./quiet-boundary.cjs').guarded('pr',()=>library('focus-project',{operationId:op+'-'+tag,expectedRevision:ix.revision,
     projectGuid:ix.projectGuid,sourcePath,otherGuid,otherSequenceId}),{requireQuiet:true});
   assert.equal(path.toNamespacedPath(r.projectPath),path.toNamespacedPath(sourcePath));assert.equal(r.activeSequenceId,otherSequenceId);
   active=sourcePath;target={projectPath:active,sequenceId:otherSequenceId};log('focused',{tag,path:active});
  };
  if(path.toNamespacedPath(opened.activePath)===path.toNamespacedPath(dest))await switchTo(dest,libView,srcGuid,srcSeq,'to-asset');
  else assert.equal(path.toNamespacedPath(opened.activePath),path.toNamespacedPath(libView));
  await switchTo(libView,dest,dst,firstDest,'to-dest');
  const copied=await mutation('import-sequences',{sourcePath:libView,sourceGuid:srcGuid,sequenceIds:[srcSeq]});
  assert.ok(copied.sourceUnchanged);assert.equal(copied.created.length,1);
  assert.equal(snapshot(libView).sha256,digest);
  await close(dest);
  await close(libView);
  await open(dest);const after=await library('index');
  assert.equal(after.sequences.length,2);assert.equal(snapshot(asset).sha256,digest);
  assert.equal((await library('inspect',{sequenceId:copied.created[0].sequenceId})).sequence.endTicks,String(3*254016000000));
  log('imported',{originalIntact:true,id:copied.created[0].sequenceId,active:after.activeSequenceId});
 }else if(profile==='reopen'){
  assert.deepEqual(shape(await reopen()),shape(first));
 }else throw Error('PROFILE_NOT_READY');
 await close(active);
 assert.equal(snapshot(original).sha256,meta.disk.sha256);
 log('done',{profile});
}
main().catch(async e=>{
 log('failed',{problem:e.message.slice(0,210),where:e.stack?.split('\n').slice(1,4)});process.exitCode=1;
 if(continuing||!session||!windowPid||process.argv[6]!=='--archive-failed-copy'||/TIMEOUT|MINIMIZE|WINDOW|SOCKET|BUSY|CONNECT|SESSION/i.test(e.message))return;
 try{
  const s=await tr.state('pr');
  if(!s.connected||s.sessionId!==session||s.readiness==='busy'||!s.projectPath||
     ![file,path.join(dir,'New project.prproj'),path.join(dir,'Independent.prproj')].includes(s.projectPath)||
     fs.realpathSync(s.projectPath)!==s.projectPath)return;
  if(s.sequenceId)await send('timeline',{target:{projectPath:s.projectPath,sequenceId:s.sequenceId},limit:40},true);
  const done=await close(s.projectPath);
  if(!done.projectPath&&!done.unsavedDocument){log('archived-failed-copy');process.exitCode=2}
 }catch(issue){log('review',{code:issue.message.slice(0,100)})}
}).finally(tr.close);
