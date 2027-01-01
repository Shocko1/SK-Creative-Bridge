'use strict';
// Local analysis and import of small, fingerprinted references. Never evaluate file contents as code.
const fs=require('fs'),path=require('path'),crypto=require('crypto'),{execFile}=require('child_process');
const jobs=require('../../shared/workspace.cjs');
const delivery=require('../../Me/delivery.cjs');
const root=path.resolve(__dirname,'../../..');
const requireOk=(ok,reason)=>{if(!ok)throw Error(reason)};
function checkedPaths(config,box=root){
 const base=path.join(box,'The bridge','Ae');
 const py=path.resolve(box,config.cameraPython||'');
 requireOk(jobs.equal(py,path.join(base,'env','Scripts','python.exe'))&&fs.existsSync(py),'CAMERA_ENV_NOT_INSTALLED');
 return {py,base};
}
async function run(route,p){
 const tools=JSON.parse(fs.readFileSync(path.join(root,'Tools','tools.json'),'utf8').replace(/^\uFEFF/,''));
 const {py,base}=checkedPaths(tools);
 const camera=route==='camera-solve';
 requireOk(camera||route==='stabilize-2d','INVALID_SOLVER');
 requireOk(path.isAbsolute(p.sourcePath)&&fs.statSync(p.sourcePath).isFile(),'LOCAL_VIDEO_REQUIRED');
 requireOk(path.extname(p.outputPath).toLowerCase()==='.json'&&path.isAbsolute(p.outputPath)&&!fs.existsSync(p.outputPath),'NEW_JSON_OUTPUT_REQUIRED');
 const script=path.join(base,camera?'camera_track_solver.py':'stabilize_2d_affine.py');
 const args=['-I','-B','-X','utf8',script,p.sourcePath,'--output',p.outputPath];
 const opts={first:'--first',frameCount:'--frames',maxDrift:'--max-drift',
  ...(camera?{focalPx:'--focal-px',k1:'--k1',shutterAngle:'--shutter'}:{maxCrop:'--max-crop',smoothingSeconds:'--smoothing-seconds'})};
 for(const [key,option] of Object.entries(opts))if(p[key]!==undefined){
  requireOk(Number.isFinite(p[key]),'INVALID_SOLVER_VALUE');args.push(option,String(p[key]));
 }
 if(p.groundHint!==undefined){
  requireOk(camera&&p.surfaceIndex===undefined&&Array.isArray(p.groundHint)&&p.groundHint.length===2&&
   p.groundHint.every(v=>Number.isFinite(v)&&v>=0),'INVALID_GROUND_HINT');
  args.push('--ground-hint',...p.groundHint.map(String));
 }
 if(p.surfaceIndex!==undefined){
  requireOk(camera&&Number.isSafeInteger(p.surfaceIndex)&&p.surfaceIndex>=1,'INVALID_SURFACE_INDEX');
  args.push('--surface-index',String(p.surfaceIndex));
 }
 if(p.sources!==undefined||p.overlayTimes!==undefined){
  const times=p.overlayTimes,images=p.sources;
  requireOk(camera&&Array.isArray(times)&&times.length>=6&&times.length<=12&&times[0]===0&&
    times.every((n,i)=>Number.isFinite(n)&&(!i||n>times[i-1]))&&Array.isArray(images)&&images.length===2*times.length&&
    images.every(f=>typeof f==='string'&&path.isAbsolute(f)&&/\.png$/i.test(f)&&fs.lstatSync(f).isFile())&&
    new Set(images.map(f=>f.toLowerCase())).size===images.length,'PAIRED_OVERLAY_FRAMES_REQUIRED');
  args.push('--overlay-times',...times.map(String),'--overlay-frames',...images);
 }
 if(camera&&p.surfacesPath)args.push('--surfaces',p.surfacesPath);
 const env={...process.env,OPENBLAS_NUM_THREADS:'1',OMP_NUM_THREADS:'2'};
 const result=await new Promise((ok,no)=>execFile(py,args,{windowsHide:true,env,maxBuffer:1024*1024},(error,out,err)=>{
  if(error){
    const diagnostic=String(err||'').trim();
    const lost=diagnostic.match(/\bCUT_OR_TRACK_LOSS_AT_FRAME_\d{1,9}\b/);
    const message=diagnostic.split('\n').at(-1);
    no(Error(lost?lost[0]:/^[A-Z_0-9]{1,90}$/.test(message)?message:'MOTION_ANALYSIS_FAILED'));return;
  }
  try{ok(JSON.parse(out));}catch{no(Error('SOLVER_RESPONSE_INVALID'));}
 }));
 requireOk(result.status==='success'&&result.sha256===await delivery.sha(p.outputPath),'SOLVER_OUTPUT_MISMATCH');
 if(camera){
  const data=JSON.parse(fs.readFileSync(p.outputPath,'utf8'));
  result.pointCount=data.pointCloud?.length||0;
  result.surfaceCount=data.surfaces?.length||0;
  if(data.surfaceReference)result.surfaceReference=data.surfaceReference;
  if(data.selectedSurface)result.selectedSurface=data.selectedSurface;
  if(data.trackerOverlay)result.trackerOverlay={points:data.trackerOverlay.pointCount,reason:data.trackerOverlay.reason,
    counts:data.trackerOverlay.frames.map(v=>v.detected),method:data.trackerOverlay.method,
    exportedNativeCoordinates:false,sourceChecked:!!data.trackerOverlay.sourceCheck};
 }
 return {...result,outputPath:p.outputPath,solutionSha256:result.sha256,requiresReview:true};
}
async function prepare(input,author){
 const p=input,file=p.solutionPath;
 requireOk(typeof file==='string'&&path.isAbsolute(file)&&/\.json$/i.test(file)&&fs.lstatSync(file).isFile()&&
  fs.statSync(file).size<64*1024*1024,'MOTION_SOLUTION_REQUIRED');
 const bytes=fs.readFileSync(file);
 requireOk(crypto.createHash('sha256').update(bytes).digest('hex')===p.solutionSha256,'SOLUTION_CHANGED');
 const data=JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/,''));
 requireOk(data.sourcePath&&p.sourcePath&&jobs.equal(data.sourcePath,p.sourcePath)&&await delivery.sha(p.sourcePath)===data.sourceSha256,
  'TRACKED_MEDIA_CHANGED');
 const {width,height,fps,frameCount,duration,pixelAspect,mode,presentationTimes:times,quality,layer}=data;
 requireOk([width,height,frameCount].every(x=>Number.isInteger(x)&&x>0)&&Number.isFinite(fps)&&fps>=1&&fps<=120&&
  pixelAspect===1&&Array.isArray(times)&&times.length===frameCount&&times[0]===0&&times.every((v,i)=>Number.isFinite(v)&&
  (i===0||v>times[i-1]))&&Number.isFinite(duration)&&duration>times.at(-1)&&duration<=10800,'INVALID_SOLVER_TIMING');
 requireOk(quality&&Number.isFinite(quality.p95Px)&&quality.p95Px>=0&&quality.samples>0,'SOLVER_QUALITY_REQUIRED');
 requireOk(!data.needsUndistortedPlate,'UNDISTORTED_PLATE_REQUIRED');
 if(mode==='cornerPin'){
  requireOk(Number.isSafeInteger(p.layerId)&&p.layerId>0&&Number.isSafeInteger(p.settings?.plateLayerId)&&
    p.settings.plateLayerId>0&&p.settings.plateLayerId!==p.layerId,'SEPARATE_OVERLAY_AND_PLATE_REQUIRED');
  requireOk(data.depthVerified===false&&data.cornerOrder==='TL TR BR BL'&&data.holdoutUsedForFit===false&&
   Number.isFinite(data.thresholdPx)&&data.thresholdPx>0&&quality.p95Px<=data.thresholdPx&&
   quality.edge?.p95Px<=data.thresholdPx*1.2&&quality.worstFrameP90Px<=data.thresholdPx*2.5,'UNVERIFIED_CORNER_PIN');
  requireOk(Array.isArray(data.corners)&&data.corners.length===frameCount,'CORNER_FRAME_COUNT');
  const corners=data.corners.map(({at,corners:points},i)=>{
   requireOk(Number.isFinite(at)&&Math.abs(at-times[i])<1e-7&&Array.isArray(points)&&points.length===4&&
    points.every(pair=>Array.isArray(pair)&&pair.length===2&&pair.every(x=>Number.isFinite(x)&&Math.abs(x)<=1000000)),'INVALID_CORNER_PIN');
   for(let j=0;j<4;j++){
    const a=points[j],b=points[(j+1)%4],d=points[(j+2)%4];
    requireOk((b[0]-a[0])*(d[1]-b[1])-(b[1]-a[1])*(d[0]-b[0])>1,'FOLDED_CORNER_PIN');
   }
   return {at,points};
  });
  return {...p,solution:{width,height,fps,frameCount,duration,pixelAspect,mode,corners}};
 }
 requireOk(!p.settings?.plateLayerId,'UNEXPECTED_PLATE_LAYER');
 const camera=['translated','tripod'].includes(mode);
 requireOk(camera||mode==='similarity','NO_CAMERA_OR_CORRECTION_NEEDED');
 requireOk(layer?.kind===(camera?'camera':'null')&&layer.start===0&&Math.abs(layer.end-duration)<1e-6&&
  (!camera||layer.oneNode===true)&&layer.easing==='linear'&&Array.isArray(layer.animation?.position)&&
  layer.animation.position.length===frameCount&&layer.animation.position.every((k,i)=>Math.abs(k.at-times[i])<1e-7),'INVALID_MOTION_LAYER');
 if(camera)requireOk(data.holdoutUsedForFit===false&&data.shutterCheck?.maxDegrees<=.04&&quality.p95Px<=data.thresholdPx&&
   ['xRotation','yRotation','rotation'].every(k=>layer.animation[k]?.length>=frameCount)&&!p.layerId,'UNVERIFIED_CAMERA');
 else requireOk(quality.p95Px<=data.tolerancePx&&Number.isInteger(p.layerId)&&p.layerId>0,'STABILIZATION_LAYER_REQUIRED');
 const clean={kind:layer.kind,name:layer.name,start:0,end:duration,easing:'linear',position:layer.position,
  ...(camera?{oneNode:true,zoom:layer.zoom}:{}),animation:{}};
 for(const k of camera?['position','xRotation','yRotation','rotation']:['position','rotation','scale']){
  requireOk(Array.isArray(layer.animation[k]),'INVALID_MOTION_KEYS');
  clean.animation[k]=layer.animation[k].map(key=>({at:key.at,value:key.value}));
 }
 author.validateLayers([clean],duration);
 return {...p,solution:{width,height,fps,frameCount,duration,pixelAspect,mode,layer:clean}};
}
module.exports={checkedPaths,run,prepare};
