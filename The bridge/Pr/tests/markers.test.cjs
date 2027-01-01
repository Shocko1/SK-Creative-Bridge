'use strict';
const vm=require('node:vm'),assert=require('node:assert/strict'),test=require('node:test');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {execute}=require('../src/markers.cjs');
const tps=254016000000, ticks=s=>String(s*tps);
test('a decimal frame boundary truncated by Premiere is repaired on the same marker with no added tolerance',()=>{
 const env=vm.createContext({});
 vm.runInContext(fs.readFileSync(path.join(__dirname,'../host/bridge.jsx'),'utf8'),env);
 const host=env.PrBridgeHost,desired=321753600000,seconds=desired/tps;
 let actual=0,sets=0;
 const marker={
  get end(){return {ticks:String(actual)}},
  set end(s){sets++;actual=s===seconds?desired-1:Math.floor(s*tps);}
 };
 host.markerTimeExact(marker,'end',seconds,String(desired));
 assert.equal(sets,2);assert.equal(marker.end.ticks,String(desired));
 const bad={get end(){return {ticks:String(desired-2)}},set end(s){sets++}};
 assert.throws(()=>host.markerTimeExact(bad,'end',seconds,String(desired)),/MARKER_TIME_MISMATCH/);
 assert.equal(sets,3);
 const noChange={get end(){return {ticks:String(desired-1)}},set end(s){sets++}};
 assert.throws(()=>host.markerTimeExact(noChange,'end',seconds,String(desired)),/MARKER_TIME_MISMATCH/);
 assert.equal(sets,5);
});
function fixture(t){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'sk-markers-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const target={projectPath:path.join(dir,'SK Test.prproj'),sequenceId:'sequence A'};
 const all=[],make=(index,time,color)=>{
  let end=ticks(time+.125);
  const m={name:'Marker '+index,guid:'guid-'+index,start:{ticks:ticks(time)},color,type:'Comment',comments:'keep',
   get end(){return {ticks:end}},set end(seconds){end=ticks(seconds)},
   getColorByIndex(i){assert.equal(all[i],m);return m.color;},
   setColorByIndex(c,i){assert.equal(all[i],m);m.color=c;}};
  all.push(m);
 };
 [2,2,6,2,2].forEach((c,i)=>make(i,i,c));
 const markers={getFirstMarker:()=>all[0],getNextMarker:m=>all[all.indexOf(m)+1],deleteMarker:m=>all.splice(all.indexOf(m),1)};
 const seq={end:ticks(10),markers,sequenceID:target.sequenceId};
 const env=vm.createContext({PrBridgeBase:{_normPath:s=>s},PrBridgeJSON:JSON,app:{project:{path:target.projectPath,activeSequence:seq}}});
 for(const name of ['tracks','bridge'])vm.runInContext(fs.readFileSync(path.join(__dirname,'../host',name+'.jsx'),'utf8'),env);
 let calls=0,saves=0;
 const host=async(a,p)=>{
  if(a==='save'){saves++;return {ok:true}}
  if(a==='sequenceMarkerChange')calls++;
  return JSON.parse(env.PrBridgeHost.dispatch(a,JSON.stringify(p)));
 };
 const store={lock:()=>()=>{},journal:(_,id)=>path.join(dir,id+'.json')};
 const call=p=>execute(store,host,{...p,target});
 const preview=p=>call({...p,action:'preview-change'});
 const apply=(p,review)=>call({...p,action:'change',operationId:'test',previewRevision:review.previewRevision});
 return {call,all,preview,apply,stats:()=>[calls,saves]};
}
test('half-open marker interval and color apply only to selected GUIDs with a one-use receipt',async t=>{
 const f=fixture(t),request={mode:'clear',fromTicks:ticks(1),toTicks:ticks(4),colorIndex:2};
 const list=await f.call({...request,action:'list',limit:1});
 assert.equal(list.total,2);assert.equal(list.nextOffset,1);assert.equal(list.items[0].guid,'guid-1');
 const review=await f.preview(request);assert.equal(review.count,2);
 assert.equal((await f.apply(request,review)).saved,true);
 assert.deepEqual(f.all.map(m=>m.guid),['guid-0','guid-2','guid-4']);
 assert.equal((await f.apply(request,review)).replayed,true);
 assert.deepEqual(f.stats(),[1,1]);
});
test('two markers at the same tick are disambiguated by GUID and color at the lower bound',async t=>{
 const f=fixture(t),request={mode:'clear',fromTicks:ticks(.5),toTicks:ticks(1),colorIndex:2};
 f.all[0].start.ticks=f.all[1].start.ticks=ticks(.5);
 f.all[0].color=0;
 const review=await f.preview(request);
 assert.equal(review.count,1);assert.equal(review.items[0].guid,'guid-1');
 assert.equal((await f.apply(request,review)).saved,true);
 assert.deepEqual(f.all.map(m=>m.guid),['guid-0','guid-2','guid-3','guid-4']);
});
test('metadata edits preserve neighbors, comments, marker type and exact time boundaries',async t=>{
 const f=fixture(t),request={mode:'update',guid:'guid-2',values:{name:'مراجعة 2',comments:'SK edit',colorIndex:5,endTicks:ticks(3.5)}};
 const review=await f.preview(request);assert.equal(review.count,1);
 const r=await f.apply(request,review);assert.equal(r.verified,true,r.code);
 const m=f.all[2];assert.equal(m.name,'مراجعة 2');assert.equal(m.end.ticks,ticks(3.5));assert.equal(m.start.ticks,ticks(2));
 assert.equal(m.type,'Comment');assert.equal(m.comments,'SK edit');assert.equal(m.color,5);
 assert.ok(f.all.every((item,i)=>i===2||item.comments==='keep'));
});
test('newer edits invalidate removal even on a different marker and clear always needs a bounded interval',async t=>{
 const f=fixture(t),request={mode:'remove',guid:'guid-2'};
 const review=await f.preview(request);
 f.all[0].comments='someone else';
 assert.equal((await f.apply(request,review)).code,'MARKER_COLLECTION_CHANGED');
 assert.equal((await f.preview({mode:'clear'})).code,'MARKER_SCOPE_REQUIRED');
 assert.equal((await f.preview({mode:'clear',fromTicks:ticks(2),toTicks:ticks(1)})).code,'INVALID_MARKER_INTERVAL');
 assert.equal((await f.preview({mode:'update',guid:'guid-1',values:{endTicks:'0'}})).code,'INVALID_MARKER_INTERVAL');
 assert.deepEqual(f.stats(),[0,0]);assert.equal(f.all.length,5);
});
