'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {plan,verify,verifyQE}=require('../src/clip-speed.cjs'),{changeSpeed}=require('../uxp/advanced.js');
const {valid,preflight}=require('../src/advanced.cjs');
const t=frames=>String(8467200000n*BigInt(frames));
const video={nodeId:'v',type:'video',track:0,master:'clip',links:['a'],startTicks:t(30),endTicks:t(60),inPointTicks:t(60),outPointTicks:t(90),speed:1,reversed:false};
const audio={...video,nodeId:'a',type:'audio',links:['v']};
const snapshot=()=>({timebase:t(1),items:[structuredClone(video),structuredClone(audio),{...video,nodeId:'other',startTicks:t(60),endTicks:t(90),links:[]}],markers:[],tracks:[]});
const edit=valid({mode:'speed',nodeId:'v',rate:2,reversed:false});
test('QE validates both raw rates and original identity at nonzero offsets, without mutating snapshots',()=>{
 const before=snapshot();before.items.pop();
 for(const row of before.items)Object.assign(row,{inPointTicks:'0',outPointTicks:t(30),limit:t(30)});
 for(const [rate,reversed] of [[0.1,false],[10,true],[2,true],[1.5,false]]){
  const work=plan(before,{...edit,rate,reversed}),after=structuredClone(before);
  for(const row of after.items)Object.assign(row,{speed:rate,reversed,endTicks:work.endTicks,outPointTicks:work.durationTicks});
  const input=structuredClone(after);verifyQE(before,after,work);assert.deepEqual(after,input);
  for(const patch of [{startTicks:'0'},{endTicks:t(60)},{speed:rate+0.00001},{speed:String(rate)},
    {master:'other'},{links:[]},{limit:'1'},{reversed:!reversed},{sourcePath:'other.mov'}]){
   const bad=structuredClone(after);Object.assign(bad.items[1],patch);
   assert.throws(()=>verifyQE(before,bad,work),/QE_/);
  }
  assert.throws(()=>verifyQE(before,after,{...work,startTicks:'0'}),/DURATION/);
 }
});
test('forward tenth accepts only the observed one-tick source rounding and exact timeline',()=>{
 const before=snapshot();before.items.pop();
 for(const row of before.items)Object.assign(row,{inPointTicks:'0',outPointTicks:t(30),limit:t(30)});
 const work=plan(before,{...edit,rate:0.1}),after=structuredClone(before);
 for(const row of after.items)Object.assign(row,{speed:0.10000000149012,endTicks:work.endTicks,outPointTicks:String(BigInt(row.limit)-1n)});
 verifyQE(before,after,work);
 for(const patch of [{outPointTicks:String(BigInt(t(30))-2n)},{outPointTicks:String(BigInt(t(30))+1n)},
   {endTicks:String(BigInt(work.endTicks)-1n)},{speed:0.1},{inPointTicks:'1'},{limit:'1'}]){
  const bad=structuredClone(after);Object.assign(bad.items[1],patch);
  assert.throws(()=>verifyQE(before,bad,work),/QE_/);
 }
 for(const speed of [0.1,Math.fround(0.1),0.10000000149012,0.10009,0.1000001]){
  const changed=structuredClone(after);
  for(const row of changed.items)Object.assign(row,{speed,outPointTicks:work.durationTicks});
  if(speed<=Math.fround(0.1)+1e-12)verifyQE(before,changed,work);
  else assert.throws(()=>verifyQE(before,changed,work),/QE_SOURCE_MAPPING_UNVERIFIED/);
 }
 const mixed=structuredClone(after);mixed.items[0].outPointTicks=work.durationTicks;
 assert.throws(()=>verifyQE(before,mixed,work),/QE_PAIR_DESYNCHRONIZED/);
 for(const row of after.items)row.reversed=true;
 assert.throws(()=>verifyQE(before,after,{...work,reversed:true}),/QE_/);
});
test('native speed preserves links, exact handles and untouched items',()=>{
 const before=snapshot(),work=plan(before,edit),after=structuredClone(before);
 assert.equal(work.durationTicks,t(15));assert.equal(work.endTicks,t(45));
 assert.deepEqual(work.nodeIds,['a','v']);
 for(const row of after.items.slice(0,2)){row.speed=2;row.endTicks=t(45);}
 verify(before,after,work);
 after.items[0].links=[];assert.throws(()=>verify(before,after,work),/LINK_CHANGED/);
 const reverse=plan(before,{...edit,rate:1,reversed:true});assert.equal(reverse.endTicks,t(60));
});
test('reject nonlinear, overlapping, partial linked, locked and subframe speed plans',()=>{
 const before=snapshot();assert.throws(()=>plan(before,{...edit,rate:.5}),/OVERLAP/);
 assert.throws(()=>plan(before,{...edit,rate:1.7}),/WHOLE_FRAMES/);
 before.items[1].locked=true;assert.throws(()=>plan(before,edit),/TRACK_OR_TRANSITION/);
 before.items[1].links=[];assert.throws(()=>plan(before,edit),/INCOMPLETE/);
 const non=snapshot();non.items[0].speed=non.items[1].speed=1.5;assert.throws(()=>plan(non,edit),/NONLINEAR/);
});
test('ClipSpeed capability refusal never dispatches a write',async()=>{
 const disabled=await changeSpeed({},null,null,{});
 assert.equal(disabled.supported,false);assert.equal(disabled.reason,'CLIP_SPEED_API_UNAVAILABLE');
 await assert.rejects(changeSpeed({},null,null,{write:true}),/UNAVAILABLE/);
});
test('one locked ClipSpeed transaction retimes both linked items and rereads host times',async()=>{
 const work=plan(snapshot(),edit),clip={index:0,track:0,expected:{start:1,end:2,inPoint:2,outPoint:3,sourcePath:'X:/movie.mp4'}};
 const tick=n=>({ticks:t(n),seconds:n/30,multiply:k=>({alignToNearestFrame:()=>tick(Math.round(n*k))})});
 const make=()=>({rate:1,len:30,getProjectItem:()=>({getMediaFilePath:()=>clip.expected.sourcePath}),
  getStartTime:()=>tick(30),getEndTime(){return tick(30+this.len);},getInPoint:()=>tick(60),getOutPoint:()=>tick(90),
  getSpeed(){return this.rate;},getDuration(){return tick(this.len);},isSpeedReversed:()=>false,
  getComponentChain:()=>({getComponentCount:()=>0})});
 const v=make(),a=make(),sequence={getVideoTrack:()=>({getTrackItems:()=>[v]}),getAudioTrack:()=>({getTrackItems:()=>[a]}),
  getSettings:()=>({getVideoFrameRate:()=>({value:30})})};
 let tx=0;
 const project={lockedAccess:fn=>fn(),executeTransaction(fn){tx++;fn({addAction:cb=>cb()});return true;}};
 class Options{
  setSpeed(speed){this.speed=speed;return this;}setDuration(time){this.duration=time;return this;}
  setReverseSpeed(x){assert.equal(x,false);return this;}setMaintainAudioPitch(x){assert.equal(x,false);return this;}
  setRippleEdit(x){assert.equal(x,false);return this;}
 }
 const api={ClipSpeedOptions:Options,TrackItemSelection:{createWithTrackItems:items=>items},
  ClipSpeed:{createSetClipSpeedAction:(group,options)=>()=>{
   assert.equal(group.length,2);assert.equal(options.duration.ticks,t(15));
   for(const item of group){item.len=15;item.rate=options.speed;}
  }},ClipProjectItem:{cast:x=>x},Constants:{TrackItemType:{CLIP:1}}};
 const request={work,clips:['video','audio'].map(type=>({...clip,type}))};
 const guard=await changeSpeed(api,project,sequence,request);
 const after=await changeSpeed(api,project,sequence,{...request,guard,write:true});
 assert.equal(tx,1);assert.equal(after.readback.length,2);
 assert.ok(after.readback.every(row=>row.rate===2&&row.endTicks===t(45)));
});
test('mixed-run text cannot be flattened implicitly or together with arbitrary style changes',()=>{
 const state={animated:false,uniform:false},e={mode:'text',text:'New'};
 assert.throws(()=>preflight(e,state),/STYLING/);
 assert.equal(preflight({...e,collapseStyles:true},state).collapsesMixedStyles,true);
 assert.throws(()=>preflight({...e,collapseStyles:true,bold:true},state),/STYLING/);
});
