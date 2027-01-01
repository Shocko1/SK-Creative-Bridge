'use strict';
// Opt-in host checks. Never close/modify a pre-existing project and never replay an uncertain change.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),assert=require('node:assert/strict');
const tr=require('../../shared/transport.cjs');
const {context,text,plate}=require('./live-deep.cjs');
const hash=raw=>crypto.createHash('sha256').update(raw).digest('hex');
async function ffx(t){
 const hosts=require('../../shared/adobe-discovery.cjs');
 const selected=hosts.select(hosts.discover(),'ae'),dir=path.join(path.dirname(selected.path),'Presets');
 const files=fs.readdirSync(dir,{recursive:true}).filter(p=>path.basename(p)==='Fade In.ffx');
 assert.equal(files.length,1);
 const presetPath=path.join(dir,files[0]),presetSha256=hash(fs.readFileSync(presetPath));
 const compId=await t.comp('FFX changes'),[other,layerId]=await t.layers(compId,[
   {...text('A'),position:[130,180]},{...text('B'),position:[450,180]}]);
 const keys=async id=>(await t.call('property','inspectTree',{compId,layerId:id,depth:10,limit:500})).items.filter(k=>k.keyCount>0);
 assert.equal((await keys(other)).length,0);assert.equal((await keys(layerId)).length,0);
 const request={compId,layerId,presetPath,presetSha256,at:.5,settings:{detailLimit:100}};
 const before=await t.frame(compId,'before',.5);
 const result=await t.set('layer','applyPreset',request);
 assert.ok(result.timeRestored&&result.selectionRestored&&result.changes.keyChanges>=1);
 const rows=result.changes.rows.filter(d=>d.keysChanged&&d.after?.keys>0);
 t.note('ffx-delta',{presetSha256,rows,counts:{added:result.changes.added,modified:result.changes.modified,removed:result.changes.removed}});
 assert.ok(rows.length);
 assert.ok(rows.some(x=>x.after.keyframes?.length>=2));
 await t.reopen();
 const original=await keys(other),updated=await keys(layerId);
 assert.equal(original.length,0);assert.ok(updated.length>0);
 const after=await t.frame(compId,'after',.5);
 assert.notEqual(hash(after),hash(before));
 t.note('verified',{target:layerId,other,otherKeys:original.length,updatedKeys:updated.length,changed:rows.map(x=>x.path)});
}
async function selectors(t,kind){
 const compId=await t.comp('Text '+kind);
 const [layerId]=await t.layers(compId,[text('Motion test')]);
 const before=await t.frame(compId,'plain',.5);
 const use={wiggly:{type:'wiggly',basedOn:'characters',minimum:5,maximum:95,rate:2,seed:7},
  expression:{type:'expression',template:'alternate'},range:{type:'range',basedOn:'lines',units:'index',start:0,end:1,randomSeed:5}};
 const result=await t.set('text','addTextAnimator',{compId,layerId,name:'Controlled '+kind,values:{opacity:0},selector:use[kind]});
 assert.equal(result.selector.type,kind);
 const after=await t.frame(compId,'animated',.5);assert.notEqual(hash(before),hash(after));
 await t.reopen();const reopened=await t.frame(compId,'reopened',.5);
 assert.deepEqual(hash(after),hash(reopened));
 t.note('verified',{kind,selection:result.selector,rendered:hash(after),reopened:true});
}
async function rig(t){
 const compId=await t.comp('Camera anchor');
 const [child,layerId]=await t.layers(compId,[
  {kind:'rectangle',threeD:true,name:'World reference',size:[40,40],color:[1,1,1],start:0,end:4,position:[0,0,0]},
  {kind:'camera',oneNode:true,name:'Projection',position:[320,180,-600],zoom:600,start:0,end:4}]);
 const settings={origin:[310,172,0],xPoint:[410,172,0],planePoint:[310,272,0],attachLayerId:child,name:'Verified plane'};
 const result=await t.set('layer','cameraRig',{compId,layerId,settings});
 assert.ok(result.createdLayerId);
 await t.reopen(); const pixels=await t.frame(compId,'marker',.5);
 let sx=0,sy=0,total=0;
 for(let i=0;i<pixels.length;i+=4){
  const a=pixels[i+3];total+=a;sx+=(i/4%640+.5)*a;sy+=(Math.floor(i/2560)+.5)*a;
 }
 const delta=Math.hypot(sx/total-310,sy/total-172);
 t.note('projection',{origin:settings.origin,axes:result.axes,referenceCenter:[sx/total,sy/total],delta});
 assert.ok(delta<1&&total>255*800);
 t.note('verified',{camera:layerId,child,anchor:result.createdLayerId,deltaPixels:delta});
}
async function gradient(t,type){
 const compId=await t.comp('Editable '+type);
 const [layerId]=await t.layers(compId,[plate([.2,.25,.5])]);
 const probe=await t.set('shape','buildShape',{compId,layerId,settings:{name:'Adobe stops',items:[
  {kind:'ellipse',size:[60,60]},
  {kind:'gradientFill',type,start:[0,0],end:[20,0]},
  {kind:'gradientStroke',type,start:[0,0],end:[20,0],width:4}
 ]}});
 const props=probe.entries.filter(x=>x.channels).map(x=>x.channels);
 t.note('native-colors',{props});
 assert.ok(props.length===2&&props.every(k=>k.present&&k.tested));
 const settings={type,start:[160,180],end:[480,180],stops:[
   {at:0,color:[1,0,0]},{at:.5,color:[0,1,0]},{at:1,color:[0,0,1]}]};
 const a=await t.set('composition','addGradient',{compId,name:'Colors',settings});
 assert.ok(a.gradientCompId&&a.layerId&&a.controls.length===3);
 const raw=await t.frame(compId,'colors');
 const samples=[];
 function sample(x,y){
  const offset=(640*y+x)*4;
  return [...raw.subarray(offset,offset+4)];
 }
 for(const x of [160,240,320,400,480])samples.push(sample(x,180));
 t.note('color-evidence',{type,samples,auxiliary:sample(0,180),controls:a.controls});
 for(let i=0;i<3;i++){
  const rgb=samples[i*2];
  assert.ok(rgb[3]>248&&rgb[i]>241&&rgb[(i+1)%3]<14&&rgb[(i+2)%3]<14,'PRIMARY_STOP_MISMATCH');
 }
 for(let i=0;i<2;i++){
  const rgb=samples[i*2+1];
  assert.ok(rgb[i]>40&&rgb[i+1]>40&&Math.abs(rgb[i]-rgb[i+1])<15&&rgb[(i+2)%3]<14,'INTERPOLATION_MISMATCH');
 }
 assert.ok(sample(0,180)[type==='linear'?0:1]>241,'GRADIENT_GEOMETRY_MISMATCH');
 await t.reopen();assert.equal(hash(await t.frame(compId,'restored')),hash(raw));
 t.note('verified',{type,pixels:hash(raw),stops:settings.stops.length,editable:a.gradientCompId});
}
async function gradientMatte(t){
 const compId=await t.comp('Vector gradient matte');
 const [matteLayerId]=await t.layers(compId,[{...plate([1,1,1]),size:[256,144]}]);
 const settings={type:'linear',start:[192,180],end:[448,180],stops:[
  {at:0,color:[1,0,0]},{at:.25,color:[0,1,0]},{at:1,color:[0,0,1]}]};
 const {layerId}=await t.set('composition','addGradient',{compId,name:'Clipped gradient',settings});
 const initial=await t.frame(compId,'full');
 await t.set('layer','setTrackMatte',{compId,layerId,matteLayerId,matteType:'alpha'});
 const captured=await t.frame(compId,'clipped');
 const pixel=(buffer,x,y=180)=>Array.from(buffer.subarray((640*y+x)*4,(640*y+x)*4+4));
 const outside=pixel(captured,55),inside=pixel(captured,256),mix=pixel(captured,352);
 t.note('clipped-gradient',{initial:pixel(initial,55),outside,inside,mix,matteLayerId,layerId});
 assert.ok(pixel(initial,55)[0]>241&&outside[0]<14&&outside[1]<14&&outside[2]<14);
 assert.ok(inside[1]>241&&inside[0]<14&&inside[2]<14&&inside[3]>248);
 assert.ok(mix[1]>44&&Math.abs(mix[1]-mix[2])<15&&mix[0]<14);
 await t.reopen();assert.equal(hash(await t.frame(compId,'clippedrestored')),hash(captured));
 await t.set('layer','setTrackMatte',{compId,layerId,matteLayerId:null});
 assert.equal(hash(await t.frame(compId,'fullrestored')),hash(initial));
 t.note('verified',{matte:'vector',nonuniformStops:true,reopened:true,removed:true});
}
function cameraInput(t,planar=false){
 const sourcePath=path.join(t.dir,'calibration.mp4'),py=path.resolve(__dirname,'..','env','Scripts','python.exe');
 const spec=JSON.parse(require('node:child_process').execFileSync(py,['-I','-B',path.join(__dirname,'camera_fixture.py'),sourcePath,...(planar?['--planar']:[])],
  {windowsHide:true,encoding:'utf8',timeout:85000}));
 return {sourcePath,...spec};
}
async function cloud(t){
 const source=cameraInput(t),{sourcePath,frames,surface,zoom}=source;
 const outputPath=path.join(t.dir,'camera.json'),surfacesPath=path.join(t.dir,'planes.png');
 const result=await require('../src/motion.cjs').run('camera-solve',{sourcePath,outputPath,surfacesPath,focalPx:zoom,groundHint:surface});
 assert.ok(result.mode==='translated'&&result.pointCount>=90&&result.surfaceCount>=2&&result.selectedSurface.selection==='hint');
 assert.ok(fs.statSync(surfacesPath).size);
 t.note('points',{measured:result.pointCount,candidates:result.surfaceCount,selected:result.selectedSurface,holdoutP95Px:result.quality.p95Px});
 const compId=await t.comp('Local tracked anchor',frames/30);
 const actual=(await t.call('composition','composition',{compId})).composition;
 t.note('camera-timebase',{frames,expected:frames/30,actual:actual.duration,fps:actual.fps});
 assert.ok(Math.abs(actual.duration-frames/30)<.0001,'CAMERA_DURATION_MISMATCH');
 const [child]=await t.layers(compId,[{kind:'rectangle',threeD:true,name:'Point',size:[24,24],color:[1,1,1],
  start:0,end:actual.duration,position:[0,0,0]}]);
 const solved=await t.set('layer','applyMotionSolution',{compId,sourcePath,solutionPath:outputPath,solutionSha256:result.solutionSha256});
 const layerId=solved.createdLayerId;
 const target=await t.set('layer','cameraRig',{compId,layerId,settings:{...result.selectedSurface.settings,attachLayerId:child}});
 assert.ok(target.createdLayerId);await t.reopen();
 const errors=[];
 for(const n of [0,3,8,14,19,24,29,31]){
  const pixels=await t.frame(compId,'projection-'+n,n/30);
  let sx=0,sy=0,total=0;
  for(let i=0;i<pixels.length;i+=4){
   const a=pixels[i+3];total+=a;sx+=(i/4%640+.5)*a;sy+=(Math.floor(i/2560)+.5)*a;
  }
  assert.ok(total>240*255);
  const delta=Math.hypot(sx/total-(surface[0]+source.referenceMotionPxPerFrame*n),sy/total-surface[1]);
  t.note('projection',{n,x:sx/total,y:sy/total,delta});errors.push(delta);
 }
 assert.ok(Math.max(...errors)<1.5,'PROJECTION_MISMATCH');
 t.note('verified',{samples:errors.length,maxPx:Math.max(...errors),pointCount:result.pointCount,planes:result.surfaceCount});
}
async function tracker(t){
 const {sourcePath,frames}=cameraInput(t),items=await t.set('project','importMedia',{sources:[sourcePath]});
 const compId=await t.comp('Native tracker readback',frames/30);
 const {createdLayerId:layerId}=await t.set('layer','addItemLayer',{itemId:items.items[0].items[0].id,compId});
 await t.save();
 const inspection=async()=>{
   const result=await t.call('layer','cameraTrackStatus',{compId,layerId});
   t.note('native-probe',{tracking:result.tracking,properties:result.trackerChannels});return result;
 };
 try{
  await t.set('layer','trackCamera',{compId,layerId,timeoutSeconds:65});
 }catch(e){
  if(e.message==='AE_CAMERA_TRACK_NO_SOLVE_STATUS')await inspection();
  throw e;
 }
 const solved=await inspection();
 assert.ok(solved.tracking.state==='solved'&&solved.trackerChannels?.total>0);
 const request={compId,layerId};
 const capture=async group=>{
   const frames=[0,3,8,14,19,24,29,31].map(n=>({at:n/30,outputPath:path.join(t.dir,group+'-'+n+'.png')}));
   const result=await t.set('preview','preview',{compId,frames});assert.equal(result.frames.length,frames.length);
   return result.frames.map(v=>({at:v.at,file:v.outputPath,sha256:hash(fs.readFileSync(v.outputPath))}));
 };
 const preset=await t.call('layer','trackerOverlay',{...request,settings:{enabled:true},phase:'preview'});
 assert.equal(preset.diff.before,false);
 const clean=await capture('nativeclean');
 const changed=await t.set('layer','trackerOverlay',{...request,settings:{enabled:true}});
 t.note('native-overlay',changed);
 assert.equal(changed.enabled,true);
 let points;
 try{points=await capture('nativepoints');}
 finally{
  const reverted=await t.set('layer','trackerOverlay',{...request,settings:{enabled:false}});
  assert.equal(reverted.enabled,false);
 }
 const check=await t.frame(compId,'recheck',0);
 assert.ok(check.length&&hash(fs.readFileSync(path.join(t.dir,'recheck.png')))===clean[0].sha256);
 const count=points.filter((v,i)=>v.sha256!==clean[i].sha256).length;
 const evidence={clean,points,sourcePath,sourceSha256:hash(fs.readFileSync(sourcePath)),rendered:count,mode:changed.mode};
 fs.writeFileSync(path.join(t.dir,'overlay.json'),JSON.stringify(evidence),{flag:'wx'});
 t.note('overlay-evidence',{count,dir:t.dir});
 const local=await require('../src/motion.cjs').run('camera-solve',{sourcePath,outputPath:path.join(t.dir,'overlay-points.json'),
  focalPx:600,overlayTimes:clean.map(v=>v.at),sources:[...clean,...points].map(v=>v.file)});
 t.note('overlay-triangulated',{overlay:local.trackerOverlay,localPoints:local.pointCount});
 await t.reopen();
 const cleanCheck=await t.frame(compId,'clean-restored',0);
 assert.ok(cleanCheck.equals(check));
 const restored=await inspection();
 const enabled=await t.set('layer','trackerOverlay',{...request,settings:{enabled:true,probeSaved:true}});
 assert.equal(enabled.before,false);
 let again;
 try{again=await capture('restoredpoints');}
 finally{await t.set('layer','trackerOverlay',{...request,settings:{enabled:false}});}
 const exact=again.filter((v,i)=>v.sha256===points[i].sha256).length;
 t.note('after-reopen',{rendered:count,exact,trackerLabel:restored.tracking.state,estimate:local.trackerOverlay});
 assert.equal(exact,8,'SAVED_TRACK_POINTS_CHANGED');
 assert.equal(count,8,'POINTS_NOT_RENDERED');
 assert.ok(local.trackerOverlay?.points>50,'POINTS_NOT_ISOLATED');
 const solution=JSON.parse(fs.readFileSync(path.join(t.dir,'overlay-points.json'),'utf8'));
 const translation=solution.layer.animation.position.at(-1).value[0]-solution.layer.position[0];
 const errors=solution.trackerOverlay.points.map(p=>Math.abs(translation*6/p.referenceXYZ[2]-31*(1+Math.floor(p.pixel[1]/120)))).sort((a,b)=>a-b);
 const p95=errors[Math.floor(errors.length*.95)];
 t.note('marker-errors',{p95,max:errors.at(-1),count:errors.length});
 assert.ok(p95<1.5);
 t.note('verified',{averageError:solved.tracking.averageErrorPixels,channels:restored.trackerChannels.total,
   threeDValues:restored.trackerChannels.threeD.length,opaque:restored.trackerChannels.opaque,
   labelAfterReopen:restored.tracking.state,identicalOverlays:exact,pointsEstimated:errors.length,markerP95Px:p95});
}
async function warp(t,kind,openViewer=false){
 const box=path.resolve(__dirname,'../../..'),py=path.resolve(__dirname,'../env/Scripts/python.exe');
 const ff=path.resolve(box,JSON.parse(fs.readFileSync(path.join(box,'Tools','tools.json'),'utf8').replace(/^\uFEFF/,'')).ffmpeg);
 const {source}=JSON.parse(require('node:child_process').execFileSync(py,['-I','-B',path.join(__dirname,'measure_stabilization.py'),
  'generate',t.dir,kind,ff],{windowsHide:true,timeout:65000,encoding:'utf8'}));
 const imported=await t.set('project','importMedia',{sources:[source]});
 const compId=await t.comp('Stabilizer '+kind,2);
 const {createdLayerId:layerId}=await t.set('layer','addItemLayer',{itemId:imported.items[0].items[0].id,compId});
 await t.save();
 const ref={compId,layerId},sources=[],receipts={};
 const times=[0,5,9,14,22,26,31,37,46,51,54,59].map(n=>n/30);
 async function sample(stage){
  const frames=times.map((at,i)=>({at,outputPath:path.join(t.dir,stage+'-'+i+'.png')}));
  const row=await t.set('preview','preview',{compId,stabilizationLayerId:layerId,frames});
  assert.ok(row.operationId&&row.warp?.media&&row.warp.effect);
  receipts[stage]=row.operationId;
  t.note('warp-capture',{stage,warp:row.warp,id:row.operationId});
  if(stage!=='restored')sources.push(...frames.map(f=>f.outputPath));
  return row.warp;
 }
 const before=await sample('before');assert.equal(before.effect,'missing');
 if((await t.state()).dirty)await t.save();
 const start=await t.set('layer','stabilizeLayer',{...ref,openViewer,...(openViewer?{settings:{result:1,smoothness:25,method:2,framing:3}}:{})});
 assert.ok(start.operationId&&start.effectAdded===true);receipts.started=start.operationId;
 t.note('warp-start',{operationId:start.operationId});
 const seen=new Set();
 let clear=0,settled=false;
 // Do not save an in-progress banner. Observe actual post-effect frames, outside
 // the native command, and give the background analyzer time between probes.
 for(let n=0;n<9;n++){
   await new Promise(r=>setTimeout(r,n===0?14000:clear?3500:8500));
   const status=await t.call('layer','stabilizationStatus',ref),s=status.stabilization;
   if(!seen.has(s.nativeSignal)){
    t.note('native-signal',{signal:s.nativeSignal,controls:s.controls.map(x=>[x.id,x.label])});seen.add(s.nativeSignal);
   }
   const probe=await t.set('preview','preview',{compId,stabilizationLayerId:layerId,
     frames:[{at:times[4],outputPath:path.join(t.dir,'banner-'+n+'.png')}]});
   const signal=probe.warp.frameSignal;
   t.note('analysis-probe',{sample:n,signal,banners:probe.warp.banners});
   if(signal==='possible-warning'&&['black','break'].includes(kind)){settled=true;break;}
   clear=signal==='clear'&&s.nativeSignal!=='reported-busy'?clear+1:0;
   if(clear>=2){settled=true;break;}
 }
 if(!settled)throw Error('NATIVE_STATE_UNVERIFIED');
 const after=await sample('after');
 assert.notEqual(after.effect,'missing');
 if(after.frameSignal==='possible-warning'){
  // A failed effect is already disqualified. Check the actual samples before
  // saving and closing. A restart cannot turn a rejected render into a pass.
  const {stabilization:negative}=await t.call('layer','stabilizationStatus',
   {...ref,expectedFingerprint:after.effect,sources,settings:{times}});
  assert.equal(negative.outputEvidence.reason,'WARP_WARNING_BANNER');
  assert.ok(!negative.outputVerified&&!negative.analysisVerified&&!negative.outputEvidence.usable);
  assert.ok(['black','break'].includes(kind),'UNEXPECTED_STABILIZATION_WARNING');
  t.note('verified-rejection',{kind,verdict:negative.state,reason:negative.outputEvidence.reason,
    samples:times.length,warnings:negative.outputEvidence.banners.length,rendered:false,reopened:false});
  await new Promise(r=>setTimeout(r,5000));
  return;
 }
 await t.reopen();
 const restored=await sample('restored');
 assert.equal(restored.effect,after.effect);
 const args={...ref,expectedFingerprint:after.effect,sources,settings:{times,receipts}};
 fs.writeFileSync(path.join(t.dir,'observation.json'),JSON.stringify(args),{flag:'wx'});
 const {stabilization:s}=await t.call('layer','stabilizationStatus',args);
 t.note('warp-proof',{kind,completion:s.completion,measurement:s.outputEvidence});
 assert.equal(s.analysisVerified,false);
 assert.ok(s.completion.reopened&&s.completion.identicalFrames===times.length);
 if(kind==='shaky')assert.ok(s.state==='stabilized'&&s.outputVerified===true);
 else if(kind==='steady')assert.ok(s.state==='steady'&&s.outputVerified===true);
 else assert.ok(['insufficient-evidence','quality-rejected','reported-failure','warning'].includes(s.state)&&!s.outputVerified);
 t.note('verified',{kind,verdict:s.state,rendered:s.outputVerified,samples:times.length});
}
async function planar(t){
 const {sourcePath,frames,zoom}=cameraInput(t,true),outputPath=path.join(t.dir,'plane.json');
 const result=await require('../src/motion.cjs').run('camera-solve',{sourcePath,outputPath,focalPx:zoom});
 assert.equal(result.mode,'cornerPin');
 const shape=await t.comp('Overlay source');
 await t.layers(shape,[{...plate([1,0,0]),size:[28,28]}]);
 await t.frame(shape,'marker');
 const add=async source=>(await t.set('project','importMedia',{sources:[source]})).items[0].items[0].id;
 const bg=await add(sourcePath),fg=await add(path.join(t.dir,'marker.png'));
 const compId=await t.comp('Planar transfer',frames/30);
 const place=async itemId=>(await t.set('layer','addItemLayer',{itemId,compId})).createdLayerId;
 const plateLayerId=await place(bg),layerId=await place(fg);
 const answer=await t.set('layer','applyMotionSolution',{compId,layerId,settings:{plateLayerId},sourcePath,solutionPath:outputPath,
   solutionSha256:result.solutionSha256});
 assert.equal(answer.keys,frames*4);assert.equal(answer.depthVerified,false);
 await t.reopen();const errors=[];
 for(const n of [0,9,19,31]){
  const frame=await t.frame(compId,'projected-'+n,n/30);
  let sx=0,sy=0,sum=0;
  for(let i=0;i<frame.length;i+=4){
   const intensity=Math.max(0,frame[i]-Math.max(frame[i+1],frame[i+2])-30);
   sx+=intensity*(i/4%640+.5);sy+=intensity*(Math.floor(i/2560)+.5);sum+=intensity;
  }
  const error=Math.hypot(sx/sum-(320-3*n),sy/sum-180);errors.push(error);
  t.note('corner-pin-sample',{n,center:[sx/sum,sy/sum],error});
  assert.ok(sum>300*200&&error<1.5);
 }
 t.note('verified',{keys:answer.keys,samples:errors.length,maxPixels:Math.max(...errors)});
}
async function media(t){
 const {sourcePath,frames}=cameraInput(t),proxy=path.join(t.dir,'proxy.mp4'),box=path.resolve(__dirname,'../../..');
 const ff=path.resolve(box,JSON.parse(fs.readFileSync(path.join(box,'Tools/tools.json'),'utf8').replace(/^\uFEFF/,'')).ffmpeg);
 require('node:child_process').execFileSync(ff,['-v','error','-n','-nostdin','-i',sourcePath,'-vf','scale=320:180',
    '-an','-c:v','libx264','-threads','2','-preset','fast','-crf','20',proxy],{windowsHide:true,timeout:30000});
 const itemId=(await t.set('project','importMedia',{sources:[sourcePath]})).items[0].items[0].id;
 const compId=await t.comp('Replacement clip',frames/30);
 const {createdLayerId:layerId}=await t.set('layer','addItemLayer',{compId,itemId});
 const set=(mode,p={})=>t.set('project','manageFootage',{itemId,mode,...p});
 const attach=await set('attachProxy',{sourcePath:proxy,expectedSha256:hash(fs.readFileSync(proxy))});
 assert.equal(attach.after.proxyEnabled,true);
 for(const enabled of [false,true])assert.equal((await set('toggleProxy',{settings:{enabled}})).after.proxyEnabled,enabled);
 assert.equal((await set('clearProxy')).after.proxy,null);
 t.note('proxy-verified',{itemId,compId});
 await t.set('composition','nameTemplate',{compId,name:'Replace footage'});
 const r=await t.set('composition','addMediaControl',{compId,layerId,name:'Reference'});
 assert.equal(r.template.count,1);assert.equal(r.sourceItemId,itemId);
 await t.reopen();
 const check=await t.call('composition','mogrtInfo',{compId});
 assert.deepEqual(check.template.controls,['Reference']);
 const outputPath=path.join(t.dir,'Replace footage.mogrt');
 const out=await t.set('composition','exportTemplate',{compId,outputPath});
 assert.ok(out.archive.definition);
 t.note('verified',{proxyCleared:true,mediaControls:check.template.controls,mogrtBytes:out.archive.size});
}
const profiles={ffx,rig,cloud,tracker,media,planar,matte:gradientMatte,warp:t=>warp(t,'shaky'),warpview:t=>warp(t,'shaky',true),steady:t=>warp(t,'steady'),black:t=>warp(t,'black'),broken:t=>warp(t,'break'),linear:t=>gradient(t,'linear'),radial:t=>gradient(t,'radial'),range:t=>selectors(t,'range'),wiggly:t=>selectors(t,'wiggly'),expression:t=>selectors(t,'expression')};
async function main(profile){
 if(!Object.hasOwn(profiles,profile))throw Error('SELECT_QUALIFICATION_PROFILE');
 const t=context('verify-'+profile);
 try{
  await t.begin();await profiles[profile](t);await t.save();await t.close();t.note('complete',{profile});
 }catch(e){t.note('failed',{profile,code:e.message.slice(0,380)});throw e;}
}
if(require.main===module)main(process.argv[2]).catch(e=>{console.error(e.stack.split('\n').slice(0,6).join('\n'));process.exitCode=1;}).finally(tr.close);
