'use strict';
const assert=require('node:assert/strict'),test=require('node:test'),path=require('node:path'),os=require('node:os'),fs=require('node:fs');
const duck=require('../src/duck-audio.cjs'),{execute}=require('../src/precision.cjs');
const {Store}=require('../src/store.cjs'),mix=require('../src/inspect-mix.cjs');
const ticks=ms=>String(BigInt(ms)*254016000n);
const range=(a,b)=>({startTicks:ticks(a),endTicks:ticks(b)});
const prop={supported:true,varying:false,sample:.17782794,keys:[]};
function sample(){
 const clip={nodeId:'bb',type:'audio',disabled:false,track:2,...range(5000,10000),inPointTicks:ticks(2000),outPointTicks:ticks(7000)};
 const donor={...clip,nodeId:'cc',track:0,...range(5900,6600)};
 return {ok:true,clip,transition:false,locked:false,peers:[{info:donor}],links:['bb','cc'],index:0,
  baseline:JSON.stringify([clip,donor]),marks:{speed:1,reversed:0,components:[{matchName:'Internal Volume Stereo',properties:[{name:'Bypass'},{name:'Level'}]}]}};
}
const req={intervals:[range(6900,7350),range(6050,6850),range(4800,5400),range(9600,10040)],
 nodeId:'bb',reductionDb:6,attackMs:100,mergeGapMs:100,releaseMs:300,holdMs:100};
test('Ducking maps exact sequence ticks to trimmed source time, merges short pauses and clips both ends',()=>{
 const env=duck.make(sample(),req,prop),low=prop.sample*10**(-.3);
 assert.equal(env.summary.groupCount,3);
 assert.equal(env.keys.at(0).ticks,ticks(2000));assert.equal(env.keys.at(-1).ticks,ticks(7000));
 assert.ok(Math.abs(env.keys[0].value-low)<1e-8);
 assert.equal(env.keys.find(k=>k.ticks===ticks(2950)).value,prop.sample);
 assert.ok(Math.abs(env.keys.find(k=>k.ticks===ticks(3050)).value-low)<1e-8);
 assert.ok(Math.abs(env.keys.find(k=>k.ticks===ticks(4450)).value-low)<1e-8);
 assert.equal(env.summary.batchCount,1);
 assert.ok(env.keys.every((k,i)=>!i||BigInt(k.ticks)>BigInt(env.keys[i-1].ticks)));
 const clipped=duck.make(sample(),{...req,intervals:[range(5050,5300)]},prop);
 assert.ok(Math.abs(clipped.keys[0].value-(low+prop.sample)/2)<1e-8);
});
test('Enabled clip bounds require a different dialogue track, existing keys and unsupported timing protected',()=>{
 const p={...req,intervals:undefined,dialogueTrack:0};
 const old={...prop,varying:true,keys:[{ticks:ticks(2000),value:.1},{ticks:ticks(6900),value:.1}]};
 const plan=duck.make(sample(),p,old);
 assert.equal(plan.summary.intervalCount,1);assert.equal(plan.summary.retained,2);assert.equal(plan.keys[0].value,.1);
 assert.throws(()=>duck.make(sample(),{...p,dialogueTrack:2},old),/INVALID_DIALOGUE_TRACK/);
 assert.throws(()=>duck.make(sample(),{...req,dialogueTrack:0},old),/CHOOSE_INTERVALS/);
 assert.throws(()=>duck.make(sample(),p,{...old,keys:[{ticks:ticks(3000),value:.5}]}),/KEYS_PROTECTED/);
 assert.throws(()=>duck.make(sample(),p,{...old,keys:[old.keys[0],{...old.keys[1],value:.2}]}),/CURVE_PROTECTED/);
 for(const v of [{locked:true},{transition:true},{marks:{speed:2}},{marks:{speed:1,reversed:1}}])assert.throws(()=>duck.make({...sample(),...v},req,prop),/UNLOCKED/);
 assert.throws(()=>duck.make(sample(),{...req,intervals:[range(0,20)]},prop),/NO_DUCK_INTERSECTION/);
 assert.throws(()=>duck.make(sample(),{...req,attackMs:0},prop),/INVALID_DUCK/);
 assert.throws(()=>duck.make(sample(),{...req,reductionDb:Infinity},prop),/INVALID_DUCK/);
 assert.throws(()=>duck.make(sample(),{...req,intervals:[range(6000,5800)]},prop),/INVALID_DUCK_RANGE/);
});
function fixture(t,len=161){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'duck-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const store=new Store(root),target={projectPath:path.join(root,'A.prproj'),sequenceId:'seq'};
 const info=sample();info.clip.endTicks=ticks(2000000);info.clip.outPointTicks=ticks(1997000);
 const out={saves:0,requests:[],view:structuredClone(prop),info};
 const p={...req,target,operationId:'duck',action:'preview-duck',
  intervals:Array.from({length:len},(_,i)=>range(6000+1000*i,6250+1000*i))};
 out.run=extra=>execute(store,async n=>{
  if(n==='editProbe')return info;
  if(n==='projectTree')return {ok:true,project:{dirty:false},items:[]};
  if(n==='save'){out.saves++;return {ok:true}}
  throw Error(n);
 },{async call(verb,v){
  assert.equal(verb,'editor');
  if(v.action==='inspect-keys')return structuredClone(out.view);
  assert.equal(v.action,'set-keys');
  out.requests.push(v.keys.length);
  assert.equal(v.expectedMatchName,'Internal Volume Stereo');
  assert.deepEqual(v.guard.keys,out.view.keys);
  out.view.keys.push(...v.keys);out.view.varying=true;
  if(out.requests.length===out.fail)throw Error('UXP_RESULT_UNCERTAIN');
  return structuredClone(out.view);
 }},{...p,...extra});
 return out;
}
test('644 keys stay in one native operation, 2500 use 2000 + 500, replay after the save writes nothing',async t=>{
 for(const [length,sizes] of [[161,[644]],[625,[2000,500]]]){
  const f=fixture(t,length),preview=await f.run();
  assert.equal(preview.status,'success');assert.equal(preview.groupCount,length);assert.equal(f.saves,0);
  const apply={action:'duck-audio',previewRevision:preview.previewRevision};
  assert.equal((await f.run({...apply,reductionDb:8})).code,'EDIT_PREVIEW_CHANGED');
  assert.equal((await f.run(apply)).verified,true);
  assert.equal((await f.run(apply)).replayed,true);
  assert.deepEqual(f.requests,sizes);assert.equal(f.saves,1);
 }
 assert.equal((await fixture(t,1001).run()).code,'SPLIT_AUDIO_AUTOMATION');
});
test('A lost reply never replays a completed first volume transaction',async t=>{
 const f=fixture(t,625),p=await f.run();f.fail=2;
 const apply={action:'duck-audio',previewRevision:p.previewRevision};
 assert.equal((await f.run(apply)).status,'uncertain');
 assert.equal((await f.run(apply)).code,'RECOVERY_REQUIRED');
 assert.deepEqual(f.requests,[2000,500]);assert.equal(f.saves,0);
});

