'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path'),fs=require('node:fs'),os=require('node:os'),crypto=require('node:crypto');
const motion=require('../src/motion.cjs'),author=require('../author.cjs');
const {getAction}=require('../src/commands.cjs');
function sandbox(t){
 const temp=fs.mkdtempSync(path.join(os.tmpdir(),'sk-camera-'));
 t.after(()=>{assert.equal(path.dirname(temp),os.tmpdir());assert.match(path.basename(temp),/^sk-camera-/);fs.rmSync(temp,{recursive:true,force:true});});
 return temp;
}
const digest=f=>crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
test('camera executable is inside AE and cannot fall back to OCR',t=>{
 const temp=sandbox(t),cameraPython='The bridge/Ae/env/Scripts/python.exe',cfg={cameraPython,ocrPython:null};
 const f=path.join(temp,cameraPython);fs.mkdirSync(path.dirname(f),{recursive:true});fs.writeFileSync(f,'');
 assert.equal(motion.checkedPaths(cfg,temp).py,f);
 assert.throws(()=>motion.checkedPaths({cameraPython:'Tools/In use/OCR/Scripts/python.exe',ocrPython:f},temp),/CAMERA_ENV_NOT_INSTALLED/);
 fs.unlinkSync(f);
 assert.throws(()=>motion.checkedPaths(cfg,temp),/CAMERA_ENV_NOT_INSTALLED/);
 const request={action:'trackCamera',projectPath:path.join(temp,'cut.aep'),compId:1,layerId:2,operationId:'one'};
 assert.equal(getAction('/layer',request,author),'trackCamera');
});
test('one node motion validates signed file contents and shot identity before authoring',async t=>{
 const temp=sandbox(t),sourcePath=path.join(temp,'original.mp4'),solutionPath=path.join(temp,'solution.json');
 fs.writeFileSync(sourcePath,'original');
 const presentationTimes=[0,0.033,0.067],position=[320,180,-580];
 const scalar=presentationTimes.map(at=>({at,value:at}));
 const layer={kind:'camera',name:'Test',oneNode:true,position,zoom:580,easing:'linear',start:0,end:.1,
  animation:{position:presentationTimes.map(at=>({at,value:position})),xRotation:scalar,yRotation:scalar,rotation:scalar}};
 const solution={frameCount:3,width:640,height:360,fps:30,pixelAspect:1,mode:'tripod',sourcePath,sourceSha256:digest(sourcePath),
  presentationTimes,quality:{p95Px:.4,samples:20},shutterCheck:{maxDegrees:.01},thresholdPx:2,duration:.1,holdoutUsedForFit:false,layer};
 const p=()=>{fs.writeFileSync(solutionPath,JSON.stringify(solution));return {sourcePath,solutionPath,solutionSha256:digest(solutionPath)};};
 const request=p();
 assert.deepEqual((await motion.prepare(request,author)).solution.layer,layer);
 fs.appendFileSync(solutionPath,' ');await assert.rejects(motion.prepare(request,author),/SOLUTION_CHANGED/);
 solution.quality.p95Px=10;await assert.rejects(motion.prepare(p(),author),/UNVERIFIED_CAMERA/);solution.quality.p95Px=.4;
 fs.appendFileSync(sourcePath,'replaced');await assert.rejects(motion.prepare(p(),author),/TRACKED_MEDIA_CHANGED/);
});
test('layer type contracts reject ambiguous orientation and malformed presets before a write',t=>{
 const temp=sandbox(t),light={kind:'light',lightType:'AMBIENT',position:[0,0,0],start:0,end:1};
 author.validateLayers([light,{kind:'boxText',text:'RTL',size:[300,80],start:0,end:1,position:[0,0]}],1);
 assert.throws(()=>author.validateLayers([{...light,lightType:'NO'}],1),/LIGHT_TYPE/);
 assert.throws(()=>author.validateLayers([{kind:'camera',oneNode:true,position:[0,0,0],pointOfInterest:[0,0,0],start:0,end:1}],1),/CAMERA_ORIENTATION/);
 const presetPath=path.join(temp,'unsafe.ffx');fs.writeFileSync(presetPath,'only a test file, no preset');
 const p={action:'applyPreset',projectPath:path.join(temp,'demo.aep'),presetPath,at:0,presetSha256:digest(presetPath),
  expectedRevision:2,operationId:'one',compId:2,layerId:4};
 assert.throws(()=>getAction('/layer',p,author),/FFX_HEADER/);
 fs.writeFileSync(presetPath,'RIFX....FaFXvalid');assert.throws(()=>getAction('/layer',p,author),/DIGEST/);
});
