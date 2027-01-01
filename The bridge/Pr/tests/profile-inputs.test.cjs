'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),path=require('node:path');
const {schemas}=require('../../shared/schemas/catalog.cjs'),Ajv=require('../../Mcp/node_modules/ajv');
const ajv=new Ajv({strict:false,ownProperties:true}),revisions='a'.repeat(64);
const source=fs.readFileSync(path.resolve(__dirname,'live-profiles.cjs'),'utf8');
const profiles=['base','link','roll','slide','ripple-trim','close-gaps','nest','markers','audio','surround','sequence','effects','proxy','transitions','native-probe','speed','source-markers','partial-nest','channel-map','angles','multitrack','middle-effects','transcript-import','mogrt-text','qe-apply-rate','qe-apply-reverse'];
async function fixture(clockTest=false){
 const root=__dirname,scratch=path.join(root,'One time use things');
 const media=new Map(),operations=new Set(),events=[];
 let open=null,created=0,count=0,proxy=false,linked=null;
 const file={copyFileSync:(_,d)=>media.set(d,'fixture'),constants:{COPYFILE_EXCL:1},realpathSync:k=>k,statSync:k=>({isFile:()=>media.has(k)}),mkdtempSync:k=>k+'abc123',
  readFileSync:k=>media.get(k),writeFileSync:(k,v)=>media.set(k,v),appendFileSync:(k,v)=>media.set(k,(media.get(k)||'')+v)};
 media.set(path.join(root,'Tools','tools.json'),JSON.stringify({ffmpeg:'bin/ffmpeg'}));
 const tr={state:async()=>({connected:true,uxpReady:true,sessionId:'id',workspace:open?'activeSequence':'empty'}),close(){},request:async(_,route,input)=>{
  if(route==='/project')return {status:'success',unsavedDocument:false,...open};
  if(route==='/health')return {status:'success',uxpReady:true,uxpVersion:'0.5.11'};
  if(route==='/batch'){
   assert.equal(input.clips.length,1);assert.equal(input.clips[0].in,0);assert.equal(input.clips[0].out,6);
   assert.equal(input.target.documentId,open.documentId);
   const end='1524096000000';
   linked=['video','audio'].map((type,i)=>({type,nodeId:i?'A':'V',links:[i?'V':'A'],speed:1,reversed:false,
    startTicks:'0',endTicks:end,inPointTicks:'0',outPointTicks:end,limit:end}));
   const bytes='assembled-'+count;media.set(open.projectPath,bytes);
   return {status:'success',verified:true,saveEvidence:{after:{sha256:require('node:crypto').createHash('sha256').update(bytes).digest('hex')}}};
  }
  if(route==='/advanced')return {status:'success',enabled:proxy};
  if(route==='/timeline')return {status:'success',items:[{nodeId:'V1'}]};
  if(route==='/effects')return {status:'success',items:['AE.ADBE Gaussian Blur 2','AE.ADBE Invert']};
  throw Error('UNEXPECTED_TEST_CALL');
 }};
 async function invoke(_,p){
  const def=schemas[p.action];
  assert.ok(def,'MISSING_SCHEMA_'+p.action);
  assert.ok(ajv.validate(def.inputSchema,p.input),p.action+' '+ajv.errorsText());
  assert.ok(!operations.has(p.operationId));operations.add(p.operationId);
  const r={revision:revisions,verified:true,saved:true,previewRevision:revisions,eligible:true};
  if(p.action==='pr.project.create'){
   created++;assert.equal(open,null);
   open={projectPath:p.target.projectPath,documentId:'doc',dirty:null,projectCount:1,lastSavedAt:new Date().toISOString()};
   media.set(open.projectPath,'project');r.documentId='doc';
  }
  if(p.action==='pr.project.create-bin')r.item={id:'sources'};
  if(p.action==='pr.sequence.create-empty'){
   linked=null;
   open.activeSequenceId='seq'+(++count);
   r.sequence={sequenceId:open.activeSequenceId};
  }
  if(def.scope==='sequence')assert.equal(p.target.sequenceId,open.activeSequenceId);
  if(p.action==='pr.advanced.inspect'){
   r.timebase='8467200000';r.effects=[0,1,2].map(i=>({index:i,parameters:[],matchName:String(i)}));r.hasTranscript=false;r.canImport=true;
   r.items=['video','audio'].flatMap(type=>[1,2,3].map(n=>({type,nodeId:(type==='video'?'V':'A')+n,master:'fixture-source',track:0})));
   if(linked)r.items=structuredClone(linked);
  }
  if(p.operationId.endsWith('-stack'))r.items.push({type:'video',nodeId:'V4',track:1});
  if(p.action==='pr.library.inspect')r.sequence={maximumBitDepth:false,settingsSupport:{writable:['maximumBitDepth']}};
  if(p.action==='pr.precision.inspect-speed')Object.assign(r,{readSpeed:true,readReverse:true});
  if(p.action==='pr.markers.findOne'){r.startTicks=String(39n*8467200000n);r.endTicks=String(42n*8467200000n);}
  if(p.action==='pr.markers.list'){
   r.total=p.input.fromTicks?2:0;
   r.items=Array.from({length:r.total},()=>({name:p.operationId.split('-')[1]+' sample'}));
  }
  if(p.action==='pr.batch.insert'&&p.input.audio?.channelMap)r.channelRouting=[{channelMap:p.input.audio.channelMap,verified:true}];
  if(p.input.edit?.mode==='reorder-effects')r.effects=p.input.edit.order.concat(2).map(i=>({matchName:String(i)}));
  if(p.action==='pr.timeline.place')r.items=[{nodeId:'graphic',type:'video'}];
  if(p.action==='pr.parameters.inspect')r.components=[{index:2,properties:[{index:1,name:'Source Text'}]}];
  if(p.action==='pr.advanced.inspect'&&p.input.mode==='text')r.uniform=true;
  if(p.input.edit?.mode==='text')r.text=p.input.edit.text;
  if(p.input.edit?.mode==='speed')Object.assign(r,{readback:[{},{}],rate:p.input.edit.rate,reversed:p.input.edit.reversed});
  if(p.input.edit?.useQE===true){
   const {rate,reversed,maintainAudioPitch}=p.input.edit;
   if(!clockTest)assert.equal(rate,reversed?1:2);
   assert.equal(maintainAudioPitch,false);assert.equal(p.target.documentId,open.documentId);
   const durationTicks=String(1524096000000000000n/BigInt(Math.round(rate*1e6)));
   r.plan={durationTicks,adapter:'qe-linked-speed',build:'27.0.1.7',rippleEdit:false};
   if(p.action==='pr.advanced.apply'){
    assert.equal(p.input.previewRevision,revisions);
    linked=linked.map(row=>({...row,speed:rate,reversed,endTicks:durationTicks,outPointTicks:durationTicks}));
    Object.assign(r,{readback:structuredClone(linked),adapter:r.plan.adapter,checkpointId:'checkpoint'});
    media.set(open.projectPath,'saved-'+count);
   }
  }
  if(p.input.edit?.mode==='transcript')r.words=[{text:'Fixture'}];
  if(p.action==='pr.advanced.proxy-status')r.enabled=proxy;
  if(p.action==='pr.advanced.set-proxy'){assert.equal(proxy,p.input.expected);proxy=p.input.enabled;}
  if(p.action==='pr.markers.add'){r.startTicks=String(35n*8467200000n);r.guid='marker';}
  return {status:'success',result:r};
 }
 const trials=[];
 const bindings={'./transport.cjs':tr,'./bridge-client.cjs':{invoke},'./policy.cjs':{scratch},
  './qualification.cjs':{speedTrial({worker,projectPath,rate,reversed}){
   assert.equal(worker,'0.5.11');assert.equal(projectPath,open.projectPath);
   const item={rate,reversed};trials.push(item);
   return {pass(proof){
    assert.equal(proof.frames,180/rate);assert.ok(proof.audioVerified&&proof.videoVerified);
    assert.equal(proof.target.projectPath,open.projectPath);assert.equal(proof.target.sequenceId,open.activeSequenceId);
    assert.match(proof.operationId,/-render$/);assert.equal(proof.sha256,revisions);item.passed=true;
   },
    close(){item.closed=true;}};
  }}};
 async function run(args){
  const process={env:{SK_TEST_MOGRT:path.join(root,'fixture.mogrt')},argv:['node','harness',root,...args]};
  await vm.runInNewContext(source,{process,console:{log:row=>events.push(JSON.parse(row))},require(name){
   if(name==='./qe-clock.cjs'){
    const clock=require(name);
    return {...clock,settings:()=>({}),measure:()=>({}),render:async({profile})=>{
     if(clockTest==='bad')throw Error('CLOCK_FRAME_COUNT');
     return {frames:180/clock.modes[profile][0],audioVerified:true,videoVerified:true,sha256:revisions};
    }};
   }
   if(name==='node:fs')return file;
   if(name==='node:module')return {createRequire:()=>k=>bindings[k]};
   if(name==='node:child_process')return {execFileSync:(_,args)=>media.set(args.at(-1),'generated')};
   return require(name);
  }});
  return process.exitCode||0;
 }
 if(clockTest){
  const status=await run(['--new','qe-clock-half','qe-clock-doubleback']);
  if(clockTest==='bad'){
   assert.equal(status,1);assert.equal(events.at(-1).code,'CLOCK_FRAME_COUNT');
   assert.deepEqual(trials,[{rate:0.5,reversed:false,closed:true}]);
  }else{
   assert.equal(status,0,JSON.stringify(events.at(-1)));assert.equal(created,1);
   assert.deepEqual(trials,[{rate:0.5,reversed:false,passed:true,closed:true},{rate:2,reversed:true,passed:true,closed:true}]);
  }
  return;
 }
 const status=await run(['--new',...profiles]);
 assert.equal(status,0,JSON.stringify(events.at(-1)));
 assert.equal(created,1);assert.equal(count,profiles.length);assert.equal(proxy,false);
 assert.deepEqual(events.filter(e=>e.name==='saved-active').map(e=>e.profile),profiles);
 const first={...open};assert.equal(await run(['--reuse',open.projectPath,open.documentId,open.activeSequenceId,'roll']),0,JSON.stringify(events.at(-1)));
 assert.equal(created,1);assert.equal(count,profiles.length+1);
 assert.equal(await run(['--reuse',open.projectPath,open.documentId,first.activeSequenceId,'base']),1);
 open.dirty=true;
 assert.equal(await run(['--reuse',open.projectPath,open.documentId,open.activeSequenceId,'base']),1);
 assert.equal(await run(['--new','base']),1);
 assert.equal(count,profiles.length+1);
}
test('the opt-in profile runner uses valid hybrid inputs, one document, independent sequences and guarded reuse',()=>fixture());
test('clock profiles are isolated per operation and qualify only decoded output',()=>fixture('good'));
test('clock failure closes the qualification scope without a receipt or further edits',()=>fixture('bad'));
