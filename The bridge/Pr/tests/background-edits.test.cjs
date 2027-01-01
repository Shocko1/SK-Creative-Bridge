'use strict';

const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('fs'),path=require('path'),os=require('os'),vm=require('vm');
const {Store,read}=require('../src/store.cjs');
const timeline=require('../src/timeline-items.cjs'),production=require('../src/export.cjs');
const {frameRates}=require('../src/media.cjs');

function workspace(t){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'sk-background-edit-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const root=path.join(dir,'toolbox');
 fs.mkdirSync(root);
 return {dir,root,store:new Store(root)};
}

function timelineFixture(){
 const items=[
  {nodeId:'video',type:'video',track:0,start:1,end:4},
  {nodeId:'audio',type:'audio',track:0,start:1,end:4},
  {nodeId:'music',type:'audio',track:1,start:2,end:8}
 ];
 let calls=0;
 const handles={};
 for(const item of items){
  handles[item.nodeId]={
   nodeId:item.nodeId,
   remove(ripple,align){
    assert.equal(ripple,false);assert.equal(align,false);
    calls++;items.splice(items.indexOf(item),1);return true;
   }
  };
 }
 const links=id=>id==='music'?[]:items.filter(item=>item.nodeId!=='music').map(item=>item.nodeId).sort();
 const find=id=>{const item=items.find(item=>item.nodeId===id);return item?{clip:handles[id],type:item.type,track:item.track}:null;};
 const ctx={
  PrBridgeHost:{target:()=>({}),all:()=>items.map(x=>({...x})),info:clip=>({...items.find(item=>item.nodeId===clip.nodeId)})},
  PrBridgeEditing:{find:(_,id)=>find(id)},PrBridgeJSON:JSON,
  PrBridgeTracks:{qe:()=>({}),index:()=>Object.fromEntries(items.map(item=>[item.nodeId,find(item.nodeId)])),track:()=>({}),locked:()=>false,transitions:()=>{},
   links:clip=>links(clip.nodeId),
   detail:(_,id)=>({info:{...items.find(item=>item.nodeId===id)},links:links(id),components:[]}),
   same:(a,b)=>JSON.stringify(a)===JSON.stringify(b)}
 };
 vm.runInNewContext(fs.readFileSync(path.join(__dirname,'..','host','timeline-items.jsx'),'utf8'),ctx);
 const host=async(action,p)=>{if(action==='save')return {ok:true};return ctx.PrBridgeTimelineItems[action.slice('timelineItems'.length).toLowerCase()](p);};
 return {items,handles,host,calls:()=>calls};
}

const target={projectPath:'F:\\fixture.prproj',sequenceId:'sequence'};
test('exact removal requires preview and explicitly preserves native linked video',async t=>{
 const {store}=workspace(t),f=timelineFixture(),request={action:'preview-remove',mode:'leave-gap',target,nodeIds:['audio']};
 const preview=await timeline.execute(store,f.host,request);
 assert.equal(preview.status,'success',JSON.stringify(preview));
 assert.deepEqual(Array.from(preview.preservePeerIds),['video']);
 assert.equal(f.calls(),0);
 const remove={...request,action:'remove',operationId:'remove-audio',previewRevision:preview.previewRevision};
 assert.equal((await timeline.execute(store,f.host,remove)).code,'PRESERVED_PEER_IDS_MUST_MATCH_PREVIEW');
 remove.preservePeerIds=['video'];
 const result=await timeline.execute(store,f.host,remove);
 assert.equal(result.status,'success',JSON.stringify(result));
 assert.deepEqual(f.items.map(item=>item.nodeId),['video','music']);
 assert.equal(f.items[0].start,1);
 assert.equal((await timeline.execute(store,f.host,remove)).replayed,true);
 assert.equal(f.calls(),1);
});

test('stale timeline removal preview and unexpected survivor mutation fail closed',async t=>{
 const {store}=workspace(t),f=timelineFixture(),request={action:'preview-remove',mode:'leave-gap',target,nodeIds:['audio']};
 const snapshot=await timeline.execute(store,f.host,request);
 const remove={...request,action:'remove',operationId:'remove-audio',previewRevision:snapshot.previewRevision,preservePeerIds:['video']};
 f.items[2].start=3;
 assert.equal((await timeline.execute(store,f.host,remove)).code,'STALE_REMOVE_PREVIEW');
 assert.equal(f.calls(),0);
 f.items[2].start=2;
 const original=f.handles.audio.remove;
 f.handles.audio.remove=(...args)=>{f.items[2].start=3;return original(...args);};
 assert.equal((await timeline.execute(store,f.host,remove)).code,'CLIP_REMOVE_ALTERED_OTHER_ITEMS');
 assert.equal(read(store.journal(target,remove.operationId)).status,'applying');
 assert.equal((await timeline.execute(store,f.host,remove)).code,'RECOVERY_REQUIRED');
});

test('OBS nominal rate is retained with the distinct average in probe diagnostics',()=>{
 assert.deepEqual(frameRates({r_frame_rate:'60/1',avg_frame_rate:'153/50'}),{fps:60,nominalFps:60,averageFps:3.06});
 assert.equal(frameRates({r_frame_rate:'1000/1',avg_frame_rate:'60/1'}).fps,60);
});

test('production export reports pending phase and only publishes validated media to selected output',async t=>{
 const {dir,root,store}=workspace(t),presetPath=path.join(dir,'output.epr'),outputPath=path.join(dir,'delivery.mp4');
 const target={sequenceId:'sequence',projectPath:path.join(dir,'fixture.prproj')};
 fs.writeFileSync(target.projectPath,'project');
 fs.writeFileSync(presetPath,'preset');
 let finish;
 const host=async(action,p)=>{
  if(action==='mediaEncoder'&&p.action==='target')return {ok:true,sessionId:'test-session'};
  assert.equal(action,'productionExport');
  assert.notEqual(p.outputPath,outputPath);
  await new Promise(resolve=>{finish=resolve;});
  fs.writeFileSync(p.outputPath,'mock rendered data');
  return {ok:true,duration:38,fps:60,rangeRestored:true};
 };
 const probe=async()=>({format:{duration:'38.0'},streams:[{codec_type:'video',width:1080,height:1920},{codec_type:'audio'}]});
 const p={action:'start',target,operationId:'export-1',presetPath,outputPath,range:{kind:'in-out',start:1,end:39},expect:{width:1080,height:1920,audioStreams:1}};
 assert.equal((await production.execute(store,host,{...p,outputPath:path.join(root,'inside.mp4')},probe)).code,'EXPORT_OUTPUT_MUST_BE_OUTSIDE_TOOLBOX');
 const pending=await production.execute(store,host,p,probe);
 assert.equal(pending.phase,'rendering');
 assert.equal(fs.existsSync(outputPath),false);
 const status={target,operationId:p.operationId,action:'status'};
 assert.equal((await production.execute(store,host,status)).status,'pending');
 finish();
 await new Promise(resolve=>setImmediate(resolve));
 const done=await production.execute(store,host,status);
 assert.equal(done.status,'success',JSON.stringify(done));
 assert.equal(done.height,1920);
 assert.equal(fs.readFileSync(outputPath,'utf8'),'mock rendered data');
 assert.equal((await production.execute(store,host,p,probe)).replayed,true);
});
