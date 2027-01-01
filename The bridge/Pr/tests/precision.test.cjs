'use strict';
const assert=require('node:assert/strict'),test=require('node:test');
const {slip,checkTransition,validate,verifyTimeline}=require('../src/precision.cjs');
const ticks=n=>String(BigInt(n)*254016000000n/60n);
const a={track:0,type:'video',nodeId:'A',sourcePath:'a.aep',disabled:false,startTicks:'0',endTicks:ticks(300),inPointTicks:ticks(60),outPointTicks:ticks(360)};
const b={...a,nodeId:'B',sourcePath:'b.mp4',startTicks:ticks(300),endTicks:ticks(600)};
const clips=[a,b,...[1,2,3].map(i=>({...a,sourcePath:'a.wav',type:'audio',nodeId:'A'+i,track:i-1}))];
const fixture={timebase:ticks(1),clip:a,locked:false,sourceLimit:ticks(420),marks:{speed:1,reversed:false,components:['Opacity']},next:b,
 baseline:JSON.stringify(clips),peers:clips.slice(2).map(info=>({info})),links:['A1','A2','A3']};
const common={operationId:'A',previewRevision:'a'.repeat(64),target:{projectPath:'a.prproj',sequenceId:'T'},nodeId:'A'};
test('a five-second shot can slip either way by an exact second without touching three audio members',()=>{
 for(const frames of [60,-60]){
  const p={...common,action:'slip-video',frames};validate(p);
  const r=slip(fixture,p);assert.equal(r.returnTicks,ticks(-frames));assert.equal(r.inTicks,ticks(60+frames));assert.equal(r.outTicks,ticks(360+frames));
  const post=structuredClone(fixture);
  post.clip.inPointTicks=r.inTicks;post.clip.outPointTicks=r.outTicks;
  post.baseline=JSON.stringify([post.clip,...clips.slice(1)]);
  verifyTimeline(fixture,post,p,r);
  post.links.pop();assert.throws(()=>verifyTimeline(fixture,post,p,r),/LINKS_CHANGED/);
 }
 for(const frames of [61,-61])assert.throws(()=>slip(fixture,{frames}),/HANDLES/);
 for(const x of [{transition:true},{locked:true},{marks:{speed:2}}])assert.throws(()=>slip({...fixture,...x},{frames:10}),/SLIP_REQUIRES/);
});
test('a centered transition checks both handles and the specific video cut, including disabled neighbors',()=>{
 const p={...common,action:'add-transition',edge:'end',cutTicks:a.endTicks,singleSided:false,alignment:.5,durationTicks:ticks(120),matchName:'Cross Dissolve',neighborNodeId:'B'};
 validate(p);checkTransition(fixture,p,{items:[]});
 for(const bad of [{durationTicks:ticks(122)},{durationTicks:ticks(61)},{cutTicks:ticks(290)},{neighborNodeId:'C'}]){
  assert.throws(()=>checkTransition(fixture,{...p,...bad},{items:[]}));
 }
 assert.throws(()=>checkTransition({...fixture,next:{...b,disabled:true}},p,{items:[]}),/NEIGHBOR/);
 assert.throws(()=>checkTransition(fixture,p,{items:[{startTicks:ticks(282),endTicks:ticks(318)}]}),/IDENTITY/);
});
test('keyframe range is half-open, validates ordered 601-key automation, and refuses duplicates or unknown values',()=>{
 const p={...common,componentIndex:0,propertyIndex:1,propertyName:'Level',expectedMatchName:'Volume',action:'set-keys',
  range:{startTicks:'0',endTicks:ticks(601)},keys:Array.from({length:601},(_,i)=>({ticks:ticks(i),value:i/601}))};
 validate(p);assert.throws(()=>validate({...p,keys:[...p.keys,{ticks:ticks(601),value:0}]}));
 assert.throws(()=>validate({...p,keys:[p.keys[0],p.keys[0]]}));
 assert.throws(()=>validate({...p,keys:[{ticks:'0',value:Infinity}]}));
});
