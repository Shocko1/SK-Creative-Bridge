'use strict';
// One generated Premiere project, one independent sequence per profile. Never closes a project.
// node live-profiles.cjs INSTALLATION --new link roll ...
// node live-profiles.cjs INSTALLATION --reuse PROJECT_PATH DOCUMENT_ID ACTIVE_SEQUENCE_ID link roll ...
// Decoded checks require a connected empty Premiere with UXP. Choose a physical
// SK_QE_OUTPUT_PARENT outside the installation, then run --new qe-clock-half
// qe-clock-threehalves qe-clock-triple qe-clock-doubleback qe-clock-tenth
// qe-clock-ten qe-clock-double qe-clock-reverse. Each uses a new sequence.
// Numeric examples: qe-clock-1p25 qe-clock-8 qe-clock-4-reverse. The runner
// requires a common integral duration, up to 900 source and 2700 output frames.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const {execFileSync}=require('node:child_process'),{createRequire}=require('node:module');
const known=['base','link','roll','slide','ripple-trim','close-gaps','nest','markers','audio','surround','sequence','effects','proxy','transitions','native-probe','speed','source-markers','partial-nest','channel-map','angles','multitrack','middle-effects','transcript-import','mogrt-text','qe-rate','qe-reverse','qe-apply-rate','qe-apply-reverse'];
const [installation,mode,...args]=process.argv.slice(2);
assert.ok(installation&&['--new','--reuse'].includes(mode),'INSTALL_AND_EXPLICIT_MODE_REQUIRED');
const [reuseProject,reuseDocument,reuseSequence]=mode==='--reuse'?args.splice(0,3):[];
const clockTools=args.some(k=>k.startsWith('qe-clock-'))?require('./qe-clock.cjs'):null;
if(clockTools)assert.equal(mode,'--new','CLOCK_TRIAL_REQUIRES_NEW_EXCLUSIVE_FIXTURE');
const clockPlan=clockTools?.plan(args);
if(clockPlan)known.push(...Object.keys(clockPlan.modes));
assert.ok(args.length&&args.every(k=>known.includes(k))&&new Set(args).size===args.length,'CHOOSE_UNIQUE_PROFILES');
const box=fs.realpathSync(installation),scratch=path.join(box,'One time use things');
const use=createRequire(path.join(box,'The bridge','shared','cli.cjs'));
const tr=use('./transport.cjs'),{invoke}=use('./bridge-client.cjs'),policy=use('./policy.cjs');
const ffmpeg=path.resolve(box,JSON.parse(fs.readFileSync(path.join(box,'Tools','tools.json'),'utf8').replace(/^\uFEFF/,'')).ffmpeg);
const run=crypto.randomBytes(5).toString('hex');
let dir,projectPath,profile='setup',source,bound,target,clockConfig;
const record=(name,data={})=>{
 const row=JSON.stringify({name,time:new Date().toISOString(),run,profile,...data});
 console.log(row);
 if(dir)fs.appendFileSync(path.join(dir,'evidence.ndjson'),row+'\n');
};
const operation=label=>'pr-'+run+'-'+profile+'-'+label;
async function transport(route,payload){
 const r=await tr.request('pr','/'+route,payload,bound,150000);
 if(r.status!=='success'&&r.ok!==true)throw Error(r.code||r.status||'NATIVE_FAILED');
 return r;
}
async function action(label,key,input={}){
 const r=await invoke('execute',{operationId:operation(label),action:'pr.'+key,input,target,return:'details'});
 fs.appendFileSync(path.join(dir,'receipts.ndjson'),JSON.stringify({run,profile,label,key,r})+'\n');
 record(label,{status:r.status,code:r.code||r.problem?.code,verified:r.result?.verified});
 if(r.status!=='success'){
  const err=Error(r.code||r.problem?.code||'BRIDGE_ERROR');
  // Only a rejected read or preview can be skipped. Never continue after an unconfirmed mutation.
  err.readRejected=r.status==='error'&&(/\.preview/.test(key)||/\.inspect$|\.index$|\.proxy-status$/.test(key))&&
     !/HOST_REPLY|UNCERTAIN|RECOVERY|LOST|TRANSPORT|SESSION|NOT_CONNECTED|EXPIRED|TARGET/.test(err.message);
  throw err;
 }
 return r.result;
}
function validateOpen(s,project,documentId,sequenceId){
 assert.equal(s.projectPath,project,'TARGET_PROJECT_CHANGED');
 assert.equal(s.documentId,documentId,'TARGET_DOCUMENT_CHANGED');
 assert.equal(s.activeSequenceId,sequenceId,'TARGET_SEQUENCE_CHANGED');
 assert.equal(s.projectCount,1,'SINGLE_DISPOSABLE_PROJECT_REQUIRED');
 assert.notEqual(s.dirty,true,'DIRTY_DOCUMENT');
 assert.ok(s.lastSavedAt,'ON_DISK_SAVE_REQUIRED');
}
function verifyReuse(s){
 validateOpen(s,reuseProject,reuseDocument,reuseSequence);
 const parent=path.dirname(reuseProject);
 assert.equal(path.dirname(parent),scratch);assert.equal(fs.realpathSync(parent),parent);
 assert.match(path.basename(parent),/^pr-advanced-[a-z-]+-[A-Za-z0-9]{6}$/);
 assert.equal(path.join(parent,'Fixture.prproj'),reuseProject);
 const list={};
 for(const file of ['Fixture.prproj','fixture.json','fixture.mp4','evidence.ndjson','receipts.ndjson']){
  const f=path.join(parent,file);
  assert.equal(fs.realpathSync(f),f);assert.ok(fs.statSync(f).isFile());list[file]=f;
 }
 const meta=JSON.parse(fs.readFileSync(list['fixture.json'],'utf8'));
 assert.equal(meta.projectPath,reuseProject);assert.equal(meta.source,list['fixture.mp4']);
 assert.equal(meta.operationPrefix,path.basename(parent));
 const events=fs.readFileSync(list['evidence.ndjson'],'utf8').trim().split(/\r?\n/).map(line=>JSON.parse(line));
 assert.equal(events[0].name,'begin');assert.equal(events[0].projectPath,reuseProject);
 const last=events.at(-1);
 assert.equal(last.name,'saved-active','LAST_FIXTURE_EDIT_UNCONFIRMED');
 assert.equal(last.projectPath,reuseProject);assert.equal(last.sequenceId,reuseSequence);assert.equal(last.documentId,reuseDocument);
 assert.ok(Math.abs(Date.parse(last.time)-Date.parse(s.lastSavedAt))<60000,'FIXTURE_MODIFIED_AFTER_TEST');
 if(last.savedHash)assert.equal(last.savedHash,sha(reuseProject));
 dir=parent;projectPath=reuseProject;source=meta.source;
 target={sessionId:bound,projectPath,documentId:reuseDocument,sequenceId:reuseSequence};
}
const sha=f=>crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
async function setup(){
 assert.equal(scratch,policy.scratch);assert.equal(fs.realpathSync(scratch),scratch);
 const host=await tr.state('pr');assert.ok(host.connected&&host.uxpReady,'CONNECTED_PREMIERE_WITH_UXP_REQUIRED');
 bound=host.sessionId;
 const before=await transport('project',{action:'status'});
 if(mode==='--reuse'){verifyReuse(before);record('reuse',{...target});return;}
 assert.ok(!before.projectPath&&!before.unsavedDocument,'PRESERVE_OPEN_DOCUMENT');
 if(clockTools){
  assert.ok(host.workspace==='empty'&&before.unsavedDocument===false&&!host.openProjects?.length,'EMPTY_PREMIERE_REQUIRED');
  clockConfig=clockTools.settings(box);
 }
 dir=fs.mkdtempSync(path.join(scratch,'pr-advanced-profiles-'));
 projectPath=path.join(dir,'Fixture.prproj');source=path.join(dir,'fixture.mp4');
 record('begin',{projectPath,profiles:args});
 assert.ok(ffmpeg.startsWith(box+path.sep));
 const clock=process.env.SK_TEST_CLOCK==='1';
 const image=clock?"nullsrc=size=640x360:rate=30:duration=6,geq=lum='32+32*floor(N/30)':cb=128:cr=128":'testsrc2=size=640x360:rate=30:duration=6';
 const sound=clock?'aevalsrc=0.25*sin(2*PI*(250+100*floor(t))*t):s=48000:d=6':'sine=f=440:r=48000:d=6';
 execFileSync(ffmpeg,['-nostdin','-n','-loglevel','error','-f','lavfi','-i',clockPlan?.image||image,
  '-f','lavfi','-i',clockPlan?.sound||sound,'-threads','2','-c:v','libx264','-preset','ultrafast','-pix_fmt','yuv420p','-c:a','aac','-ac','2',source],{windowsHide:true,timeout:60000});
 if(clockTools)record('qe-clock-source',clockTools.measure(ffmpeg,clockConfig.ffprobe,source,1,false,clockPlan.sourceFrames));
 target={sessionId:bound,projectPath};
 target.documentId=(await action('create','project.create')).documentId;
 target.expectedRevision=(await action('tree','project.tree')).revision;
 const bin=await action('bin','project.create-bin',{name:'SK Sources'});
 target.expectedRevision=(await action('tree-2','project.tree')).revision;
 await action('import','project.import-media',{sources:[source],binId:bin.item.id});
 delete target.expectedRevision;
}
async function runProfile(){
 delete target.sequenceId;
 const seq=await action('sequence','sequence.create-empty',{sourcePath:source,name:'SK '+run+' '+profile});
 target.sequenceId=seq.sequence.sequenceId;
 const focus={projectPath,sequenceId:target.sequenceId};
 if(mode==='--new'&&profile===args[0])
  fs.writeFileSync(path.join(dir,'fixture.json'),JSON.stringify({...focus,source,sourceFrames:clockPlan?.sourceFrames,operationPrefix:path.basename(dir)}),{flag:'wx'});
 record('active',{...focus,documentId:target.documentId});
 if(clockTools||/^qe-(?:apply-)?(?:rate|reverse)$/.test(profile)){
  const own={...focus,documentId:target.documentId};
  const sourceFrames=clockPlan?.sourceFrames||180,sourceTicks=8467200000n*BigInt(sourceFrames);
  const placed=await transport('batch',{target:own,operationId:operation('assemble'),
   clips:[{sourcePath:source,in:0,out:sourceFrames/30}],destination:{kind:'seconds',seconds:0}});
  const savedHash=sha(projectPath);
  assert.ok(placed.verified&&placed.saveEvidence?.after?.sha256===savedHash,'QE_DISK_COMMIT_REQUIRED');
  const state=await transport('project',{action:'status'});
  validateOpen(state,projectPath,target.documentId,target.sequenceId);
  if(clockTools||profile.startsWith('qe-apply-')){
   const before=await action('qe-read','advanced.inspect',{mode:'timeline'});
   assert.equal(before.items.length,2);
   const video=before.items.find(r=>r.type==='video'),audio=before.items.find(r=>r.type==='audio');
   assert.ok(video.links.length===1&&video.links[0]===audio.nodeId&&audio.links.length===1&&audio.links[0]===video.nodeId);
   assert.ok(before.items.every(r=>r.speed===1&&r.reversed===false&&r.startTicks==='0'&&r.endTicks===String(sourceTicks)&&
    r.inPointTicks==='0'&&r.outPointTicks===r.endTicks&&r.limit===r.endTicks));
   const [rate,reversed]=clockPlan?clockPlan.modes[profile]:profile==='qe-apply-reverse'?[1,true]:[2,false];
   const end=String(sourceTicks*1000000n/BigInt(Math.round(rate*1e6)));
   const edit={mode:'speed',nodeId:video.nodeId,rate,reversed,maintainAudioPitch:false,useQE:true};
   let trial,worker;
   if(clockTools){
    const health=await tr.request('pr','/health',undefined,bound,5500);
    assert.ok(health.uxpReady&&health.uxpVersion,'ACTIVE_WORKER_REQUIRED');
    worker=health.uxpVersion;
    trial=use('./qualification.cjs').speedTrial({projectPath,rate,reversed,worker,sourceFrames});
   }
   try{
   const review=await action('qe-preview','advanced.preview',{edit});
   record('qe-public-plan',{eligible:review.eligible,plan:review.plan});
   assert.ok(review.eligible&&review.previewRevision,review.plan?.reason||'QE_PREVIEW_REJECTED');
   assert.equal(review.plan.adapter,'qe-linked-speed');assert.ok(review.plan.build);
   assert.equal(review.plan.durationTicks,end);assert.equal(review.plan.rippleEdit,false);
   assert.equal(sha(projectPath),savedHash,'PREVIEW_CHANGED_PROJECT');
   const result=await action('qe-apply','advanced.apply',{edit,previewRevision:review.previewRevision});
   assert.ok(result.verified&&result.saved&&result.checkpointId,'QE_RESULT_UNCONFIRMED');
   assert.equal(result.adapter,'qe-linked-speed');assert.ok(Math.abs(result.rate-rate)<1e-4);assert.equal(result.reversed,reversed);
   const after=await action('qe-confirm','advanced.inspect',{mode:'timeline'});
   assert.deepEqual(after.items,result.readback);
   assert.equal(after.items.length,2);
   for(const row of after.items){
    const prior=before.items.find(r=>r.nodeId===row.nodeId);
    assert.ok(prior);
    const tenth=rate===0.1&&!reversed&&Math.abs(row.speed-Math.fround(0.1))<1e-12&&
     row.outPointTicks===String(BigInt(prior.limit)-1n);
    assert.ok(row.outPointTicks===end||rate<1&&row.outPointTicks===prior.limit||tenth);
    assert.deepEqual({...row},{...prior,speed:result.rate,reversed,endTicks:end,outPointTicks:row.outPointTicks});
   }
   assert.notEqual(sha(projectPath),savedHash,'QE_PROJECT_NOT_SAVED');
   record('qe-public-result',{checkpointId:result.checkpointId,rate,reversed,readback:after.items});
   if(clockTools){
    validateOpen(await transport('project',{action:'status'}),projectPath,target.documentId,target.sequenceId);
    const exportId=operation('render');
    const proof=await clockTools.render({tr,bound,target:own,run,profile,operationId:exportId,ffmpeg,config:clockConfig,sha,record,clockPlan});
    validateOpen(await transport('project',{action:'status'}),projectPath,target.documentId,target.sequenceId);
    const health=await tr.request('pr','/health',undefined,bound,5500);
    assert.ok(health.uxpReady&&health.uxpVersion===worker,'QE_WORKER_CHANGED');
    trial.pass({...proof,operationId:exportId,target:own});
    record('qe-clock-verified',{rate,reversed,build:review.plan.build,worker,...proof});
   }
   return;
   }finally{trial?.close();}
  }
  const result=await tr.request('pr','/advanced',{target:own,operationId:operation('fixture-speed'),action:'apply',
    fixtureTest:{run,profile,savedHash}},bound,150000);
  fs.appendFileSync(path.join(dir,'receipts.ndjson'),JSON.stringify({run,profile,label:'qe-test',r:result})+'\n');
  record('qe-test',{status:result.status,code:result.code,probe:result.probe,returned:result.returned,checkpointId:result.checkpointId,before:result.before,after:result.after});
  if(result.status!=='success'||!result.verified)throw Error(result.code||'QE_RESULT_UNCONFIRMED');
  return;
 }
 const clip={sourcePath:source,in:1,out:2};
 const destination={kind:'seconds',seconds:0};
 await action('assemble','batch.insert',{clips:[clip,{...clip,in:2,out:3},{...clip,in:3,out:4}],destination});
 const view=await action('timeline','advanced.inspect',{mode:'timeline'});
 const videos=view.items.filter(r=>r.type==='video'),audio=view.items.filter(r=>r.type==='audio');
 assert.equal(videos.length,3);assert.equal(audio.length,3);
 const [l,c,r]=videos.map(v=>v.nodeId);
 const ticks=frames=>String(BigInt(view.timebase)*BigInt(frames));
 record('tracks',{items:view.items.map(v=>[v.nodeId,v.type,v.track,v.startTicks,v.endTicks,v.links])});
 const apply=async(label,edit)=>{
  const review=await action(label+'-preview','advanced.preview',{edit});
  assert.ok(review.previewRevision&&review.eligible);
  const input={edit,previewRevision:review.previewRevision};
  const out=await action(label,'advanced.apply',input);assert.ok(out.saved&&out.verified);
  return out;
 };
 if(profile==='native-probe'){
  const speed=await action('speed','precision.inspect-speed',{nodeId:c});
  record('speed-observed',{speed:speed.clip?.speed,reversed:speed.clip?.reversed,writeSpeed:speed.writeSpeed,
   reverseSpeed:speed.reverseSpeed,readSpeed:speed.readSpeed,readReverse:speed.readReverse,
   clipSpeed:speed.clipSpeed,timeRemap:speed.timeRemap,nativeProbe:speed.nativeProbe,angleSwitch:speed.angleSwitch});
  assert.equal(speed.readSpeed,true);assert.equal(speed.readReverse,true);
  const native=await action('native-camera','advanced.inspect',{mode:'multicam',nodeId:c});
  record('multicam-read',{native:!!native.multicam,switchAvailable:native.angleSwitchAvailable});
  const seq=await action('seq-index','library.index');
  target.expectedRevision=seq.revision;
  const info=await action('seq-settings','library.inspect',{sequenceId:focus.sequenceId});
  const support=info.sequence.settingsSupport;
  record('settings-support',support);
  assert.ok(support.writable.includes('maximumBitDepth'));
  const selected={};
  for(const key of ['maximumBitDepth','maxRenderQuality','compositeInLinearColor'])
   if(support.writable.includes(key))selected[key]=!info.sequence[key];
  await action('seq-commit','library.update-settings',{sequenceId:focus.sequenceId,settings:selected});
  delete target.expectedRevision;
 }else if(profile==='speed'){
  const testSpeed=async(label,nodeId,rate,reversed)=>{
   const edit={mode:'speed',nodeId,rate,reversed,maintainAudioPitch:false};
   const review=await action(label+'-plan','advanced.preview',{edit});
   record('linked-speed-plan',{eligible:review.eligible,plan:review.plan});
   if(!review.eligible){const err=Error(review.plan?.reason||'CLIP_SPEED_UNAVAILABLE');err.readRejected=true;throw err;}
   const after=await action(label,'advanced.apply',{edit,previewRevision:review.previewRevision});
   assert.equal(after.readback.length,2);assert.equal(after.reversed,reversed);assert.equal(after.rate,rate);
  };
  await testSpeed('double',c,2,false);
  await testSpeed('reverse',r,1,true);
 }else if(profile==='source-markers'){
  const owner={scope:'source',sourceItemId:videos[1].master};
  assert.ok(owner.sourceItemId);
  const add=async(k,t)=>action('source-add-'+k,'markers.add',{...owner,name:run+' '+k,startTicks:ticks(t),
   values:{markerType:'Chapter',colorIndex:3,durationTicks:ticks(3),comments:'Source marker'}});
  const a=await add('first',35);
  const change=async(label,p)=>{
   const rev=await action(label+'-plan','markers.preview-change',{...owner,...p});
   return action(label,'markers.change',{...owner,...p,previewRevision:rev.previewRevision});
  };
  await change('source-update',{guid:a.guid,mode:'update',values:{startTicks:ticks(39),markerType:'WebLink',url:'https://example.org/',frameTarget:'_blank'}});
  const moved=await action('source-read','markers.findOne',{...owner,name:run+' first'});
  assert.equal(moved.startTicks,ticks(39));assert.equal(moved.endTicks,ticks(42));
  await change('source-remove',{mode:'remove',guid:a.guid});
  await add('second',55);await add('third',65);
  const rows=await action('source-list','markers.list',{...owner,fromTicks:ticks(54),toTicks:ticks(69),colorIndex:3});
  assert.equal(rows.total,2);assert.ok(rows.items.every(i=>i.name.startsWith(run)));
  await change('source-clear',{mode:'clear',fromTicks:ticks(54),toTicks:ticks(69),colorIndex:3});
  assert.equal((await action('source-empty','markers.list',owner)).total,0);
  assert.equal((await action('seq-empty','markers.list')).total,0);
 }else if(profile==='partial-nest'){
  await apply('partial',{mode:'nest',nodeIds:[c,audio[1].nodeId],name:'SK Partial '+run});
 }else if(profile==='angles'||profile==='multitrack'){
  const secondCamera=path.join(dir,run+'-'+profile+'-camera2.mp4');
  execFileSync(ffmpeg,['-nostdin','-n','-loglevel','error','-f','lavfi','-i','testsrc2=size=640x360:rate=30:duration=3',
   '-vf','hflip','-c:v','libx264','-threads','2','-preset','ultrafast','-pix_fmt','yuv420p','-an',secondCamera],{windowsHide:true,timeout:30000});
  await action('upper-camera','timeline.place',{kind:'media',sourcePath:secondCamera,start:1,duration:1,videoTrack:1,audioTrack:0});
  const upper=await action('stack','advanced.inspect',{mode:'timeline'});
  const other=upper.items.find(i=>i.type==='video'&&i.track===1);assert.ok(other);
  if(profile==='angles'){
   await apply('choose',{mode:'switch-angle',nodeIds:[c,other.nodeId],nodeId:other.nodeId});
   await apply('angle-group',{mode:'multicam-angles',nodeIds:[c,audio[1].nodeId,other.nodeId],name:'SK Angles '+run});
  }else await apply('layered',{mode:'nest',nodeIds:upper.items.map(v=>v.nodeId),name:'SK Layers '+run});
 }else if(profile==='channel-map'){
  const sound=path.join(dir,run+'-channel-map.wav');
  const wave=[100,200,300,400,500,600].map(n=>'0.2*sin(2*PI*'+n+'*t)').join('|');
  execFileSync(ffmpeg,['-nostdin','-n','-loglevel','error','-f','lavfi','-i','aevalsrc='+wave+':s=48000:c=5.1:d=3','-c:a','pcm_s24le',sound],{windowsHide:true,timeout:30000});
  const channelMap=[1,0,2,3,5,4];
  const result=await action('route-six','batch.insert',{clips:[{sourcePath:sound,in:0,out:1}],destination:{kind:'seconds',seconds:4},audio:{trackCount:1,channelMap}});
  assert.deepEqual(result.channelRouting[0].channelMap,channelMap);
  assert.ok(result.channelRouting[0].verified);
  record('rendered-layout',{layout:result.channelRouting[0].layout,digest:result.channelRouting[0].pcm24});
 }else if(profile==='middle-effects'){
  const names=(await transport('effects',{action:'catalog',target:focus,mediaType:'video',query:'Gaussian'})).items;
  const gaussian=names.find(n=>/Gaussian Blur/i.test(n));
  const invert=(await transport('effects',{action:'catalog',target:focus,mediaType:'video',query:'Invert'})).items.find(n=>/Invert/i.test(n));
  assert.ok(gaussian&&invert,'REQUIRED_EFFECTS_NOT_AVAILABLE');
  const actual=(await transport('timeline',{target:focus})).items.find(v=>v.nodeId===l);
  for(const [slot,matchName] of [gaussian,invert,gaussian].entries()){
   await transport('effects',{target:focus,action:'add',operationId:operation('add-'+slot),matchName,clip:{type:'video',track:0,index:0,expected:actual}});
  }
  const fx=await action('before-fx','advanced.inspect',{mode:'effects',nodeId:l});
  const [first,second,third]=fx.effects.slice(-3);
  const bypass=fx.effects.filter(f=>!f.intrinsic).find(f=>f.parameters.some(v=>/^bypass$/i.test(v.name)&&!v.animated&&[0,1,true,false].includes(v.value)));
  record('effect-controls',{bypassAvailable:!!bypass});
  if(bypass){
   const flag=bypass.parameters.find(v=>/^bypass$/i.test(v.name));
   await apply('bypass',{nodeId:l,mode:'bypass-effect',componentIndex:bypass.index,bypass:!flag.value});
   await apply('enable',{nodeId:l,mode:'bypass-effect',componentIndex:bypass.index,bypass:!!flag.value});
  }
  const changed=await apply('reorder',{nodeId:l,mode:'reorder-effects',order:[second.index,first.index]});
  assert.deepEqual(changed.effects.slice(-3).map(v=>v.matchName),[second.matchName,first.matchName,third.matchName]);
 }else if(profile==='mogrt-text'){
  const incoming=process.env.SK_TEST_MOGRT;
  assert.ok(incoming&&path.isAbsolute(incoming)&&/\.mogrt$/i.test(incoming),'SET_SK_TEST_MOGRT_TO_A_LOCAL_TEMPLATE_WITH_AN_EXPOSED_TEXT_FIELD');
  const dest=path.join(dir,run+'-template.mogrt');
  fs.copyFileSync(incoming,dest,fs.constants.COPYFILE_EXCL);
  const placement=await action('graphic','timeline.place',{sourcePath:dest,kind:'mogrt',start:4,duration:2,videoTrack:0,audioTrack:0});
  const nodeId=placement.items.find(r=>r.type==='video').nodeId;
  const list=await action('graphic-parameters','parameters.inspect',{nodeId});
  const candidates=[];
  for(const component of list.components)for(const property of component.properties){
   if(!property.animated&&(/text|caption|عنوان|نص/i.test(property.name)||typeof property.value==='string'&&property.value.includes('textEditValue')))
    candidates.push({componentIndex:component.index,propertyIndex:property.index});
  }
  record('text-fields',{nodeId,candidates});
  let chosen;
  for(const [i,candidate] of candidates.slice(0,8).entries()){
   try{
    const view=await action('read-text-'+i,'advanced.inspect',{mode:'text',nodeId,...candidate});
    if(view.uniform&&!view.animated){chosen=candidate;break;}
   }catch(err){if(!err.readRejected)throw err;}
  }
  if(!chosen||/^27\.0(?:\.|$)/.test((await tr.state('pr')).editorBuild||'')){
   const properties=await action('template-controls','control.properties',{nodeIds:[nodeId]});
   const candidates=(properties.items?.[0]?.template?.controls||[]).filter(v=>{
    if(v.animated||typeof v.value!=='string'||/font/i.test(v.name))return false;
    try{const parsed=JSON.parse(v.value);return typeof parsed.textEditValue==='string'&&parsed.capPropTextRunCount===1;}catch{return false;}
   });
   const source=candidates.length===1?candidates[0]:candidates.find(v=>/^source text$/i.test(v.name));
   if(!source){const err=Error('NO_UNIFORM_MOGRT_TEXT');err.readRejected=true;throw err;}
   const message='SK Test '+run;
   await action('cep-text','control.apply',{operations:[{kind:'template',nodeId,index:source.index,name:source.name,valueType:'text',expected:source.value,value:message}]});
   const saved=await action('cep-text-read','control.properties',{nodeIds:[nodeId]});
   const readback=saved.items[0].template.controls.find(v=>v.index===source.index&&v.name===source.name);
   assert.equal(JSON.parse(readback.value).textEditValue,message);
   record('legacy-template-verified',{typedUXP:false,verified:true});
   return;
  }
  const changed=await apply('typed-text',{mode:'text',nodeId,...chosen,text:'SK test '+run});
  assert.equal(changed.text,'SK test '+run);
 }else if(profile==='transcript-import'){
  const state=await action('transcript-read','advanced.inspect',{mode:'transcript',nodeId:c});
  assert.equal(state.hasTranscript,false);assert.equal(state.canImport,true);
  const speaker=crypto.randomUUID(),language='en-us';
  const data={language,speakers:[{id:speaker,name:'Fixture'}],segments:[{language,speaker,start:1,duration:0.5,
   words:[{text:'Fixture',start:1,duration:0.5,eos:true,confidence:1,tags:[],type:'word'}]}]};
  const sourcePath=path.join(dir,run+'-transcript.json');
  fs.writeFileSync(sourcePath,JSON.stringify(data),{flag:'wx'});
  const edit={mode:'transcript',nodeId:c};
  const review=await action('transcript-plan','advanced.preview',{edit,sourcePath});
  const after=await action('transcript-apply','advanced.apply',{edit,sourcePath,previewRevision:review.previewRevision});
  assert.equal(after.words[0].text,'Fixture');
 }else if(profile==='base'){
  const sw=await action('proxy','advanced.proxy-status');record('proxy-read',{enabled:sw.enabled});
  await action('multicam','advanced.inspect',{mode:'multicam',nodeId:c});
  await action('transcript','advanced.inspect',{mode:'transcript',nodeId:c,locale:'en-US'});
  await action('effects','advanced.inspect',{mode:'effects',nodeId:c});
  await action('roll-plan','advanced.preview',{edit:{mode:'roll',nodeIds:[l,c],frames:2}});
  await action('slide-plan','advanced.preview',{edit:{mode:'slide',nodeIds:[l,c,r],frames:-2}});
  await action('ripple-plan','advanced.preview',{edit:{mode:'ripple-trim',nodeId:c,frames:-2,edge:'end'}});
  await apply('rename',{mode:'clip',nodeId:c,name:'SK Checked'});
 }else if(profile==='link'){
  const nodeIds=[c,audio[1].nodeId];
  await apply('unlink',{mode:'unlink',nodeIds});await apply('link',{mode:'link',nodeIds});
 }else if(profile==='roll')await apply('roll',{mode:'roll',nodeIds:[l,c],frames:2});
 else if(profile==='slide')await apply('slide',{mode:'slide',nodeIds:[l,c,r],frames:2});
 else if(profile==='ripple-trim')await apply('ripple',{mode:'ripple-trim',nodeId:c,edge:'end',frames:-2});
 else if(profile==='close-gaps'){
  await action('last','batch.insert',{clips:[clip],destination:{kind:'seconds',seconds:4}});
  await apply('gap',{mode:'close-gaps',startTicks:ticks(90),endTicks:ticks(120)});
 }else if(profile==='nest'){
  await apply('nest',{mode:'nest',nodeIds:view.items.map(v=>v.nodeId),name:'SK Nested '+run});
 }else if(profile==='markers'){
  const m=await action('mark','markers.add',{name:'SK Reference',nodeId:c,startTicks:ticks(65),values:{comments:'Occurrence',markerType:'Chapter',durationTicks:ticks(3),colorIndex:3}});
  assert.equal(m.startTicks,ticks(35));
  const q={mode:'update',guid:m.guid,values:{markerType:'WebLink',url:'https://example.org/',frameTarget:'_blank',startTicks:ticks(39)}};
  const preview=await action('mark-plan','markers.preview-change',q);
  await action('mark-change','markers.change',{...q,previewRevision:preview.previewRevision});
 }else if(profile==='audio'||profile==='surround'){
  const sound=path.join(dir,run+'-'+profile+'.wav');
  execFileSync(ffmpeg,['-nostdin','-n','-loglevel','error','-f','lavfi','-i','anullsrc=r=48000:cl='+(profile==='audio'?'mono':'5.1'),'-t','3','-c:a','pcm_s16le',sound],{windowsHide:true,timeout:30000});
  await action('audio-only','batch.insert',{clips:[{sourcePath:sound,in:0,out:1}],destination:{kind:'seconds',seconds:4}});
 }else if(profile==='sequence'){
  const sequenceId=focus.sequenceId;
  const index=await action('index','library.index');
  target.expectedRevision=index.revision;
  const observed=await action('settings','library.inspect',{sequenceId});
  assert.equal(typeof observed.sequence.maximumBitDepth,'boolean');
  await action('update','library.update-settings',{sequenceId,settings:{maximumBitDepth:!observed.sequence.maximumBitDepth}});
  delete target.expectedRevision;
  await apply('rename-track',{mode:'track-name',type:'video',track:0,name:'SK V1'});
 }else if(profile==='proxy'){
  const {enabled}=await action('proxy','advanced.proxy-status');
  try{await action('switch','advanced.set-proxy',{expected:enabled,enabled:!enabled});}
  finally{
   const after=await transport('advanced',{action:'proxy-status',target:focus});
   if(after.enabled!==enabled)await action('restore','advanced.set-proxy',{expected:!enabled,enabled});
  }
 }else if(profile==='transitions'){
  for(const [k,transitionName] of ['Constant Gain','Exponential Fade'].entries()){
   const p={nodeId:audio[k].nodeId,adjacentNodeId:audio[k+1].nodeId,edge:'center',frames:6,transitionName};
   const preview=await action('fade'+k+'-plan','audio-transition.preview',p);
   await action('fade'+k,'audio-transition.add',{...p,previewRevision:preview.previewRevision});
  }
 }else if(profile==='effects'){
  const matches=await transport('effects',{action:'catalog',target:focus,mediaType:'video',query:'Gaussian'});
  const matchName=matches.items?.find(n=>/Gaussian Blur/i.test(n));
  assert.ok(matchName,'GAUSSIAN_BLUR_UNAVAILABLE');
  const clipInfo=(await transport('timeline',{target:focus})).items.find(v=>v.nodeId===l);
  await transport('effects',{target:focus,action:'add',operationId:operation('add-fx'),matchName,clip:{type:'video',track:0,index:0,expected:clipInfo}});
  const controls=await action('fx','advanced.inspect',{mode:'effects',nodeId:l});
  const recipe=path.join(dir,run+'-chain.json');
  await action('save-chain','advanced.save-chain',{nodeId:l,outputPath:recipe,indices:[controls.effects.length-1]});
  const edit={mode:'apply-chain',nodeId:c,allowMissingControls:true};
  const rev=await action('chain-plan','advanced.preview',{edit,sourcePath:recipe});
  await action('chain-apply','advanced.apply',{edit,sourcePath:recipe,previewRevision:rev.previewRevision});
 }
}
async function main(){
 await setup();
 for(const next of args){
  profile=next;
  if(target.sequenceId)validateOpen(await transport('project',{action:'status'}),projectPath,target.documentId,target.sequenceId);
  let outcome='passed';
  try{await runProfile();}
  catch(e){
   if(!e.readRejected)throw e;
   record('read-rejected',{code:e.message});outcome='read-rejected';process.exitCode=1;
  }
  const live=await transport('project',{action:'status'});
  validateOpen(live,projectPath,target.documentId,target.sequenceId);
  record('saved-active',{outcome,projectPath,sequenceId:target.sequenceId,documentId:target.documentId,savedHash:sha(projectPath)});
 }
}
main().catch(e=>{record('failed',{code:e.message,location:e.stack?.split('\n')[1]?.trim(),projectPath,sequenceId:target?.sequenceId});process.exitCode=1;}).finally(()=>tr.close());
