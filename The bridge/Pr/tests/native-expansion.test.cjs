'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {execute:markers,markerOwner}=require('../src/markers.cjs');
const {preflight,valid}=require('../src/advanced.cjs');
const {plan,verify}=require('../src/compound-plan.cjs');
const {settingsSupport}=require('../uxp/library.js');
const {detect}=require('./verify-surround.cjs');
const {filter}=require('../src/surround-map.cjs');
const {validate}=require('../src/engine.cjs');
const scale=254016000000,t=seconds=>String(Math.round(seconds*scale));
function markerFixture(tcase){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'marker-source-fixture-'));
 tcase.after(()=>fs.rmSync(dir,{force:true,recursive:true}));
 const owner={scope:'source',sourceItemId:'master-playback'};
 const target={projectPath:path.join(dir,'example.prproj'),sequenceId:'seq'};
 const all=[],source={nodeId:owner.sourceItemId,type:1,
  getMediaPath:()=>path.join(dir,'one.mp4'),getOutPoint:()=>({ticks:t(40)})};
 let id=0;
 const collection={getFirstMarker:()=>all[0],getNextMarker:m=>all[all.indexOf(m)+1],
  deleteMarker:m=>all.splice(all.indexOf(m),1),
  createMarker:seconds=>{
   let start=t(seconds),end=start;
   const row={guid:'s-'+(++id),name:'',type:'Comment',comments:'',
    get start(){return {ticks:start};},set start(sec){start=t(sec);},
    get end(){return {ticks:end};},set end(sec){end=t(sec);},
    getColorByIndex:()=>3,setColorByIndex:()=>{},setTypeAsChapter(){this.type='Chapter';}};
   all.push(row);return row;
  }};
 source.getMarkers=()=>collection;
 const seq={sequenceID:'seq',end:t(5),markers:{getFirstMarker:()=>null,createMarker:()=>assert.fail('wrote sequence markers')}};
 const env=vm.createContext({app:{project:{path:target.projectPath,activeSequence:seq}},
  PrBridgeBase:{_normPath:p=>p},PrBridgeJSON:JSON,PrBridgeProject:{find:(_,id)=>id===source.nodeId?source:null}});
 for(const key of ['tracks','bridge'])vm.runInContext(fs.readFileSync(path.join(__dirname,'..','host',key+'.jsx'),'utf8'),env);
 const store={lock:()=>()=>{},journal:(_,id)=>path.join(dir,id+'.json')};
 const host=async(a,p)=>a==='save'?{ok:true,saveEvidence:{verified:true}}:JSON.parse(env.PrBridgeHost.dispatch(a,JSON.stringify(p)));
 const call=p=>markers(store,host,{...owner,target,...p});
 return {all,source,call};
}
test('isolated source markers add, find, update, clear and reject stale media paths',async tc=>{
 const {all,source,call}=markerFixture(tc);
 const create={action:'add',name:'Proof',startTicks:t(8),operationId:'mark',values:{markerType:'Chapter',durationTicks:t(1)}};
 const added=await call(create);assert.equal(added.status,'success',added.code);assert.equal(added.endTicks,t(9));
 assert.equal((await call(create)).replayed,true);
 assert.equal((await call({action:'list',scope:'sequence',sourceItemId:undefined})).total,0);
 assert.equal((await call({action:'findOne',name:'Proof'})).guid,added.guid);
 const update={mode:'update',guid:added.guid,values:{startTicks:t(12)}};
 const before=await call({...update,action:'preview-change'});
 const moved=await call({...update,action:'change',previewRevision:before.previewRevision,operationId:'move'});
 assert.equal(moved.status,'success',moved.code);assert.equal(all[0].end.ticks,t(13));
 const remove={mode:'remove',guid:added.guid};
 const preview=await call({...remove,action:'preview-change'});
 source.getMediaPath=()=>'different-file.mp4';
 assert.equal((await call({...remove,action:'change',previewRevision:preview.previewRevision,operationId:'delete'})).code,'MARKER_COLLECTION_CHANGED');
 assert.equal(all.length,1);
 const clear={mode:'clear',fromTicks:t(11),toTicks:t(15)};
 const plan=await call({...clear,action:'preview-change'});
 const result=await call({...clear,action:'change',previewRevision:plan.previewRevision,operationId:'clear'});
 assert.equal(result.status,'success',result.code);assert.equal(all.length,0);
});
test('source and occurrence selectors must never be confused',()=>{
 assert.throws(()=>markerOwner({scope:'source',nodeId:'x',sourceItemId:'abc'}),/INVALID_SOURCE_MARKER_SCOPE/);
 assert.throws(()=>markerOwner({scope:'source'}),/INVALID_SOURCE_MARKER_SCOPE/);
 assert.throws(()=>markerOwner({sourceItemId:'x'}),/SOURCE_SCOPE_REQUIRED/);
});
test('settings discovery refuses getter-only and unsupported fields, and gates all setters on commit',()=>{
 const s={createSetSettingsAction(){},createSetZeroPointAction(){}},value={audioChannelCount:2,maximumBitDepth:false,width:1920,height:1080,zeroTicks:'0'};
 const fields={setVideoFrameRect(){},setAudioChannelCount(){}};
 const support=settingsSupport(s,fields,value);
 assert.deepEqual(support.writable.sort(),['height','width','zeroTicks']);
 assert.equal(support.unavailable.maximumBitDepth,'readOnly');
 assert.equal(support.unavailable.audioChannelCount,'readOnly');
 assert.equal(settingsSupport({},fields,value).unavailable.width,'commitUnavailable');
});
test('middle effect groups must be contiguous, non-intrinsic and match the whole requested range',()=>{
 const state={effects:[true,false,false,false].map(intrinsic=>({intrinsic}))};
 const preview=order=>preflight(valid({nodeId:'x',mode:'reorder-effects',order}),state);
 assert.deepEqual(preview([2,1]).requested.order,[2,1]);
 assert.throws(()=>preview([1,3]),/CONTIGUOUS/);
 assert.throws(()=>preview([1,0]),/CONTIGUOUS/);
});
test('multitrack selection keeps all linked clips, folds only those instances into the nested master',()=>{
 const make=(nodeId,type,track)=>({nodeId,track,type,locked:false,startTicks:t(2),endTicks:t(3),links:[],transition:false});
 const items=[make('v','video',0),make('a','audio',0),make('overlay','video',1)];
 items[0].links=['a'];items[1].links=['v'];
 const state={timebase:t(1/30),captions:0,markers:[],items};
 const work=plan(state,{mode:'nest',nodeIds:items.map(i=>i.nodeId),name:'Shot'});
 assert.equal(work.foldLayers,true);assert.equal(work.videoTrack,0);assert.equal(work.startTicks,t(2));
 const folded={...state,items:[{...make('n1','video',0),master:'child'},{...make('n2','audio',0),master:'child'}]};
 verify(state,folded,work,{nestedMaster:'child',audioIncluded:true});
 assert.throws(()=>verify(state,{...folded,items:[...folded.items,items[2]]},work,{nestedMaster:'child',audioIncluded:true}),/ORIGINAL_CLIPS_REMAIN/);
});
test('5.1 map validation disallows duplicate channels, bad layouts and unsupported stream groupings',()=>{
 const map=[1,0,2,3,5,4];
 assert.equal(filter(map,'5.1'),'pan=5.1|c0=c1|c1=c0|c2=c2|c3=c3|c4=c5|c5=c4');
 assert.throws(()=>filter(map,'stereo'),/INVALID_SURROUND_LAYOUT/);
 const p={target:{projectPath:'fixture.prproj',sequenceId:'x'},operationId:'fixture',clips:[{sourcePath:'source',in:0,out:1}],
  destination:{kind:'seconds',seconds:0},audio:{trackCount:1,channelMap:map}};
 validate(p);assert.throws(()=>validate({...p,audio:{trackCount:1,channelMap:[1,1,2,3,4,5]}}));
 assert.throws(()=>validate({...p,audio:{trackCount:2,channelMap:map}}));
});
test('independent 6-channel detector identifies actual frequencies and rejects an empty channel',()=>{
 const data=Buffer.alloc(24*24000),order=[200,100,300,400,600,500];
 for(let i=0;i<24000;i++)for(let j=0;j<6;j++)data.writeFloatLE(.2*Math.sin(2*Math.PI*order[j]*i/48000),i*24+j*4);
 assert.deepEqual(detect(data),order);
 for(let i=0;i<24000;i++)data.writeFloatLE(0,i*24+4);
 assert.throws(()=>detect(data),/MISSING_OR_MIXED_SIGNAL_1/);
});
test('Premiere display format accepts native TimeDisplay objects and preserves the original snapshot',async()=>{
 const {readExtra,settingsActions}=require('../uxp/library.js');
 class TimeDisplay{constructor(type){this.type=type;}}
 const v=new TimeDisplay(104),a=new TimeDisplay(200),sent=[];
 const settings={getVideoDisplayFormat:()=>v,getAudioDisplayFormat:()=>a,
  setVideoDisplayFormat:x=>{assert.ok(x instanceof TimeDisplay);sent.push(x.type);return true;},
  setAudioDisplayFormat:x=>{assert.ok(x instanceof TimeDisplay);sent.push(x.type);return true;}};
 assert.deepEqual(await readExtra(settings),{audioDisplayFormat:200,videoDisplayFormat:104});
 const actions=await settingsActions({TimeDisplay},{getSettings:()=>settings,createSetSettingsAction:()=>({set:true})},
   {settings:{audioDisplayFormat:201,videoDisplayFormat:105}});
 assert.deepEqual(sent,[201,105]);assert.equal(a.type,200);assert.equal(v.type,104);
 assert.deepEqual(actions(),[{set:true}]);
});
