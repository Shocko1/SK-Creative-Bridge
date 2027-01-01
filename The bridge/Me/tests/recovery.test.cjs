'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {execute,resume,stalled}=require('../bridge.cjs');
const {Store,read,atomic}=require('../../Pr/src/store.cjs');
const {presets}=require('../presets.cjs');
const {plan}=require('../transfer.cjs');
const delivery=require('../delivery.cjs');
function fixture(t){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'sk-ame-review-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const root=path.join(dir,'toolbox');
 fs.mkdirSync(root);
 const store=new Store(root);
 const target={projectPath:path.join(dir,'مصر & cut.prproj'),sequenceId:'timeline'};
 fs.writeFileSync(target.projectPath,'project');
 const presetPath=path.join(dir,'1.epr'),outputPath=path.join(dir,'motion & حركة.mp4');
 fs.writeFileSync(presetPath,'<PresetName>Identical</PresetName>');
 const request={action:'enqueue',operationId:'demo',target,presetPath,outputPath,range:{kind:'full'}};
 const status={action:'status',operationId:'demo',target};
 const journal=store.journal(target,'demo');
 const sessionId='run1';
 const f={dir,root,request,status,journal,store,submissions:0};
 const probe=async()=>({format:{duration:2},streams:[{codec_type:'video',width:1080,height:1920}]});
 const host=async(_,p)=>{
  if(p.action==='capabilities')return {ok:true,sessionId};
  if(p.action==='target')return f.targetError?{ok:false,code:f.targetError}:{ok:true,sessionId,dirty:false};
  if(p.action==='submit'){
   f.submissions++;
   f.receipt={ok:true,jobId:'91',sessionId,monitorId:p.monitorId,outputPath:p.outputPath,phase:'queued',duration:2,fps:25,rangeRestored:true};
   if(f.lost)throw Error('DISCONNECTED');
  }
  if(p.action==='status'&&f.down)throw Error('OFFLINE');
  return f.receipt;
 };
 f.check=p=>execute(store,host,p,probe);
 f.complete=()=>{f.receipt.phase='completed';fs.writeFileSync(f.receipt.outputPath,'media content');};
 f.host=host;f.probe=probe;
 return f;
}
test('lost submit receipt reattaches by monitor, session and path without starting another job',async t=>{
 const f=fixture(t);f.lost=true;
 assert.equal((await f.check(f.request)).observationError.code,'DISCONNECTED');
 f.down=true;
 assert.equal((await f.check(f.status)).observationError.code,'OFFLINE');
 f.down=false;
 assert.equal((await f.check(f.request)).jobId,'91');
 assert.equal(f.submissions,1);
 f.receipt.sessionId='wrong';
 assert.equal((await f.check(f.status)).code,'AME_RECEIPT_MISMATCH');
 assert.equal(f.submissions,1);
});
test('observer starts from disk more than six hours later without a second submit',async t=>{
 const f=fixture(t);
 await f.check(f.request);
 const old=read(f.journal);
 old.lastProgressAt=Date.now()-8*3600e3;atomic(f.journal,old);
 assert.equal(stalled(old),true);
 delete require.cache[require.resolve('../bridge.cjs')];
 const restarted=require('../bridge.cjs');
 f.complete();
 assert.equal(restarted.resume(f.store,f.host,f.probe),1);
 for(let n=0;n<60&&read(f.journal).status!=='complete';n++)await new Promise(resolve=>setTimeout(resolve,50));
 assert.equal(read(f.journal).status,'complete');
 assert.equal(f.submissions,1);
});
test('report failure keeps successful silent video published and replays after lost publication reply',async t=>{
 const f=fixture(t);
 f.store.report=()=>{throw Error('DISC_FULL');};
 await f.check(f.request);f.complete();
 const result=await f.check(f.status);
 assert.equal(result.verified,true);
 assert.equal(result.audioStreams,0);
 assert.equal(result.warning,'EXPORT_REPORT_WRITE_FAILED');
 assert.match(result.sha256,/^[a-f0-9]{64}$/);
 const j=read(f.journal);
 fs.mkdirSync(path.dirname(j.renderPath),{recursive:true});
 j.status='ready';atomic(f.journal,j);
 assert.equal((await f.check(f.request)).verified,true);
 assert.equal(f.submissions,1);
 fs.writeFileSync(j.outputPath,'media Content');
 assert.equal((await f.check(f.status)).code,'EXPORT_OUTPUT_CHANGED');
});
test('ownership preflight rejects target drift before staging, reserves one output, and detects changed presets',async t=>{
 const f=fixture(t);
 f.targetError='SEQUENCE_TARGET_MISMATCH';
 assert.equal((await f.check(f.request)).code,f.targetError);
 assert.equal(fs.readdirSync(f.dir).some(n=>n.startsWith('.sk-')),false);
 f.targetError=null;
 fs.copyFileSync(f.request.presetPath,path.join(f.dir,'2.epr'));
 const catalog=await presets({name:'Identical'},[{dir:f.dir,source:'user'}]);
 assert.equal(catalog.ambiguous,true);assert.equal(catalog.total,2);
 fs.appendFileSync(f.request.presetPath,'changed');
 assert.equal((await f.check({...f.request,presetSha256:catalog.items[0].sha256})).code,'EXPORT_PRESET_CHANGED');
 await f.check(f.request);
 assert.equal((await f.check({...f.request,operationId:'other'})).code,'EXPORT_OUTPUT_RESERVED');
 assert.equal(f.submissions,1);
});
test('mismatched dimensions retain expected and observed values, and isolate output',async t=>{
 const f=fixture(t);
 await f.check({...f.request,expect:{width:1920}});f.complete();
 const r=await f.check(f.status);
 assert.equal(r.code,'EXPORT_FRAME_SIZE_MISMATCH');assert.equal(r.details.observed.width,1080);
 assert.equal(fs.existsSync(r.recoveryOutputPath),true);assert.equal(fs.existsSync(f.request.outputPath),false);
});
test('separate A/C across unselected time and across a partially occupied disabled middle track',()=>{
 const clips=[{nodeId:'a',track:0,start:0,end:6,linkedAudio:['x','y','z']},{nodeId:'b',track:1,start:2,end:4,disabled:true},
 {nodeId:'c',track:2,start:0,end:6,blend:'Multiply'}];
 const p={clips,nodeIds:['a','c']};
 const r=plan(p);
 assert.deepEqual(r.groups.map(g=>g.visibleDuration),[6,6]);assert.equal(r.groups[0].linkedAudio.length,3);
 assert.deepEqual(r.intervals.map(i=>i.intervening),[[],['b'],[]]);
 assert.equal(plan({...p,singleCompRequired:true}).code,'Z_ORDER_SANDWICH_CONFLICT');
 const horizontal=plan({clips:clips.map((c,i)=>({...c,track:0,start:i*2,end:i*2+2})),nodeIds:p.nodeIds});
 assert.deepEqual(horizontal.interveningNodeIds,['b']);assert.equal(horizontal.groups.length,2);
});
test('reverse timing flips handles at 2x without claiming native application',()=>{
 const r=plan({clips:[{nodeId:'cut',track:0,start:3,end:8,sourceIn:10,sourceOut:20,sourceDuration:60,reverse:true,speed:2}],nodeIds:['cut']});
 assert.deepEqual(r.groups[0].workArea,{start:20,duration:5});
 assert.equal(r.groups[0].postH,5);assert.equal(r.groups[0].stretch,-50);assert.equal(r.readOnly,true);
});

