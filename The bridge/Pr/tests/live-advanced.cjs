'use strict';
// One disposable project per run. Never opens/closes other projects. Only explicit proxy profile toggles and restores the global switch.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process'),{createRequire}=require('node:module');
const [flag,installation,profile='base']=process.argv.slice(2);
if(flag!=='--run'||!['base','link','roll','slide','ripple-trim','close-gaps','nest','markers','audio','surround','sequence','effects','proxy','transitions'].includes(profile))throw Error('OPT_IN_WITH_INSTALL_AND_PROFILE');
const box=fs.realpathSync(installation),scratch=path.join(box,'One time use things');
const use=createRequire(path.join(box,'The bridge','shared','cli.cjs'));
const tr=use('./transport.cjs'),{invoke}=use('./bridge-client.cjs'),policy=use('./policy.cjs');
let dir,bound;
const record=(name,data={})=>{
 const row=JSON.stringify({name,time:new Date().toISOString(),...data});console.log(row);
 if(dir)fs.appendFileSync(path.join(dir,'evidence.ndjson'),row+'\n');
};
const transport=async(route,payload)=>{
 const r=await tr.request('pr','/'+route,payload,bound,150000);
 if(r.status!=='success'&&r.ok!==true)throw Error(r.code||r.status||'NATIVE_FAILED');
 return r;
};
async function main(){
 assert.equal(fs.realpathSync(scratch),scratch);assert.equal(scratch,policy.scratch);
 const host=await tr.state('pr');
 assert.ok(host.connected&&host.uxpReady,'CONNECTED_PREMIERE_WITH_UXP_REQUIRED');bound=host.sessionId;
 const before=await transport('project',{action:'status'});
 assert.ok(!before.projectPath&&!before.unsavedDocument,'PRESERVE_OPEN_DOCUMENT');
 const health=await transport('health');
 const ffmpeg=path.resolve(box,JSON.parse(fs.readFileSync(path.join(box,'Tools','tools.json'),'utf8').replace(/^\uFEFF/,'')).ffmpeg);
 dir=fs.mkdtempSync(path.join(scratch,'pr-advanced-'+profile+'-'));
 const projectPath=path.join(dir,'Fixture.prproj'),target={projectPath,sessionId:bound},operation=name=>path.basename(dir)+'-'+name;
 record('begin',{profile,projectPath,worker:health.uxpVersion});
 const source=path.join(dir,'fixture.mp4');
 execFileSync(ffmpeg,['-nostdin','-n','-loglevel','error','-f','lavfi','-i','testsrc2=size=640x360:rate=30:duration=6',
  '-f','lavfi','-i','sine=f=440:r=48000:d=6','-threads','2','-c:v','libx264','-preset','ultrafast','-pix_fmt','yuv420p','-c:a','aac','-ac','2',source],{windowsHide:true,timeout:60000});
 const action=async(label,key,input={})=>{
  const r=await invoke('execute',{operationId:operation(label),action:'pr.'+key,input,target,return:'details'});
  fs.appendFileSync(path.join(dir,'receipts.ndjson'),JSON.stringify({label,key,r})+'\n');
  record(label,{status:r.status,code:r.code||r.problem?.code,verified:r.result?.verified});
  if(r.status!=='success')throw Error(r.code||r.problem?.code||'BRIDGE_ERROR');
  return r.result;
 };
 const created=await action('create','project.create');
 target.documentId=created.documentId;
 target.expectedRevision=(await action('tree','project.tree')).revision;
 const bin=await action('bin','project.create-bin',{name:'SK Sources'});
 target.expectedRevision=(await action('read-bin','project.tree')).revision;
 await action('import','project.import-media',{sources:[source],binId:bin.item.id});
 delete target.expectedRevision;
 const seq=await action('sequence','sequence.create-empty',{name:'SK Advanced',sourcePath:source,binId:bin.item.id});
 target.sequenceId=seq.sequence.sequenceId;
 const focus={projectPath,sequenceId:target.sequenceId};
 const id=path.basename(dir);
 fs.writeFileSync(path.join(dir,'fixture.json'),JSON.stringify({projectPath,sequenceId:target.sequenceId,source,operationPrefix:id}),{flag:'wx'});
 record('active',focus);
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
 if(profile==='base'){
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
  await apply('nest',{mode:'nest',nodeIds:view.items.map(v=>v.nodeId),name:'SK Nested'});
 }else if(profile==='markers'){
  const m=await action('mark','markers.add',{name:'SK Reference',nodeId:c,startTicks:ticks(65),values:{comments:'Occurrence',markerType:'Chapter',durationTicks:ticks(3),colorIndex:3}});
  assert.equal(m.startTicks,ticks(35));
  const q={mode:'update',guid:m.guid,values:{markerType:'WebLink',url:'https://example.org/',frameTarget:'_blank',startTicks:ticks(39)}};
  const preview=await action('mark-plan','markers.preview-change',q);
  await action('mark-change','markers.change',{...q,previewRevision:preview.previewRevision});
 }else if(profile==='audio'||profile==='surround'){
  const sound=path.join(dir,'sound.wav');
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
  const recipe=path.join(dir,'chain.json');
  await action('save-chain','advanced.save-chain',{nodeId:l,outputPath:recipe,indices:[controls.effects.length-1]});
  const edit={mode:'apply-chain',nodeId:c,allowMissingControls:true};
  const rev=await action('chain-plan','advanced.preview',{edit,sourcePath:recipe});
  await action('chain-apply','advanced.apply',{edit,sourcePath:recipe,previewRevision:rev.previewRevision});
 }
 const final=await transport('project',{action:'status'});
 assert.equal(final.projectPath,projectPath);assert.notEqual(final.dirty,true);assert.equal(final.activeSequenceId,target.sequenceId);
 record('saved-active',{...focus,documentId:target.documentId});
}
main().catch(e=>{record('failed',{code:e.message,line:e.stack?.split('\n')[1]?.trim()});process.exitCode=1;});
