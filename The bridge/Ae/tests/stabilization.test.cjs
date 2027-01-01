'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path'),fs=require('node:fs'),vm=require('node:vm');
const cmd=require('../src/commands.cjs'),author=require('../author.cjs');
const {watchStep,attachedBlock}=require('../../shared/quiet-boundary.cjs');
const projectPath=path.resolve('native test.aep');
const input={action:'stabilizeLayer',projectPath,compId:8,layerId:12,expectedRevision:76,operationId:'warp-only'};
test('stabilization needs a pinned target, a revision, and a write ID',()=>{
 const check=x=>cmd.getAction('/layer',{...input,...x},author);
 assert.equal(check({}),'stabilizeLayer');
 for(const [x,code] of [[{compId:0},/COMPOSITION/],[{layerId:undefined},/LAYER/],[{expectedRevision:null},/REVISION/],
  [{operationId:''},/OPERATION/],[{openViewer:'true'},/VIEWER/]])assert.throws(()=>check(x),code);
 assert.equal(check({expectedRevision:undefined,operationId:undefined,phase:'preview'}),'stabilizeLayer');
 assert.equal(check({expectedRevision:undefined,operationId:undefined,action:'stabilizationStatus'}),'stabilizationStatus');
 assert.ok(cmd.writes.has('stabilizeLayer'));assert.ok(!cmd.writes.has('stabilizationStatus'));
 const d={app:'ae',route:'/layer',access:'edit',verb:'stabilizeLayer'};
 assert.ok(watchStep(d));assert.ok(attachedBlock(d));
});
test('editable corrections accept neutral padded Z only on a plain 2D layer',()=>{
 const api={moduleCount:0,actions:{}},box={File:class{constructor(p){this.fsName=p}},skMotionProperty:(l,key)=>l.values[key]};
 box.$={global:{SK_AE:api}};
 vm.runInNewContext(fs.readFileSync(path.resolve(__dirname,'../host/controls.jsx'),'utf8'),box);
 const s={width:640,height:360,frameRate:30,duration:2,pixelAspect:1,frameDuration:1/30,fps:30,layer:{name:'test'}};
 for(const [z,scale,keys,split,ok] of [[0,100,0,false,true],[3,100,0,false,false],[0,99,0,false,false],[0,100,1,false,false],[0,100,0,true,false]]){
  const layer={width:640,height:360,stretch:100,inPoint:0,outPoint:2,startTime:0,source:{file:{fsName:'clip.mov'}},
   values:{position:{value:[320,180,z],isSeparationLeader:true,dimensionsSeparated:split},anchor:{value:[320,180,0]},
     scale:{value:[100,100,scale]},rotation:{value:0,numKeys:keys}}};
  const run=()=>api.actions.applyMotionSolution({layer,comp:s,input:{solution:s,sourcePath:'clip.mov'},encode:JSON.stringify,change:()=>true});
  if(ok)assert.equal(run(),true);else assert.throws(run,/TRANSFORM_CHANGED/);
 }
});
test('stabilizer binding invalidates when media, bounds, upstream or controls change',()=>{
 const {fingerprint}=require('../src/stabilization.cjs');
 const d={target:{enabled:true,warpEnabled:true,effectsActive:true,otherEffects:[],rate:30,inPoint:0,outPoint:2,transform:[]},
   effectIndex:1,controls:[{id:'0020',value:25}]};
 const file={sha256:'7'.repeat(64)},ref=fingerprint(d,file);
 assert.match(ref,/^[a-f0-9]{64}$/);
 for(const patch of [{rate:24},{outPoint:1.5},{start:.25},{otherEffects:['blur']},{parentId:5},{transform:[['scale',[90,90],0,false]]}])
   assert.notEqual(fingerprint({...d,target:{...d.target,...patch}},file),ref);
 assert.notEqual(fingerprint(d,{sha256:'8'.repeat(64)}),ref);
 assert.notEqual(fingerprint({...d,controls:[{id:'0020',value:50}]},file),ref);
});
test('native settings are finite named choices, observation accepts a verified digest only',()=>{
 const check=x=>cmd.getAction('/layer',{...input,...x},author);
 assert.ok(check({settings:{method:2,framing:3,result:1,smoothness:25}}));
 for(const settings of [{method:5},{smoothness:NaN},{other:100},{framing:0},{result:2,smoothness:20}])assert.throws(()=>check({settings}));
 assert.throws(()=>check({action:'stabilizationStatus',expectedFingerprint:'x'}),/FINGERPRINT/);
});
function setup(){
 const host=fs.readFileSync(path.resolve(__dirname,'../src/host.jsx'),'utf8');
 class AVLayer{}class CompItem{}class FootageItem{}class File{constructor(p){this.fsName=p;this.exists=true}}
 const source=Object.assign(new FootageItem(),{id:7,file:new File('shot.mp4'),frameRate:30,duration:2,pixelAspect:1,mainSource:{isStill:false}});
 const group={numProperties:0,property(k){return this.warp},canAddProperty(){return true},addProperty(matchName){
   this.numProperties++;return this.warp={enabled:true,matchName,propertyIndex:1,numProperties:0}
 }};
 const layer=Object.assign(new AVLayer(),{source,id:12,enabled:true,effectsActive:true,hasVideo:true,width:640,height:360,
  stretch:100,startTime:0,inPoint:0,outPoint:2,property:k=>k==='ADBE Effect Parade'?group:{numProperties:0}});
 let views=0;
 const comp=Object.assign(new CompItem(),{id:8,layer:()=>layer,numLayers:1,width:640,height:360,frameRate:30,duration:2,
   pixelAspect:1,frameDuration:1/30,openInViewer(){views++}});
 const project={file:new File(projectPath),itemByID:()=>comp,revision:76,dirty:false};
 const app={project,beginUndoGroup(){},endUndoGroup(){},version:'27'};
 const hostFn=vm.runInNewContext(host+'\nskAfterEffectsHost',{app,AVLayer,CompItem,FootageItem,File});
 return {group,project,layer,source,views:()=>views,call:(act='stabilizeLayer',p={})=>JSON.parse(hostFn(act,{...input,action:act,...p}))};
}
test('preview, add, observation and duplicate rejection never imply native completion',()=>{
 const t=setup();
 assert.ok(t.call('stabilizeLayer',{phase:'preview'}).result.preview);
 assert.equal(t.group.numProperties,0);
 const r=t.call();
 assert.ok(r.result.effectAdded);assert.equal(r.result.stabilization.analysisVerified,false);assert.equal(t.views(),0);
 assert.equal(t.call('stabilizationStatus').result.stabilization.state,'unverified');
 assert.equal(t.call().code,'STABILIZER_ALREADY_PRESENT');
 assert.equal(t.group.numProperties,1);
 assert.equal(t.call('addEffect',{matchName:'ADBE SubspaceStabilizer'}).code,'INTERACTIVE_ANALYSIS_EFFECT_UNSUPPORTED');
});
test('invalid footage or unsaved changes never add an effect or open a viewer',()=>{
 for(const tweak of [t=>t.source.useProxy=true,t=>t.layer.outPoint=.08,t=>t.layer.parent={},t=>t.source.mainSource.isStill=true,
     t=>t.project.dirty=true,t=>t.group.numProperties=1,t=>t.layer.width=720]){
  const t=setup();tweak(t);assert.equal(t.call('stabilizeLayer',{openViewer:true}).status,'error');
  assert.equal(t.views(),0);assert.equal(t.group.warp,undefined);
 }
});
