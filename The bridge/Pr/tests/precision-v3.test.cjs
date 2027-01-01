'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),os=require('node:os');
const {Engine}=require('../src/engine.cjs'),{read,Store}=require('../src/store.cjs'),frames=require('../src/frames.cjs'),{PNG}=require('../vendor/pngjs');

function fixture(t){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'sk-precision-'));
 fs.mkdirSync(path.join(root,'One time use things'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 return {root,store:new Store(root),target:{projectPath:'F:/fixture.prproj',sequenceId:'S'}};
}
function host(){
 const context={};
 for(const name of ['base','bridge','editing','geometry','tracks'])vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../host/'+name+'.jsx'),'utf8'),context);
 return context;
}
test('one sample or one frame drift and values beyond JS safe integer range invalidate the original receipt',()=>{
 const h=host().PrBridgeHost;
 const expected={startTicks:'9100000000000000000',endTicks:'9100000008467200000',inPointTicks:'0',outPointTicks:'8467200000'};
 assert.equal(h.sameTiming(expected,{...expected}),true);
 for(const diff of [1n,5292000n,4233600000n,4237833600n]){
  const moved={...expected,startTicks:String(BigInt(expected.startTicks)+diff)};
  assert.equal(h.sameTiming(moved,expected),false);
 }
 assert.throws(()=>h.ticks({seconds:100000}),/EXACT_TICKS_UNAVAILABLE/);
});
test('MOGRT trim cannot overwrite a neighbor later than the requested tail',()=>{
 const h=host();
 h.PrBridgeHost.all=()=>[{type:'video',track:1,start:2.1,end:3}];
 assert.throws(()=>h.PrBridgeEditing.protectTemplate({}, {videoTrack:1,audioTrack:0,duration:2},0),/MOGRT_NATIVE_RANGE_OCCUPIED/);
});
test('native geometry link protects a separate WAV lead and ignores unlinked same-file duplicates',()=>{
 const h=host();
 const source={nodeId:'v',track:0,type:'video',start:3,end:4,inPoint:2,outPoint:3,sourcePath:'source.mp4'};
 const peer={...source,nodeId:'a',type:'audio',start:2.5,end:3.5,sourcePath:'external.wav'};
 const duplicate={...source,nodeId:'alt',track:1};
 h.PrBridgeHost.all=()=>[source,peer,duplicate];
 h.PrBridgeHost.target=()=>({timebase:4233600000});
 h.PrBridgeEditing.find=(_,id)=>({clip:{move(){},getLinkedItems:()=>({numItems:1,0:{nodeId:id==='v'?'a':'v'}})}});
 const p={sourceInfo:{'source.mp4':{fps:60,duration:20},'external.wav':{fps:60,duration:20}},operations:[{nodeId:'v',start:6}]};
 assert.throws(()=>h.PrBridgeGeometry.prepare(p),/SYNCED_PEERS_MUST_BE_INCLUDED/);
 p.operations.push({nodeId:'a',start:5.5});
 assert.equal(h.PrBridgeGeometry.prepare(p).ok,true);
 p.operations[1].start=6;
 assert.throws(()=>h.PrBridgeGeometry.prepare(p),/SYNCED_PEERS_MUST_REMAIN_ALIGNED/);
});
test('bounded host work verifies before each save and retains failed partial progress without reapplying',async t=>{
 const {store,target}=fixture(t);
 const req={target,operationId:'bounded',clips:Array.from({length:103},()=>({in:0,out:1,sourcePath:'source.mp4'})),destination:{kind:'seconds',seconds:0}};
 const events=[];
 const engine=new Engine(store,async(a,p)=>{
  events.push(a);
  if(a==='preflight')return {ok:true,supportsChunk:true,clips:req.clips,baseline:[]};
  if(a==='insertChunk'){
   assert(p.clips.length<=10);assert(Buffer.byteLength(JSON.stringify(p))<=65536);
   const receipts=p.clips.map((_,i)=>({index:p.indexOffset+i}));
   if(p.operationId==='partial'&&p.indexOffset===50)return {ok:false,code:'SYNTHETIC_DISCONNECT',receipts:receipts.slice(0,2)};
   return {ok:true,receipts};
  }
  if(a==='save')assert.equal(events.at(-2),'verify');
  return {ok:true};
 });
 assert.equal((await engine.execute(req)).status,'success');
 assert.equal(events.filter(x=>x==='save').length,3);
 req.operationId='partial';
 assert.equal((await engine.execute(req)).code,'SYNTHETIC_DISCONNECT');
 const interrupted=read(store.journal(target,req.operationId));
 assert.equal(interrupted.lastApplied,51);
 assert.equal(interrupted.lastSaved,49);
 const before=events.length;
 assert.equal((await engine.execute(req)).code,'RECOVERY_REQUIRED');
 assert.equal(events.length,before);
});
test('13 verified PNG files publish in two bounded requests and a corrupt PNG stops at its own index',async t=>{
 const {root,store,target}=fixture(t);
 const make=(n,tag)=>Array.from({length:n},(_,i)=>({outputPath:path.join(root,'One time use things',tag+i+'.png'),seconds:i}));
 const image=PNG.sync.write(new PNG({width:32,height:32,fill:true}));
 const chunks=[];
 const transport={ready:()=>true,call:async(_,p)=>{
  chunks.push(p.frames.length);
  const privateFrames=p.frames.map(f=>{
   const file=path.join(root,'private-'+f.seconds+'.png');
   const buffer=Buffer.from(image);
   if(f.outputPath.endsWith('corrupt2.png'))buffer[buffer.length-15]^=1;
   fs.writeFileSync(file,buffer);
   return file;
  });
  return {privateFrames,frames:p.frames,playheadBefore:1,playheadAfter:1};
 }};
 const run=(n,tag)=>frames.execute(store,transport,{target,frames:make(n,tag),width:32,height:32});
 const good=await run(13,'frame');
 assert.equal(good.receipts.length,13);
 assert.deepEqual(chunks,[12,1]);
 const result=await run(5,'corrupt');
 assert.equal(result.code,'FRAME_PNG_DECODE_FAILED');
 assert.equal(result.nextIndex,2);
 assert.equal(result.receipts.length,2);
});