test('EBU R128 rejects missing proof, identifies silence and separates a decoded file from a matching mix',()=>{
 const output='Summary:\n Integrated loudness:\n I: -16.2 LUFS\n Loudness range:\n LRA: 2.0 LU\n True peak:\n Peak: -1.4 dBFS';
 const value=mix.parse(output);
 assert.equal(value.truePeakDbtp,-1.4);
 assert.equal(mix.compare(value,{targetLufs:-16,maxTruePeakDbtp:-1}).matches,true);
 assert.deepEqual(mix.compare(value,{targetLufs:-14,maxTruePeakDbtp:-2}).issues,['LOUDNESS','TRUE_PEAK']);
 assert.equal(mix.parse(output.replace('-1.4','-inf')).integratedLufs,null);
 assert.throws(()=>mix.parse('Summary:\n Peak: 0 dBFS'),/UNVERIFIED/);
 assert.throws(()=>mix.compare(value,{toleranceLu:0}),/INVALID_MIX/);
});
test('Legacy Level is a normalized scalar, mutually exclusive with gainDb. Mute stays separate',()=>{
 const {validate}=require('../src/engine.cjs');
 const apply=t=>validate({operationId:'x',target:{projectPath:'a.prproj',sequenceId:'seq'},destination:{kind:'seconds',seconds:0},
  clips:[{sourcePath:'a.mp4',in:0,out:1}],audio:{trackCount:1,tracks:[{index:0,...t}]}});
 assert.ok(apply({gainDb:-6,mute:false}));assert.ok(apply({level:.2}));
 for(const row of [{level:1,gainDb:0},{level:2},{level:-6},{level:.5,remove:true}])assert.throws(()=>apply(row),/audio track/);
});
