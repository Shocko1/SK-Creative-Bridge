'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {execute,valid,validateRecipe,preflight}=require('../src/advanced.cjs');
const {plan,verify}=require('../src/compound-plan.cjs');
const {normalizeValues,mapOccurrence}=require('../src/markers.cjs');
const {topology}=require('../src/media.cjs');
const {execute:worker,transcriptWords,pack,unpack}=require('../uxp/advanced.js');
const step=8475667200n,t=n=>String(step*BigInt(n));
function video(id,start,end,a=20,track=0){
 return {nodeId:id,type:'video',track,startTicks:t(start),endTicks:t(end),inPointTicks:t(a),outPointTicks:t(a+end-start),
   links:[],speed:1,reversed:false,locked:false,transition:false,disabled:false,limit:t(1000)};
}
const frame=(items)=>({timebase:t(1),items,markers:[],captions:0});
const straight=()=>[video('a',0,12),video('b',12,24),video('c',24,36)];
const audio=(id,start,end)=>({...video(id,start,end),type:'audio'});
function linked(){
 const rows=straight().concat(audio('a1',0,10),audio('b1',10,26),audio('c1',26,38));
 for(let i=0;i<3;i++){rows[i].links=[rows[i+3].nodeId];rows[i+3].links=[rows[i].nodeId];}
 return rows;
}
const after=(s,p)=>s.items.map(r=>({...r,...p.changes.find(c=>c.nodeId===r.nodeId)}));
test('roll keeps exact total ticks and J/L offsets on every linked track',()=>{
 for(const frames of [-2,3]){
  const state=frame(linked()),work=plan(state,{mode:'roll',nodeIds:['a','b'],frames});
  const result=after(state,work);
  assert.equal(result[0].endTicks,t(12+frames));assert.equal(result[1].startTicks,result[0].endTicks);
  assert.equal(result[3].endTicks,t(10+frames));assert.equal(result[4].startTicks,result[3].endTicks);
  assert.equal(result[1].endTicks,t(24));assert.equal(result[4].endTicks,t(26));
  verify(state,frame(result),work);
 }
});
test('slide keeps source range, shifts both split edits and preserves outer bounds',()=>{
 const s=frame(linked()),p=plan(s,{mode:'slide',nodeIds:['a','b','c'],frames:3}),r=after(s,p);
 assert.equal(r[1].inPointTicks,t(20));assert.equal(r[1].outPointTicks,t(32));
 assert.equal(r[4].startTicks,t(13));assert.equal(r[4].endTicks,t(29));
 assert.equal(r[0].startTicks,t(0));assert.equal(r[5].endTicks,t(38));
 r[3].endTicks=t(14);assert.throws(()=>verify(s,frame(r),p),/READBACK/);
});
test('ripple head/tail edits preserve split offsets, locks and protected markers stop the plan',()=>{
 for(const edge of ['start','end']){
  const state=frame(linked()),edit={mode:'ripple-trim',nodeId:'b',edge,frames:-2},p=plan(state,edit);
  const r=after(state,p);assert.equal(r[2].startTicks,t(22));assert.equal(r[5].startTicks,t(24));
  assert.equal(r[1].inPointTicks,edge==='start'?t(22):t(20));assert.equal(r[4].endTicks,t(24));
  state.items[5].locked=true;assert.throws(()=>plan(state,edit),/LOCKED/);state.items[5].locked=false;
  state.markers.push({startTicks:t(25),endTicks:t(25)});assert.throws(()=>plan(state,edit),/MARKERS/);
 }
});
test('close-gaps requires an unoccupied, frame aligned interval and shifts every later track',()=>{
 const rows=[video('a',0,10),video('b',15,25),audio('a1',15,20)],s=frame(rows);
 const gap={mode:'close-gaps',startTicks:t(10),endTicks:t(15)};
 assert.equal(after(s,plan(s,gap))[2].startTicks,t(10));
 s.captions=1;assert.throws(()=>plan(s,gap),/CAPTIONS/);s.captions=0;
 rows.push(video('third',9,14,2,1));assert.throws(()=>plan(s,gap),/GAP_NOT_EMPTY/);
});
test('no short handles, arbitrary transitions, retimes, or partial link groups',()=>{
 const s=frame(linked()),edit={mode:'roll',nodeIds:['a','b'],frames:2};
 for(const [invalid,message] of [[{limit:t(33)},/HANDLES/],[{transition:true},/TRANSITION/],[{speed:1.1},/RETIME/]]){
  const current=frame(linked());Object.assign(current.items[0],invalid);assert.throws(()=>plan(current,edit),message);
 }
 assert.throws(()=>plan(s,{mode:'unlink',nodeIds:['a','b']}),/COMPLETE_LINK/);
 const group={mode:'unlink',nodeIds:['a','a1']};assert.deepEqual(plan(s,group),group);
 assert.throws(()=>plan(s,{mode:'link',nodeIds:['a','a1']}),/UNLINK_EXISTING/);
});
test('stacked camera change isolates matching shots, does not disturb source or audio',()=>{
 const s=frame([video('a',0,20),video('b',0,20,0,1),audio('sound',0,30)]),e={mode:'switch-angle',nodeIds:['a','b'],nodeId:'b'};
 const p=plan(s,e),r=JSON.parse(JSON.stringify(s));r.items[0].disabled=true;verify(s,r,p);
 assert.equal(p.nativeMulticam,false);assert.equal(p.preservedAudio,true);
 s.items[1].endTicks=t(21);assert.throws(()=>plan(s,e),/MATCHED_ANGLES/);
});
test('nest requires complete, simultaneous contiguous V1/A1 coverage with no stray overlays',()=>{
 const s=frame([video('v',0,10),audio('a',0,10)]),e={mode:'nest',nodeIds:['v','a'],name:'Review'};
 assert.equal(plan(s,e).durationTicks,t(10));s.items.push(video('overlay',1,3,0,1));
 assert.throws(()=>plan(s,e),/NEST_UNSELECTED/);
});
test('one repeated source occurrence is mapped at exact integer ticks and the out boundary is excluded',()=>{
 const a=video('a',0,10),b=video('b',17,27);
 assert.equal(mapOccurrence(a,t(23)),t(3));assert.equal(mapOccurrence(b,t(23)),t(20));
 assert.throws(()=>mapOccurrence(b,t(30)),/OUTSIDE/);
 assert.throws(()=>mapOccurrence({...b,reversed:true},t(22)),/STRAIGHT/);
});
test('moved marker keeps its duration and web links require valid typed HTTP(S)',()=>{
 const m={markerType:'Comment',startTicks:t(3),endTicks:t(7)};
 assert.equal(normalizeValues({startTicks:t(18)},m).endTicks,t(22));
 assert.throws(()=>normalizeValues({markerType:'WebLink',url:'file:///abc'},m),/URL/);
 assert.throws(()=>normalizeValues({url:'https://example.org'},m),/WEBLINK/);
 assert.equal(normalizeValues({markerType:'WebLink',url:'https://example.org'},m).frameTarget,'');
 assert.throws(()=>normalizeValues({startTicks:t(12),endTicks:t(1)},m),/INTERVAL/);
});
test('audio-only, stereo+5.1, and attached cover art differ from an unidentified 6-channel stream',()=>{
 const audio={codec_type:'audio',channels:6,channel_layout:'5.1(side)'};
 const poster={codec_type:'video',disposition:{attached_pic:1}};
 const one=topology({streams:[poster,audio]});assert.equal(one.video.length,0);assert.deepEqual(one.layouts,['5.1(side)']);
 const multi=topology({streams:[{codec_type:'video'},audio,{codec_type:'audio',channels:2}]});assert.deepEqual(multi.channels,[6,2]);
 assert.throws(()=>topology({streams:[{...audio,channel_layout:'6.0'}]}),/identified 5.1/);
});
test('effect recipes are bounded, intrinsic components protected, unreadable controls require opt-in',()=>{
 const recipe={format:'sk-effects-v1',type:'video',geometry:{durationTicks:t(30)},effects:[{
  name:'Blur',matchName:'Example.Blur',intrinsic:false,parameters:[{name:'Radius',index:0,unreadable:true}]
 }]};
 const guard={geometry:{durationTicks:t(20)}};
 const e=valid({mode:'apply-chain',nodeId:'x'});
 const check=()=>preflight(e,guard,{type:'video'},recipe);
 assert.equal(check().eligible,false);e.allowDifferentGeometry=true;e.allowMissingControls=true;assert.equal(check().eligible,true);
 recipe.effects[0].matchName='AE.ADBE Motion';assert.throws(()=>validateRecipe(recipe),/INTRINSIC/);
 assert.deepEqual(pack({x:2,y:3}),{point:[2,3]});assert.throws(()=>unpack({},[]),/INVALID_EFFECT/);
});
test('text retains mixed scripts when styling is homogeneous, rejects locked controls',()=>{
 const e=valid({mode:'text',nodeId:'m',propertyIndex:0,componentIndex:1,text:'Hello يا خالد',fontSize:90});
 const caps={animated:false,uniform:true,fontSizeEditable:true};
 assert.equal(preflight(e,caps).requested.text,e.text);
 assert.throws(()=>preflight(e,{...caps,uniform:false}),/STYLING/);
 assert.throws(()=>preflight(e,{...caps,fontSizeEditable:false}),/LOCKED/);
 assert.throws(()=>valid({...e,force:true}),/INVALID_EDIT/);
});
test('transcript import checks word timing and requires explicit replacement of a source transcript',()=>{
 const e=valid({mode:'transcript',nodeId:'clip'}),source={segments:[{words:[{text:'OK',start:0,duration:.2}]}]},guard={canImport:true,hasTranscript:true,words:[{}]};
 assert.throws(()=>preflight(e,guard,{},source),/AUTHORIZED/);
 assert.equal(preflight({...e,replaceTranscript:true},guard,{},source).incomingWords,1);
 assert.throws(()=>transcriptWords({segments:[{words:[{text:'OK',start:0}]}]}),/WORD/);
});
function fixture(ctx){
 const folder=fs.mkdtempSync(path.join(os.tmpdir(),'sk-advanced-test-'));
 ctx.after(()=>fs.rmSync(folder,{recursive:true,force:true}));
 const target={projectPath:path.join(folder,'T.prproj'),sequenceId:'S'},tps=254016000000;
 function Time(){this.ticks='0';}
 Object.defineProperty(Time.prototype,'seconds',{get(){return Number(this.ticks)/tps;},set(v){this.ticks=String(Math.round(v*tps));}});
 const tm=(value)=>Object.assign(new Time(),{ticks:value});
 const make=r=>({nodeId:r.nodeId,name:r.nodeId,start:tm(r.startTicks),end:tm(r.endTicks),inPoint:tm(r.inPointTicks),outPoint:tm(r.outPointTicks),disabled:false,
  getLinkedItems(){const rows=r.links.map(nodeId=>({nodeId}));rows.numItems=rows.length;return rows;},getSpeed:()=>1,isSpeedReversed:()=>false,
  move(delta){for(const k of ['start','end'])this[k]=tm(String(BigInt(this[k].ticks)+BigInt(delta.ticks)));return true;},
  projectItem:{nodeId:r.nodeId,getOutPoint:()=>tm(t(1000))}});
 const build=rows=>{const clips=rows.map(make);clips.numItems=clips.length;const tracks=[{name:'Track',clips}];tracks.numTracks=1;return tracks;};
 const sequence={videoTracks:build(straight()),audioTracks:{numTracks:0},timebase:String(step),sequenceID:'S',markers:{getFirstMarker:()=>null}};
 let proxy=0,mutations=0,cp=0;
 const app={enableQE(){},project:{path:target.projectPath,activeSequence:sequence},getEnableProxies:()=>proxy,setEnableProxies:v=>{proxy=v;}};
 const qe={project:{getActiveSequence:()=>({getVideoTrackAt:()=>({numItems:0,isLocked:()=>false})})}};
 const context=vm.createContext({PrBridgeBase:{_normPath:v=>v},PrBridgeJSON:JSON,app,Time,qe});
 for(const file of ['bridge','editing','tracks','advanced'])vm.runInContext(fs.readFileSync(path.join(__dirname,'../host',file+'.jsx'),'utf8'),context);
 const host=async(a,p)=>{
  if(a==='save')return {ok:true,saveEvidence:{guard:'test'}};
  if(a==='projectTree')return {ok:true,project:{dirty:false},items:[]};
  if(a==='advancedApply')mutations++;
  return JSON.parse(context.PrBridgeHost.dispatch(a,JSON.stringify(p)));
 };
 const store={lock:()=>()=>{},journal:(_,id)=>path.join(folder,id+'.json'),checkpoint:()=>({checkpointId:'check-'+(++cp)})};
 const call=p=>execute(store,host,{call:async()=>({count:0})},{target,...p});
 return {call,stats:()=>({mutations,cp}),clips:sequence.videoTracks[0].clips};
}
test('CEP linked-operation guard refuses a later edit and exactly one saved roll survives a replay',async ctx=>{
 const f=fixture(ctx),edit={mode:'roll',nodeIds:['a','b'],frames:2};
 const r=await f.call({action:'preview',edit});assert.equal(r.status,'success',r.code);
 const apply={action:'apply',edit,previewRevision:r.previewRevision,operationId:'roll'};
 f.clips[2].name='Other';assert.equal((await f.call(apply)).code,'PREVIEW_REQUIRED_OR_CHANGED');
 f.clips[2].name='c';
 const result=await f.call(apply);assert.equal(result.status,'success',JSON.stringify(result));
 assert.equal(f.clips[0].end.ticks,t(14));assert.equal(f.clips[1].start.ticks,t(14));
 assert.equal((await f.call(apply)).replayed,true);assert.deepEqual(f.stats(),{mutations:1,cp:1});
});
test('proxy switching checks its previous global state, reads back and never replays an old write',async ctx=>{
 const f=fixture(ctx),set=(operationId,expected,enabled)=>f.call({action:'set-proxy',operationId,expected,enabled});
 assert.equal((await set('off',true,false)).code,'PROXY_MODE_CHANGED');
 assert.equal((await set('on',false,true)).enabled,true);
 assert.equal((await set('restore',true,false)).enabled,false);
 assert.equal((await set('on',false,true)).historicalReceipt,true);
 assert.equal((await f.call({action:'proxy-status'})).enabled,false);
});
test('roll, slide and ripple send signed exact move offsets, even beyond safe integer positions',()=>{
 function Time(){this.ticks='0';}
 Object.defineProperty(Time.prototype,'seconds',{get(){throw Error('Unexpected seconds conversion')},set(){throw Error('Unexpected seconds conversion')}});
 const context=vm.createContext({Time});
 vm.runInContext(fs.readFileSync(path.join(__dirname,'../host/advanced.jsx'),'utf8'),context);
 const host=context.PrBridgeAdvanced;
 for(const [from,to] of [
  ['254016000000','270950400000'],['270950400000','254016000000'],['0','0'],['12345','12345'],
  ['999999999999999999','1000000000000000000'],['1000000000000000000','999999999999999999'],
  ['1230000000000000000','1230000008475667200'],['980000000000000003','990000000000000000'],
  ['100','0'],['0','100']
 ])assert.equal(host.moveDelta(to,from).ticks,String(BigInt(to)-BigInt(from)));
 assert.throws(()=>host.moveDelta('100.0','2'),/INVALID_MOVE_TICKS/);
 assert.throws(()=>host.moveDelta('-1','2'),/INVALID_MOVE_TICKS/);
});
