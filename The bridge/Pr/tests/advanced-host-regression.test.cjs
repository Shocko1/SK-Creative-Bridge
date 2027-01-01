'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const vm=require('node:vm'),path=require('node:path'),fs=require('node:fs');
const {execute,readText}=require('../uxp/advanced.js');
const scale=254016000000;
class Time{
 constructor(seconds=0){this.ticks=String(Math.round(seconds*scale));}
 get seconds(){return Number(this.ticks)/scale;}
}
const norm=value=>String(value).replace(/\\/g,'/').toLowerCase();
function host(module,context={}){
 const scope={Time,PrBridgeBase:{_normPath:norm},...context};
 vm.runInNewContext(fs.readFileSync(path.join(__dirname,'..','host',module+'.jsx'),'utf8'),scope);
 return scope;
}
function audioCase(shift=1,change={}){
 const {PrBridgeHost:bridge}=host('bridge');
 const sourcePath='C:/fixture/surround.wav',bounds={start:4,end:5,inPoint:0,outPoint:1};
 const before={nodeId:'x',sourcePath,...bounds,end:5-shift/30,outPoint:1-shift/30,...change};
 const clip={end:new Time(before.end),outPoint:new Time(before.outPoint)};
 const entry={type:'audio',clip,track:3};
 bridge.info=(native,track,type)=>{
  assert.equal(native,clip);assert.equal(track,3);assert.equal(type,'audio');
  return {...before,end:native.end.seconds,outPoint:native.outPoint.seconds};
 };
 return {clip,before,bridge,run:()=>bridge.verifyAudioOnly(entry,before,bounds,sourcePath,30)};
}
test('CEP corrects an isolated one-frame WAV truncation on the existing surround track',()=>{
 const {run,clip}=audioCase();
 const after=run();
 assert.equal(after.end,5);assert.equal(after.outPoint,1);
 assert.equal(clip.outPoint.ticks,String(scale));assert.equal(clip.end.ticks,String(5*scale));
 const original=audioCase(0);
 assert.equal(original.run(),original.before);
});
test('CEP refuses a different WAV, inconsistent end points, larger truncations and failed readback',()=>{
 for(const sample of [audioCase(1,{sourcePath:'D:/other.wav'}),audioCase(1,{start:4.01}),audioCase(1,{outPoint:1}),audioCase(2)]){
  const initial=sample.clip.end;
  assert.throws(sample.run,/AUDIO_SOURCE_OR_START_CHANGED|AUDIO_ONLY_TIMING_MISMATCH/);
  assert.equal(initial,sample.clip.end);
 }
 const sample=audioCase();
 sample.bridge.info=()=>({...sample.before,nodeId:'y'});
 assert.throws(sample.run,/AUDIO_SOURCE_CHANGED/);
});
function nestCase({partial=false,ambiguity=false,foreign=false}={}){
 const writes=[],child={sequenceID:'B',name:'Copy',projectItem:{nodeId:'child'},end:String(scale)};
 const parent={sequenceID:'A',name:'Source',end:String(scale),getInPointAsTime:()=>new Time(-1),getOutPointAsTime:()=>new Time(-1),
  setInPoint:()=>assert.fail('source In touched'),setOutPoint:()=>assert.fail('source Out touched'),
  createSubsequence:()=>assert.fail('cannot restore cleared marks'),
  clone(){
   sequences.push(child);
   if(ambiguity)sequences.push({...child,sequenceID:'C'});
   sequences.numSequences=sequences.length;
   return true;
  },
  overwriteClip:(item,when,v,a)=>{writes.push([item.nodeId,when.ticks,v,a]);return true;}
 };
 const sequences=Object.assign([parent],{numSequences:1});
 const app={project:{activeSequence:parent,sequences}};
 const rows=['video','audio'].map(type=>({type,nodeId:type,track:0,sourcePath:'test.mp4',inPointTicks:'0',outPointTicks:String(scale),start:0,end:1}));
 const PrBridgeHost={target:()=>parent,all:s=>s===child&&foreign?rows.map(row=>({...row,sourcePath:'other.mp4'})):rows};
 const {PrBridgeAdvanced:advanced}=host('advanced',{app,PrBridgeHost,PrBridgeTracks:{same:()=>true}});
 advanced.state=()=>({});
 const work={mode:'nest',startTicks:partial?'1':'0',endTicks:String(scale),durationTicks:String(scale),nodeIds:['video','audio'],name:'Nested'};
 return {run:()=>advanced.sequence({work,target:{},expected:{}}),writes,sequences};
}
test('CEP nests a full unmarked sequence without setting or clearing any original marks',()=>{
 const {run,writes,sequences}=nestCase(),result=run();
 assert.equal(result.verifiedChildClips,2);assert.equal(result.nestedId,'B');assert.equal(result.name,'Nested');
 assert.equal(sequences[0].name,'Source');assert.equal(sequences[1].name,'Nested');
 assert.deepEqual(writes,[['child','0',0,0]]);
});
test('CEP will not overwrite the original with a partial, ambiguous or wrong nest',()=>{
 const partial=nestCase({partial:true}),two=nestCase({ambiguity:true}),foreign=nestCase({foreign:true});
 assert.throws(partial.run,/SET_SEQUENCE_MARKS_BEFORE_NEST/);assert.equal(partial.sequences.length,1);
 assert.throws(two.run,/AMBIGUOUS_SEQUENCE_CLONE/);assert.throws(foreign.run,/NEST_CONTENT_UNVERIFIED/);
 for(const sample of [partial,two,foreign])assert.equal(sample.writes.length,0);
});
test('UXP reads mixed graphics text without invoking unsupported style getters',async()=>{
 const forbid=()=>assert.fail('mixed styles cannot be queried');
 const state=await readText({getText:()=>'Mixed',isUniformStyling:()=>false,getFontName:forbid,getFontSize:forbid,getFauxBold:forbid,getFauxItalic:forbid});
 assert.equal(state.uniform,false);assert.equal(state.text,'Mixed');
 for(const key of ['fontName','fontSize','italic','bold'])assert.equal(state[key],null);
});
function effectsCase(desired=37){
 const sourcePath='C:/fixture/test.mp4',projectPath='C:/fixture/test.prproj';
 const matchName='AE.ADBE Gaussian Blur 2',name='Gaussian Blur (Legacy)',control='Blurriness';
 const mounted=[],transactions=[];
 const chain={getComponentCount:()=>mounted.length,getComponentAtIndex:index=>mounted[index],
  createAppendComponentAction(filter){
   assert.deepEqual(filter,{id:matchName});
   return ()=>{
    let amount=25;
    const parameter={displayName:control,isTimeVarying:()=>false,getValueAtTime:()=>({value:amount}),
     createKeyframe:value=>({value}),createSetValueAction:key=>()=>{amount=key.value;}};
    mounted.push({getMatchName:()=>matchName,getDisplayName:()=>name,getParamCount:()=>1,getParam:()=>parameter});
   };
  }};
 const item={getComponentChain:()=>chain,getProjectItem:()=>({getMediaFilePath:()=>sourcePath}),getStartTime:()=>new Time(0),
  getEndTime:()=>new Time(1),getInPoint:()=>new Time(1),getOutPoint:()=>new Time(2)};
 const sequence={guid:'a1010bae-3000-4000-8000-000000000000',name:'Test',getVideoTrack:()=>({getTrackItems:()=>[item]}),
  getSettings:()=>({getVideoFrameRect:()=>({width:640,height:360}),getVideoFrameRate:()=>({value:30}),getAudioSampleRate:()=>({value:48000}),getVideoPixelAspectRatio:()=>1}),
  getVideoTrackCount:()=>1,getAudioTrackCount:()=>1,getCaptionTrackCount:()=>0,getZeroPoint:()=>new Time(0),getEndTime:()=>new Time(1),getTimebase:()=>scale/30};
 const project={guid:'b1010bae-3000-4000-8000-000000000000',path:projectPath,getSequence:()=>sequence,getActiveSequence:()=>sequence,lockedAccess:fn=>fn(),
  executeTransaction(fn,label){transactions.push(label);fn({addAction:action=>action()});return true;}};
 const api={Project:{getProject:()=>project,getActiveProject:()=>project},Guid:{fromString:s=>s},Constants:{TrackItemType:{CLIP:1}},
  ClipProjectItem:{cast:v=>v},VideoFilterFactory:{createComponent:id=>({id})}};
 const request={target:{projectPath,sequenceId:sequence.guid},edit:{mode:'apply-chain'},
  clip:{type:'video',track:0,index:0,expected:{sourcePath,start:0,end:1,inPoint:1,outPoint:2}},
  data:{format:'sk-effects-v1',type:'video',effects:[{matchName,name,index:2,intrinsic:false,
   parameters:[{index:0,name:control,units:null,animated:false,value:desired}]}]}};
 return {transactions,mounted,request,read:()=>execute(api,request),write:guard=>execute(api,{...request,guard,write:true})};
}
test('UXP appends opaque factory handles before querying or changing effect parameters',async()=>{
 const sample=effectsCase(),guard=await sample.read();
 assert.equal(guard.effects.length,0);
 const after=await sample.write(guard);
 assert.deepEqual(sample.transactions,['SK Append Effect Chain','SK Edit Effect Chain']);
 assert.equal(after.effects[0].parameters[0].value,37);
 await assert.rejects(sample.write(guard),/EFFECTS_CHANGED/);
 assert.equal(sample.mounted.length,1);
});
test('UXP skips a no-op control transaction and rechecks the planned effect identity',async()=>{
 const sample=effectsCase(25);await sample.write(await sample.read());
 assert.deepEqual(sample.transactions,['SK Append Effect Chain']);
 const wrong=effectsCase();wrong.request.data.effects[0].parameters[0].name='Other';
 await assert.rejects(wrong.write(await wrong.read()),/EFFECT_PARAMETER_CHANGED/);
 assert.deepEqual(wrong.transactions,['SK Append Effect Chain']);
});
