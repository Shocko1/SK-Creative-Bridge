'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const ae=require('../../Ae/author.cjs'),pr=require('../../Pr/src/timeline-items.cjs');
const plain=x=>JSON.parse(JSON.stringify(x));
const script=file=>fs.readFileSync(path.resolve(__dirname,'../..',file),'utf8');

// Load the real ExtendScript functions and adapt only native collections and time handles.
const collection=(rows,field='numItems')=>Object.assign(rows,{[field]:rows.length});
function premiere({speed=1,reversed=false,duration=.12,animatedOpacity=false,locked=false}={}){
 const info={nodeId:'clip',type:'video',track:0,start:20,end:20+duration,inPoint:5,outPoint:5+speed*duration,disabled:false};
 function field(displayName,value,sampler){
  const p={displayName,value,isTimeVarying:()=>!!sampler,getValue(){return p.value},setValue(v){p.value=v}};
  if(sampler)p.getValueAtTime=t=>sampler(t.seconds);
  return p;
 }
 function effect(matchName,properties){return {matchName,properties:collection(properties)}}
 const motion=effect('AE.ADBE Motion',[field('Position',null,t=>[t/10,.25]),field('Scale',72),field('Width',100),
  field('Uniform',true),field('Rotation',20),field('Anchor',[.3,.6]),...Array.from({length:5},(_,i)=>field('Default '+i,0))]);
 const opacity=effect('AE.ADBE Opacity',[field('Opacity',58,animatedOpacity?t=>t*10:null),field('Blend',14),field('Default',0)]);
 const blur=effect('AE.ADBE Gaussian Blur 2',[field('Blurriness',12)]);
 const clip={nodeId:'clip',name:'Clip',getSpeed:()=>speed,isSpeedReversed:()=>reversed,
  components:collection([motion,opacity,blur]),getLinkedItems:()=>collection([])};
 const sequence={timebase:'10160640000',sequenceID:'S',videoTracks:collection([{clips:collection([clip])}],'numTracks'),audioTracks:collection([],'numTracks')};
 const context=vm.createContext({Time:function(){},PrBridgeJSON:JSON,PrBridgeKeyframes:{snapshot:()=>({keys:[]})},
  PrBridgeHost:{target:()=>sequence,info:()=>plain(info),all:()=>[info]},app:{enableQE(){}},
  qe:{project:{getActiveSequence:()=>({getVideoTrackAt:()=>({isLocked:locked,numItems:0})})}}});
 for(const s of ['tracks','timeline-items'])vm.runInContext(script('Pr/host/'+s+'.jsx'),context);
 const api=context.PrBridgeTimelineItems;
 const payload={action:'preview-replace-video',target:{projectPath:path.join(__dirname,'Example.prproj'),sequenceId:'S'},replacementNodeId:'clip',carryPicture:true};
 const capture=(p=payload)=>plain(api.sourceForReplacement(p));
 const preview=()=>pr.execute({lock:()=>()=>{}},async(action,p)=>{assert.equal(action,'replacementSource');return capture(p)},payload);
 return {api,clip,motion,opacity,blur,payload,capture,preview};
}
test('Premiere preview carries changed controls while keeping static opacity and blend in Premiere',async()=>{
 const {capture,preview,blur,payload}=premiere();
 const state=capture();
 assert.deepEqual(state.source.components.map(c=>c.matchName),['AE.ADBE Motion','AE.ADBE Opacity']);
 assert.deepEqual(state.source.components[0].properties[0].value,[.5,.5]);
 assert.deepEqual(state.source.components[1].properties.map(p=>p.value),[58,14,0]);
 assert.equal(state.picture.components[0].properties[1].value,72);
 assert.deepEqual(state.picture.components[0].properties[0].samples.map(r=>r.at),[0,.04,.08]);
 assert.equal(state.picture.components[2].properties[0].value,12);
 assert.throws(()=>capture({...payload,carryPicture:false}),/REPLACEMENT_REQUIRES_DEFAULT_VIDEO_EFFECTS/);
 const initial=await preview();assert.equal(initial.status,'success');assert.deepEqual(initial.external,{opacity:58,blend:14});
 blur.properties[0].setValue(27);
 const changed=await preview();assert.equal(changed.timelineRevision,initial.timelineRevision);
 assert.notEqual(changed.controlRevision,initial.controlRevision);assert.notEqual(changed.previewRevision,initial.previewRevision);
});
test('reverse at double rate samples the last visible source frame first and normalizes animated opacity',()=>{
 const {capture}=premiere({speed:2,reversed:true,animatedOpacity:true});
 const state=capture();
 const frames=state.picture.components[1].properties[0].samples;
 assert.deepEqual(frames.map(f=>Math.round(f.value*10)),[516,508,500]);
 assert.equal(state.source.components[1].properties[0].value,100);
 assert.equal(state.source.components[1].properties[1].value,14);
});
test('missing, locked and oversized native controls fail before mutation',()=>{
 assert.throws(()=>premiere({locked:true}).capture(),/TRACK_LOCKED/);
 assert.throws(()=>premiere({duration:161}).capture(),/MOTION_SAMPLING_LIMIT/);
 const unsupported=premiere();unsupported.motion.properties[7].setValue(4);
 assert.throws(()=>unsupported.capture(),/UNSUPPORTED_MOTION_OR_BLEND_CONTROL/);
 const different=premiere();different.opacity.properties.numItems=1;
 assert.throws(()=>different.capture(),/MOTION_LAYOUT_CHANGED/);
});
test('restoring external blend changes defaults only and checks readback',()=>{
 const src=premiere(),target=premiere(),prior=src.capture().source;
 const [opacity,blend]=target.opacity.properties;
 opacity.setValue(100);blend.setValue(18);
 target.api.keepExternalBlend(target.clip,prior);
 assert.equal(opacity.getValue(),58);assert.equal(blend.getValue(),14);
 blend.setValue(77);assert.throws(()=>target.api.keepExternalBlend(target.clip,prior),/REPLACEMENT_PICTURE_CONTROLS_CHANGED/);
 blend.setValue(18);blend.setValue=()=>{};assert.throws(()=>target.api.keepExternalBlend(target.clip,prior),/REPLACEMENT_BLEND_NOT_RESTORED/);
});

