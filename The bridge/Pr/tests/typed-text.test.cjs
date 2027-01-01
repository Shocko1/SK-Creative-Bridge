'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {execute,effectState}=require('../uxp/advanced.js');

function graphic({wrapped=false,transient=false,ignoreWrite=false,changed=false}={}){
 const log={text:'SK Label',writes:0,reads:0,timed:0};
 function item(){
  // The old handle echoes the local edit even if the host rejected the value.
  const generation=log.writes;
  let draft=log.text;
  const value={getText:()=>draft,isUniformStyling:()=>true,getFontSize:()=>36,
   setText(text){draft=text;return true;}};
  const prop={displayName:'Source Text',isTimeVarying:()=>false,
   getStartValue(){
    assert.equal(generation,log.writes,'reused stale handle');
    if(generation&&++log.reads===1&&transient)throw Error('Refreshing');
    return wrapped?{value}:value;
   },
   getValueAtTime(){log.timed++;throw Error('Unsupported');},
   createKeyframe(v){assert.equal(v,value);return {value:v};},
   createSetValueAction:key=>()=>{log.writes++;if(!ignoreWrite)log.text=key.value.getText();}
  };
  const fx={getMatchName:()=>changed&&generation?'Other':'AE.ADBE Capsule',getParam:i=>i===0&&prop};
  return {getStartTime:()=>({ticks:'0'}),getEndTime:()=>({ticks:'10'}),getInPoint:()=>({ticks:'0'}),getOutPoint:()=>({ticks:'10'}),
   getComponentChain:()=>({getComponentAtIndex:i=>i===2&&fx})};
 }
 const sequence={guid:'a1010bae-3000-4000-8000-000000000000',getVideoTrack:()=>({getTrackItems:()=>[item()]})};
 const project={guid:'b1010bae-3000-4000-8000-000000000000',path:'C:/fixture/test.prproj',getSequence:()=>sequence,
  getActiveSequence:()=>sequence,lockedAccess:fn=>fn(),executeTransaction(fn){fn({addAction:action=>action()});return true;}};
 const api={Project:{getProject:()=>project,getActiveProject:()=>project},Guid:{fromString:v=>v},Constants:{TrackItemType:{CLIP:1}}};
 const request={target:{projectPath:project.path,sequenceId:sequence.guid},
  clip:{type:'video',track:0,index:0,expected:{sourcePath:'',startTicks:'0',endTicks:'10',inPointTicks:'0',outPointTicks:'10'}},
  edit:{mode:'text',componentIndex:2,propertyIndex:0,text:'SK test'}};
 return {log,read:()=>execute(api,request),write:guard=>execute(api,{...request,guard,write:true})};
}
test('MogrtText reads raw and wrapped start values, reacquires the clip and retries only reads',async()=>{
 for(const wrapped of [false,true]){
  const sample=graphic({wrapped,transient:wrapped}),guard=await sample.read();
  assert.equal(guard.text,'SK Label');
  const after=await sample.write(guard);
  assert.equal(after.text,'SK test');
  assert.deepEqual(after,await sample.read());
  await assert.rejects(sample.write(guard),/TEXT_STYLING_OR_VALUE_CHANGED/);
  assert.equal(sample.log.writes,1);assert.equal(sample.log.timed,0);
 }
});
test('MogrtText rejects a different component and never repeats the transaction',async()=>{
 const sample=graphic({changed:true});
 await assert.rejects(sample.write(await sample.read()),/TEXT_PARAMETER_CHANGED/);
 assert.equal(sample.log.writes,1);assert.equal(sample.log.reads,0);
});
test('MogrtText cannot verify an edit using a detached copy when the host ignores it',async()=>{
 const sample=graphic({ignoreWrite:true});
 await assert.rejects(sample.write(await sample.read()),/TEXT_READBACK_FAILED/);
 assert.equal(sample.log.writes,1);assert.equal(sample.log.timed,0);
 assert.equal(sample.log.text,'SK Label');
});
test('effect inspection packs typed colors and leaves text and comments nonportable',async()=>{
 let timed=0;
 const values=[{red:1,green:0.5,blue:0,alpha:1},{value:{getText:()=>''}},{getComment:()=>''},{value:0}];
 const component={getMatchName:()=>'Effect',getDisplayName:()=>'Effect',getParamCount:()=>values.length,
  getParam:i=>({displayName:String(i),isTimeVarying:()=>false,getStartValue:()=>values[i],getValueAtTime:()=>{timed++;}})};
 const item={getComponentChain:()=>({getComponentCount:()=>1,getComponentAtIndex:()=>component}),getInPoint:()=>({ticks:'0'}),getOutPoint:()=>({ticks:'10'})};
 const sequence={guid:'a1010bae-3000-4000-8000-000000000000',getSettings:()=>({getVideoFrameRect:()=>({width:640,height:360}),
  getVideoFrameRate:()=>({value:30}),getAudioSampleRate:()=>({value:48000}),getVideoPixelAspectRatio:()=>1}),
  getVideoTrackCount:()=>1,getAudioTrackCount:()=>1,getCaptionTrackCount:()=>0,getZeroPoint:()=>({ticks:'0'}),getEndTime:()=>({ticks:'10'}),getTimebase:()=>1};
 const result=await effectState({},item,sequence),params=result.effects[0].parameters;
 assert.deepEqual(params[0].value,{rgba:[1,0.5,0,1]});assert.equal(params[1].unreadable,true);
 assert.equal(params[2].unreadable,true);assert.equal(params[3].value,0);assert.equal(timed,0);
});
