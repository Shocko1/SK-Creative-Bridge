'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs'),path=require('node:path');
const script=name=>fs.readFileSync(path.resolve(__dirname,'..','host',name+'.jsx'),'utf8');
function fixture(n){
 const ctx=vm.createContext({});vm.runInContext(script('bridge'),ctx);
 const host=ctx.PrBridgeHost,slow=host.range;
 const meter={reads:0,scans:0};
 function row(id,a,b){
  return {nodeId:id,get start(){meter.reads++;return {seconds:a,ticks:String(a*254016000000)}},get end(){return {seconds:b,ticks:String(b*254016000000)}}};
 }
 function lane(id){
  const clips=Array.from({length:n},(_,i)=>row(id+'-'+i,i*4,i*4+1));
  Object.defineProperty(clips,'numItems',{get:()=>clips.length});
  return {id,clips};
 }
 function group(...lanes){return Object.defineProperty(lanes,'numTracks',{get:()=>lanes.length});}
 const seq={sequenceID:'A',timebase:'8467200000',videoTracks:group(lane('v0'),lane('v1')),audioTracks:group(lane('a0'))};
 host.range=function(...args){meter.scans++;return slow.apply(this,args)};
 host.insert=function(p){p.work(p.index);return {receipt:{appendEnd:p.index+1},readbackMs:0}};
 vm.runInContext(script('interval-index'),ctx);
 vm.runInContext(script('interval-index'),ctx);
 const run=(size,work,kind='seconds')=>{
  const clips=Array(size).fill({});
  return host.insertChunk({clips,prepared:{clips},indexOffset:0,destination:{kind},work});
 };
 const hits=(a,b,tail=false)=>Array.from(host.range(seq,a,b,tail),x=>[x.type,x.track,x.clip.nodeId]);
 const reference=(a,b,tail=false)=>Array.from(slow.call(host,seq,a,b,tail),x=>[x.type,x.track,x.clip.nodeId]);
 return {seq,row,run,hits,reference,meter};
}
test('15,000 clips, 10 middle insertions and removals use one validated build per lane',()=>{
 const {seq,row,run,hits,meter}=fixture(5000);
 const result=run(10,i=>{
  const a=8001+i*4,b=a+1;
  assert.deepEqual(hits(a,b),[]);
  seq.videoTracks[0].clips.splice(2001+i*2,0,row('new-v'+i,a,b));
  seq.audioTracks[0].clips.splice(2001+i,0,row('new-a'+i,a,b));
  assert.deepEqual(hits(a,b),[['video',0,'new-v'+i],['audio',0,'new-a'+i]]);
  seq.audioTracks[0].clips.splice(2001+i,1);
  assert.deepEqual(hits(a,b),[['video',0,'new-v'+i]]);
 });
 assert.ok(result.ok,result.code);assert.equal(result.receipts.length,10);
 assert.equal(meter.scans,0);assert.ok(meter.reads<15900,'Expected one full build and local reads only. Got '+meter.reads);
 assert.deepEqual(hits(8001,8002),[['video',0,'new-v0']]);assert.equal(meter.scans,1);
});
test('stale neighboring ticks, changed lane counts and moved IDs force the original scan',()=>{
 for(const perturb of [
  ({seq,row})=>{seq.videoTracks[0].clips[1]=row('v0-1',4,5.25)},
  ({seq,row})=>{seq.videoTracks[0].clips[2]=row('renamed',8,9)},
  ({seq,row})=>{seq.audioTracks[0].clips.push(row('x',30,31),row('y',34,35))},
  ({seq,row})=>{const clips=Object.assign([row('z',5,6)],{numItems:1});seq.videoTracks.push({id:3,clips})},
  ({seq})=>{seq.sequenceID='B'}
 ]){
  const f=fixture(5),{run,hits,reference,meter}=f;
  const result=run(1,()=>{
   assert.deepEqual(hits(5,7),[]);
   perturb(f);
   assert.deepEqual(hits(5,7),reference(5,7));
   assert.deepEqual(hits(0,10),reference(0,10));
  });
  assert.ok(result.ok,result.code);assert.equal(meter.scans,2);
 }
});
test('overlapping native tracks bypass indexing, append still uses the original tail-only path',()=>{
 const {seq,row,run,hits,reference,meter}=fixture(6);
 seq.videoTracks[1].clips[0]=row('overlay',0,18);
 const result=run(2,()=>assert.deepEqual(hits(4,6),reference(4,6)));
 assert.ok(result.ok,result.code);assert.equal(meter.scans,2);
 const tail=run(1,()=>assert.deepEqual(hits(5,Infinity,true),reference(5,Infinity,true)),'append');
 assert.ok(tail.ok,tail.code);assert.equal(meter.scans,3);
});
test('no interval survives a failed chunk or a move between chunks',()=>{
 const {seq,row,run,hits,meter}=fixture(8);
 assert.equal(run(1,()=>{hits(2,3);throw Error('INTERRUPTED')}).code,'INTERRUPTED');
 seq.videoTracks[1].clips[0]=row('moved',2,3);
 assert.deepEqual(hits(2,3),[['video',1,'moved']]);assert.equal(meter.scans,1);
 assert.ok(run(1,()=>assert.deepEqual(hits(2,3),[['video',1,'moved']])).ok);
});
test('arbitrary half-open boundaries match the unindexed host on all lanes',()=>{
 const {run,hits,reference}=fixture(80);
 let seed=301;
 const next=()=>{seed=seed*16807%2147483647;return seed};
 for(let k=0;k<16;k++){
  const result=run(10,()=>{
   const a=(next()%1320)/4,b=a+(next()%50+1)/4;
   assert.deepEqual(hits(a,b),reference(a,b));
  },'marker');assert.ok(result.ok,result.code);
 }
});