function shot(){
 return {kind:'footage',sourcePath:__filename,start:2,end:4,sourceOffset:5,audioEnabled:false,position:[960,540],easing:'linear',
  sourceTimeMap:[{at:0,source:5},{at:.5,source:6},{at:1.25,source:6},{at:2,source:5}],
  anchorFraction:[{at:0,value:[.25,.5]},{at:1,value:[.65,.8]}],
  mappedEffects:[{matchName:'ADBE Gaussian Blur 2',controls:[{name:'Blurriness',frames:[{at:0,value:2},{at:1,value:12}]}]}],
  animation:{position:[{at:0,value:[320,180]},{at:1.5,value:[400,270]}],opacity:[{at:0,value:22},{at:1,value:89}]}};
}
function plan(layer){return {outputDir:__dirname,compName:'Transfer',fps:25,duration:6,width:1920,height:1080,transparent:true,layers:[layer]}}
function author(layer,flags={}){
 // Use generated authoring code, including its save/error gates. All disk and host calls here are simulated.
 const result={saves:0,undoDepth:0,properties:{},fx:[]};
 const props=result.properties;
 function property(name){
  const values=new Map(),styles=[];
  const prop={name,values,styles,isSpatial:name==='ADBE Anchor Point',get numKeys(){return values.size},
   setValue(x){this.value=x},setValueAtTime(t,x){values.set(t,x)},setValuesAtTimes(ts,vs){ts.forEach((t,i)=>values.set(t,vs[i]))},
   keyTime(i){return [...values.keys()].sort((a,b)=>a-b)[i-1]},removeKey(i){values.delete(this.keyTime(i))},
   valueAtTime(t){
    if(flags.rejectReadback&&name==='Blurriness')return -1;
    if(values.has(t))return values.get(t);
    if(name==='ADBE Time Remapping'){
     if(flags.rejectMidpoint)return -1;
     const ts=[...values.keys()].sort((a,b)=>a-b);
     const i=ts.findIndex(x=>x>t);
     if(i>0){
      const a=ts[i-1],b=ts[i];
      return values.get(a)+(values.get(b)-values.get(a))*(t-a)/(b-a);
     }
    }
    return this.value;
   },
   setInterpolationTypeAtKey(i,a,b){styles.push([i,a,b])},setSpatialAutoBezierAtKey(i,enabled){assert.equal(enabled,false)}};
  props[name]=prop;return prop;
 }
 const remap=property('ADBE Time Remapping');
 const transform={property:name=>props[name]||property(name)};
 const parade={canAddProperty:()=>!flags.missingEffect,addProperty(name){
  result.fx.push(name);return {property:i=>i===1?property(flags.mismatchedName?'Wrong control':'Blurriness'):null};
 }};
 const media={width:1280,height:720,duration:8,mainSource:{isStill:false}};
 const native=result.layer={source:media,id:12,hasAudio:true,hasVideo:true,canSetTimeRemapEnabled:!flags.remapDenied,
  set timeRemapEnabled(value){this.remapping=value;remap.setValuesAtTimes([this.startTime,this.startTime+media.duration],[0,media.duration]);},
  property:key=>({'ADBE Time Remapping':remap,'ADBE Transform Group':transform,'ADBE Effect Parade':parade})[key]};
 const comp={id:11,numLayers:1,name:'Transfer',frameDuration:1/25,layers:{add:()=>native,addSolid:()=>({remove(){}})},saveFrameToPng(){}};
 const context=vm.createContext({app:{project:{numItems:0,items:{addComp:()=>comp},importFile:()=>media,save(){result.saves++}},
  beginUndoGroup(){result.undoDepth++},endUndoGroup(){result.undoDepth--}},
  CameraLayer:function(){},File:function(name){this.fsName=name;this.open=()=>true;this.write=text=>{result.reply=JSON.parse(text)};this.close=()=>{}},
  ImportOptions:function(){this.canImportAs=()=>true},ImportAsType:{FOOTAGE:1},KeyframeInterpolationType:{LINEAR:'LINEAR'},
  PropertyValueType:{TwoD:'2D',ThreeD:'3D'}});
 const generated=ae.build(plan(layer),path.join(__dirname,'simulated-result.json'));
 vm.runInContext(generated,context);
 assert.equal(result.undoDepth,0);
 return result;
}
test('AE author writes local remap times, removes generated endpoint keys, uses footage dimensions for anchor and preserves effects',()=>{
 const {saves,reply,layer,properties:p,fx}=author(shot());
 assert.equal(reply.status,'success',reply.message);assert.equal(saves,1);
 assert.equal(layer.startTime,-3);assert.equal(layer.inPoint,2);assert.equal(layer.outPoint,4);
 assert.equal(layer.audioEnabled,false);assert.equal(layer.remapping,true);
 const map=p['ADBE Time Remapping'];
 assert.deepEqual([...map.values],[[2,5],[2.5,6],[3.25,6],[4,5]]);
 assert.equal(map.styles.length,4);assert.ok(map.styles.every(([,a,b])=>a==='LINEAR'&&b==='LINEAR'));
 assert.deepEqual(plain([...p['ADBE Anchor Point'].values]),[[2,[320,360]],[3,[832,576]]]);
 assert.deepEqual(plain([...p['ADBE Position'].values]),[[2,[320,180]],[3.5,[400,270]]]);
 assert.deepEqual([...p['ADBE Opacity'].values],[[2,22],[3,89]]);
 assert.deepEqual(fx,['ADBE Gaussian Blur 2']);assert.deepEqual([...p.Blurriness.values],[[2,2],[3,12]]);
});
test('AE refuses invalid remaps, missing plugins, incompatible controls and divergent effect values before saving',()=>{
 for(const [flags,code] of [[{remapDenied:true},'TIME_REMAP_UNAVAILABLE'],[{rejectMidpoint:true},'RETIME_SEGMENT_READBACK_MISMATCH'],[{missingEffect:true},'AE_EFFECT_NOT_INSTALLED'],
  [{mismatchedName:true},'AE_EFFECT_CONTROL_DIFFERS'],[{rejectReadback:true},'DL_PROPERTY_READBACK_MISMATCH'],[{shortSource:true},'RETIME_SOURCE_OUTSIDE_MEDIA']]){
  const input=shot();if(flags.shortSource)input.sourceTimeMap[1].source=9;
  const out=author(input,flags);assert.equal(out.saves,0);assert.equal(out.reply.status,'error');assert.ok(out.reply.message.startsWith(code),out.reply.message);
 }
});
test('AE plan refuses conflicting, unsupported and incomplete mapping data',()=>{
 for(const [field,value,pattern] of [
  ['sourceTimeMap',[{at:0,source:2}],/INCOMPLETE_TIME_MAP/],
  ['sourceTimeMap',[{at:0,source:2},{at:2,source:1},{at:2,source:6}],/INVALID_PICTURE_SAMPLE/],
  ['sourceTimeMap',[{at:0,source:2},{at:2,source:Infinity}],/INVALID_PICTURE_SAMPLE/],
  ['anchorFraction',[{at:.1,value:[1]}],/INVALID_PICTURE_SAMPLE/],
  ['mappedEffects',[{matchName:'Other vendor',controls:[]}],/INVALID_PICTURE_EFFECT/],
  ['mappedEffects',[{matchName:'ADBE Tint',controls:[{name:'Color',frames:[{at:0,value:'unsafe'}]}]}],/INVALID_PICTURE_SAMPLE/]
 ])assert.throws(()=>ae.validate(plan({...shot(),[field]:value})),pattern);
});
