'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {execute}=require('../src/advanced.cjs');
const {snapshot}=require('../src/persistence.cjs');
const {read,hash}=require('../src/store.cjs');
const end='1524096000000';
const signature=['number','string','boolean','boolean','boolean'];
function scenario(t,profile='qe-rate'){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'qe-proof-'));
 t.after(()=>fs.rmSync(root,{force:true,recursive:true}));
 const first=path.join(root,'One time use things'),dir=path.join(first,'pr-advanced-profiles-YgA2a1');
 fs.mkdirSync(dir,{recursive:true});
 const source=path.join(dir,'fixture.mp4'),file=path.join(dir,'Fixture.prproj');
 fs.writeFileSync(source,'mock');fs.writeFileSync(file,'<PremiereData>fixture</PremiereData>');
 fs.writeFileSync(path.join(dir,'fixture.json'),JSON.stringify({projectPath:file,source,operationPrefix:path.basename(dir)}));
 const savedHash=snapshot(file).sha256,run='ff11223344',target={projectPath:file,documentId:'doc',sequenceId:'seq'};
 const test={run,profile,savedHash};
 const id='pr-'+run+'-'+profile;
 const p={target,fixtureTest:test,action:'apply',operationId:id+'-fixture-speed'};
 const mock={writes:0,saves:0,checkpoints:0,signature:[...signature],audioSignature:[...signature],partial:false,build:7};
 const rows=['video','audio'].map((type,k)=>({nodeId:k?'a':'v',master:'m',links:k?['v']:['a'],type,track:0,sourcePath:source,
  startTicks:'0',endTicks:end,inPointTicks:'0',outPointTicks:end,limit:end,locked:false,transition:false,disabled:false,speed:1,reversed:false}));
 const data={ok:true,items:rows,markers:[],tracks:[],timebase:'8467200000'};
 const store={lock:()=>()=>{},root,workspace:()=>dir,useJobPaths:true,journal:(_,job)=>path.join(root,job+'.json'),
  checkpoint(fn){mock.checkpoints++;return {disk:snapshot(fn),checkpointId:'cp'};}};
 fs.writeFileSync(store.journal(target,id+'-assemble'),JSON.stringify({target,status:'complete',lastSaved:0,
  receipts:[{items:rows}],saveEvidence:{documentId:'doc',after:{sha256:savedHash}}}));
 const qe=type=>{
  const generation=mock.writes,index=type==='video'?0:1;
  return {type:'Clip',start:{ticks:'0'},end:{ticks:rows[index].endTicks},get reflect(){
  return {methods:[{name:'setSpeed',arguments:(index?mock.audioSignature:mock.signature).map(dataType=>({dataType}))}]};
 },setSpeed(value,duration,reverse,pitch,ripple){
  assert.equal(generation,mock.writes,'stale QE handle');assert.equal(index,mock.writes);
  mock.writes++;assert.ok(value>=0.1&&value<=10);assert.equal(typeof reverse,'boolean');
  assert.equal(pitch,false);assert.equal(ripple,false);
  assert.equal(duration,String(Math.round(Number(end)*1e6/Math.round(value*1e6))));
  if(index&&mock.partial)return true;
  for(const r of mock.autoLinked?rows:[rows[index]]){
   if(!mock.staleEnds&&(!mock.staleAudio||r.type==='video'))r.endTicks=duration;
   r.speed=value;r.reversed=reverse;
   if(!mock.wrongOut)r.outPointTicks=duration;
   if(mock.sourceDelta){r.outPointTicks=String(BigInt(end)+BigInt(mock.sourceDelta));r.speed=0.10000000149012;}
  }
  if(mock.breakLink)rows[1].links=[];
  if(mock.rateDrift)rows[1].speed-=0.00001;
  if(mock.bothDrift)for(const r of rows)r.speed=value+0.00009;
  if(mock.mixedOut)rows[1].outPointTicks=end;
  if(mock.single)for(const r of rows)r.speed=Number(Math.fround(value).toPrecision(14));
  if(mock.shiftStart)rows[1].startTicks='1';
  if(mock.sourceChanged)rows[1].master='changed';
  if(mock.changedSignature)mock.audioSignature[1]='object';
  return !mock.rejected;
 }};
 };
 const app={version:'27.0.1',get build(){return mock.build;},project:{path:file,documentID:'doc'},projects:{numProjects:1}};
 const projectItem={getMediaPath:()=>source,isSequence:()=>false,isMergedClip:()=>false,isMulticamClip:()=>false,isOffline:()=>false,hasProxy:()=>false};
 const context={app,Time:function(){},PrBridgeHost:{target:()=>({name:'SK '+run+' '+profile}),all:()=>rows},
  PrBridgeEditing:{find:(_,nodeId)=>{
   const row=rows.find(r=>r.nodeId===nodeId);
   return {type:row.type,clip:{nodeId,projectItem,components:{numItems:0},get end(){return {ticks:row.endTicks};},
    set end(t){
     (mock.extensions??=[]).push(row.nodeId);
     if(!mock.rejectExtension)row.endTicks=t.ticks;
     if(mock.autoExtend)rows[1].endTicks=t.ticks;
    }}};
  }},
  PrBridgeTracks:{same:(a,b)=>hash(a)===hash(b),track:(_,type)=>({numItems:1,getItemAt:()=>qe(type)}),qe:()=>null}};
 vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../host/base.jsx'),'utf8'),context);
 vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../host/advanced.jsx'),'utf8'),context);
 context.PrBridgeAdvanced.verifiedSpeedRules=['27.0.1.7'];
 context.PrBridgeAdvanced.state=()=>structuredClone(data);
 const host=async(action,q)=>{
  if(action==='projectTree')return {ok:true,project:{dirty:false,documentId:'doc',projectCount:1,activeSequenceId:'seq'}};
  if(action==='advancedRead')return structuredClone(data);
  if(action==='advancedFixtureSpeed')return context.PrBridgeAdvanced.fixtureSpeed(q);
  if(action==='advancedApply'){
   const wire=context.PrBridgeJSON.parse(JSON.stringify(q));
   assert.equal(wire.work.useQE,true);assert.equal(wire.work.maintainAudioPitch,false);assert.equal(wire.work.rippleEdit,false);
   assert.ok(wire.work.rate>=0.1&&wire.work.rate<=10);assert.equal(typeof wire.work.reversed,'boolean');
   return context.PrBridgeAdvanced.apply(wire);
  }
  if(action==='advancedContext')return {ok:true,clip:{expected:structuredClone(rows.find(r=>r.nodeId===q.nodeId))}};
  if(action==='save'){
   mock.saves++;fs.writeFileSync(file,'<PremiereData>changed</PremiereData>');
   if(mock.afterSaveDrift)rows[1].speed-=0.00001;
   return {ok:true,saveEvidence:{documentId:'doc',after:snapshot(file)}};
  }
  throw Error(action);
 };
 const uxp={heartbeat:()=>({workerVersion:'0.5.11'})};
 const ordinary=(overrides={})=>execute({...store,useJobPaths:false},host,uxp,{target,action:'preview',operationId:'ordinary',
  edit:{mode:'speed',nodeId:'v',rate:profile==='qe-rate'?2:1,reversed:profile==='qe-reverse',useQE:true},...overrides});
 return {mock,call:()=>execute(store,host,null,p),record:()=>read(store.journal(target,p.operationId)),p,store,file,
  ordinary,rows};
}
for(const mode of ['qe-rate','qe-reverse'])test('QE fixture restricts '+mode+' to an exact verified generated linked pair',async t=>{
 const {mock,call,record}=scenario(t,mode);
 const r=await call();
 assert.ok(r.verified,r.code);assert.equal(mock.writes,2);assert.equal(mock.saves,1);assert.equal(mock.checkpoints,1);
 assert.equal(r.before.length,2);assert.equal(r.after.length,2);
 assert.ok(r.after.every(row=>row.outPointTicks===(mode==='qe-rate'?'762048000000':end)));
 assert.equal(record().status,'complete');await call();assert.equal(mock.writes,2);
});
test('QE stage refuses ambiguous signatures, unrelated roots and changed saved data before mutation',async t=>{
 const a=scenario(t);a.mock.signature[1]='object';
 assert.equal((await a.call()).code,'QE_SIGNATURE_UNVERIFIED');assert.equal(a.mock.writes,0);
 const b=scenario(t);b.store.root=path.dirname(b.store.root);
 assert.equal((await b.call()).code,'QE_OUTSIDE_TEST_PROJECT');assert.equal(b.mock.writes,0);
 const c=scenario(t);fs.appendFileSync(c.file,' ');
 assert.equal((await c.call()).code,'QE_SAVED_TEST_INSERT_REQUIRED');assert.equal(c.mock.writes,0);
 const d=scenario(t);d.mock.audioSignature[2]='object';
 assert.equal((await d.call()).code,'QE_SIGNATURE_UNVERIFIED');assert.equal(d.mock.writes,0);
 const e=scenario(t);e.mock.build=8;
 assert.equal((await e.call()).code,'QE_SPEED_BUILD_UNQUALIFIED');assert.equal(e.mock.writes,0);
});
test('unmodified audio after a QE picture edit is captured and never saved or retried',async t=>{
 const {mock,call,record}=scenario(t);mock.partial=true;
 const result=await call();assert.equal(result.status,'uncertain',result.code);
 assert.equal(result.after[1].speed,1);assert.equal(result.after[0].speed,2);assert.equal(mock.saves,0);
 assert.equal(record().checkpointId,'cp');await call();assert.equal(mock.writes,2);
});
test('a linked audio change is never applied twice',async t=>{
 const {mock,call}=scenario(t);mock.autoLinked=true;
 const r=await call();assert.ok(r.verified,r.code);assert.equal(mock.writes,1);
});
test('slow motion extends stale ends without a second speed mutation of linked audio',async t=>{
 t.mock.method(require('../src/media.cjs'),'probeFile',async()=>streams());
 for(const [params,writes,extensions] of [
  [{autoLinked:true,staleAudio:true},1,['a']],
  [{autoLinked:true,staleEnds:true},1,['v','a']],
  [{autoLinked:true,staleEnds:true,autoExtend:true},1,['v']],
  [{staleEnds:true},2,['v','a']],
  [{autoLinked:true,staleEnds:true,wrongOut:true},1,['v','a']]
 ]){
  const {mock,ordinary}=scenario(t);
  Object.assign(mock,params);
  const edit={mode:'speed',nodeId:'v',useQE:true,rate:0.5,reversed:false};
  const preview=await ordinary({edit});assert.equal(preview.eligible,true,preview.code);
  const receipt=await ordinary({edit,action:'apply',previewRevision:preview.previewRevision});
  assert.ok(receipt.verified,receipt.code);assert.equal(mock.saves,1);
  assert.equal(mock.writes,writes);assert.deepEqual(mock.extensions,extensions);
  assert.ok(receipt.readback.every(r=>r.speed===0.5&&r.endTicks==='3048192000000'));
 }
});
test('forward tenth can extend stale video and audio only for one tick of source rounding',async t=>{
 t.mock.method(require('../src/media.cjs'),'probeFile',async()=>streams());
 const rules=require('../../shared/qualification.cjs');
 t.mock.method(rules,'recorded',operation=>operation==='qeLinkedSpeed');
 for(const sourceDelta of [-1,-2,1]){
  const {mock,ordinary}=scenario(t);
  Object.assign(mock,{staleEnds:true,sourceDelta});
  const edit={mode:'speed',nodeId:'v',useQE:true,rate:0.1,reversed:false};
  const preview=await ordinary({edit});assert.equal(preview.eligible,true,preview.code);
  const receipt=await ordinary({edit,action:'apply',previewRevision:preview.previewRevision});
  if(sourceDelta===-1){
   assert.ok(receipt.verified,receipt.code);assert.equal(mock.saves,1);
   assert.deepEqual(mock.extensions,['v','a']);assert.equal(mock.writes,2);
   assert.ok(receipt.readback.every(r=>r.endTicks==='15240960000000'&&r.outPointTicks==='1524095999999'));
  }else{
   assert.equal(receipt.status,'uncertain');assert.equal(mock.saves,0);
   assert.equal(mock.writes,1);assert.equal(mock.extensions,undefined);
  }
 }
});
test('native comparison accepts binary32 readback but refuses matching wrong rates or different source boundaries',async t=>{
 t.mock.method(require('../src/media.cjs'),'probeFile',async()=>streams());
 t.mock.method(require('../../shared/qualification.cjs'),'recorded',operation=>operation==='qeLinkedSpeed');
 for(const [rate,fault] of [[0.1,'bothDrift'],[0.1,'mixedOut'],[0.1,'single'],[10,'single']]){
  const {mock,ordinary}=scenario(t);
  Object.assign(mock,{autoLinked:true,[fault]:true});
  const edit={mode:'speed',nodeId:'v',useQE:true,rate,reversed:false};
  const preview=await ordinary({edit});assert.equal(preview.eligible,true,preview.code);
  const receipt=await ordinary({edit,action:'apply',previewRevision:preview.previewRevision});
  if(fault==='single'){assert.ok(receipt.verified,receipt.code);assert.equal(mock.saves,1)}
  else{assert.equal(receipt.status,'uncertain',fault);assert.equal(mock.saves,0)}
 }
});
test('partial speed, corrupt identity or post-save drift requires reconciliation and cannot replay',async t=>{
 t.mock.method(require('../src/media.cjs'),'probeFile',async()=>streams());
 for(const fault of ['rejectExtension','sourceChanged','rateDrift','shiftStart','rejected','afterSaveDrift']){
  const {mock,ordinary,store}=scenario(t);
  Object.assign(mock,{autoLinked:true,staleEnds:true,[fault]:true});
  const edit={mode:'speed',nodeId:'v',useQE:true,rate:0.5,reversed:false};
  const preview=await ordinary({edit});
  const input={edit,action:'apply',previewRevision:preview.previewRevision};
  const receipt=await ordinary(input);
  assert.equal(receipt.status,'uncertain',fault);assert.equal(receipt.reconciliationRequired,true,fault);
  const log=read(store.journal(null,'ordinary'));
  assert.equal(log.reconciliationRequired,true);assert.equal(log.checkpointId,'cp');
  assert.equal(log.status,'uncertain');assert.equal(log.code,receipt.code);
  assert.equal(mock.saves,fault==='afterSaveDrift'?1:0);
  if(fault==='sourceChanged'||fault==='shiftStart'||fault==='rateDrift')assert.equal(mock.extensions,undefined);
  assert.equal((await ordinary(input)).code,'RECOVERY_REQUIRED');
  assert.equal(mock.writes,1);
 }
});
test('wrong out point, broken link or changed signature halts before an audio write',async t=>{
 for(const flag of ['wrongOut','breakLink','changedSignature']){
  const {mock,call}=scenario(t);mock[flag]=true;
  const r=await call();assert.equal(r.status,'uncertain');assert.equal(mock.writes,1);assert.equal(mock.saves,0);
 }
});
function streams(){
 return {streams:[
  {codec_type:'video',start_pts:0,duration_ts:180,time_base:'1/30',avg_frame_rate:'30/1',r_frame_rate:'30/1',nb_frames:'180'},
  {codec_type:'audio',channels:2,start_pts:0,duration_ts:288000,time_base:'1/48000'}
 ]};
}
test('ordinary QE edits require separate build qualification, matching source and exact preview',async t=>{
 const media=streams();
 t.mock.method(require('../src/media.cjs'),'probeFile',async()=>media);
 for(const mode of ['qe-rate','qe-reverse']){
  const {mock,ordinary}=scenario(t,mode);
  mock.build=8;
  const blocked=await ordinary();
  assert.equal(blocked.eligible,false);assert.equal(blocked.plan.reason,'QE_SPEED_BUILD_UNQUALIFIED');
  assert.equal(mock.writes,0);assert.equal(mock.checkpoints,0);
  mock.build=7;
  const preview=await ordinary();assert.equal(preview.eligible,true,preview.code);
  assert.equal(mock.writes,0);assert.equal(mock.checkpoints,0);
  const stale=await ordinary({action:'apply',previewRevision:'wrong'});
  assert.equal(stale.code,'PREVIEW_REQUIRED_OR_CHANGED');assert.equal(mock.writes,0);
  const apply={action:'apply',previewRevision:preview.previewRevision};
  const result=await ordinary(apply);
  assert.ok(result.verified,result.code);assert.equal(result.readback.length,2);
  assert.equal(result.rate,mode==='qe-rate'?2:1);assert.equal(result.reversed,mode==='qe-reverse');
  assert.equal(mock.saves,1);assert.equal(mock.checkpoints,1);assert.equal(mock.writes,2);
  assert.equal((await ordinary(apply)).replayed,true);assert.equal(mock.writes,2);
 }
});
test('ordinary QE edits reject trimmed or mismatched source media before a checkpoint',async t=>{
 const media=streams();
 t.mock.method(require('../src/media.cjs'),'probeFile',async()=>media);
 const {mock,ordinary,rows}=scenario(t);
 media.streams[1].duration_ts++;
 assert.equal((await ordinary()).code,'QE_SOURCE_LENGTH_UNVERIFIED');
 for(const row of rows)row.limit=String(BigInt(end)+8467200000n);
 assert.equal((await ordinary()).code,'QE_FULL_SOURCE_REQUIRED');
 assert.equal(mock.checkpoints,0);assert.equal(mock.writes,0);
});
test('ordinary QE rejects out-of-range speed and pitch corrections while allowing general whole-frame speeds',async t=>{
 const media=streams();
 t.mock.method(require('../src/media.cjs'),'probeFile',async()=>media);
 const {mock,ordinary}=scenario(t);
 const edit={mode:'speed',nodeId:'v',useQE:true,rate:2,reversed:false,maintainAudioPitch:false};
 for(const extra of [{rate:0.05},{rate:15},{maintainAudioPitch:true}]){
  assert.equal((await ordinary({edit:{...edit,...extra}})).code,'QE_SPEED_MODE');
 }
 for(const valid of [{rate:0.5},{rate:1.5},{rate:3},{rate:2,reversed:true}]){
  const p=await ordinary({edit:{...edit,...valid}});
  assert.equal(p.eligible,true,p.code);
 }
 assert.equal(mock.checkpoints,0);assert.equal(mock.writes,0);
});
