'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {inspect,intervals,verifySync,mapPoint,evaluate}=require('../src/source-time.cjs');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),{execFileSync}=require('node:child_process');
const TPS=254016000000n;
test('covers distant cuts, avoiding overlapping seeks and impossible clip points',()=>{
 const windows=intervals(600,[2,312,312.5,550]);assert.equal(windows.length,7);
 assert.ok(windows.some(([a,b])=>a<312&&b>312.5));
 assert.throws(()=>intervals(10,[12]),/CUT_TIMES/);
 assert.deepEqual(intervals(23,[]),[[0,23]]);
});
test('exact sequence ticks at fractional rates, plus non-zero source and timecode origins',()=>{
 for(const [n,d] of [[25,1],[30,1],[60,1],[30000,1001],[60000,1001]]){
  const clock={time_base:'1/'+n,start_pts:500,r_frame_rate:n+'/'+d};
  const tick=TPS*BigInt(d)/BigInt(n);
  for(const reversed of [false,true]){
   const row=mapPoint(500+2*d,clock,{speed:'1/1',inTicks:String(tick),outTicks:String(tick*6n),startTicks:String(TPS),
    zeroTicks:String(3600n*TPS),reversed,frameEndTicks:String(3n*tick)});
   const at=TPS+(reversed?3n:1n)*tick;
   assert.equal(row.sequenceTicks,String(at));assert.equal(row.displayTicks,String(3600n*TPS+at));
  }
 }
});
test('clock mapping handles explicit rate interpretation and speed but never guesses the end of a reversed frame',()=>{
 const stream={time_base:'1/60',r_frame_rate:'60/1'};
 const m={startTicks:'0',inTicks:'0',outTicks:String(10n*TPS),speed:'2/1',interpretedRate:'30/1'};
 assert.equal(mapPoint(60,stream,m).sequenceTicks,String(TPS));
 assert.equal(mapPoint(300,stream,m).visible,false);
 assert.throws(()=>mapPoint(60,stream,{...m,reversed:true}),/REVERSE_FRAME_END_REQUIRED/);
});
test('offset verification preserves six stereo leads and lags, detects one sample and one 60 fps frame',()=>{
 const groups=Array.from({length:6},(_,i)=>({id:'stem'+i,sampleRate:48000,fps:'60/1',videoBefore:String(TPS),
  videoAfter:String(4n*TPS),audioBefore:String(TPS+BigInt(i-3)*5292000n),audioAfter:String(4n*TPS+BigInt(i-3)*5292000n)}));
 assert.equal(verifySync(groups).verified,true);
 groups[1].audioAfter=String(BigInt(groups[1].audioAfter)+TPS/60n);groups[4].audioAfter=String(BigInt(groups[4].audioAfter)-TPS/48000n);
 const r=verifySync(groups);assert.equal(r.frameSlips,1);assert.equal(r.failures,2);assert.equal(r.items[1].driftSamples,800);assert.equal(r.items[4].driftSamples,-1);
});
test('coarse clocks at 29.97p tolerate rounding but distinguish missing data and verified cadence changes',()=>{
 const tag=frames=>evaluate([{frames}],{time_base:'1/1000'}).classification;
 assert.equal(tag(Array.from({length:150},(_,i)=>Math.round(1001*i/30))),'cfr_verified');
 assert.equal(tag([]),'inconclusive');assert.equal(tag([0,33,67,133,167]),'vfr_detected');
 assert.equal(tag([0,33,67,100,100,134]),'vfr_detected');
});
test('actual FFprobe frames detect a changed middle interval and retain six stereo streams',{skip:!process.env.SK_TIME_BOX},async()=>{
 const root=process.env.SK_TIME_BOX,temp=fs.mkdtempSync(path.join(os.tmpdir(),'time-proof-'));
 const ff=path.resolve(root,JSON.parse(fs.readFileSync(path.join(root,'Tools/tools.json'),'utf8').replace(/^\uFEFF/,'')).ffmpeg);
 for(const variable of [false,true]){
  const sourcePath=path.join(temp,variable?'variable & intervals.mkv':'fixed.mkv');
  const filter=variable?['-vf',"select='not(between(t,18,20)*mod(n,2))'",'-fps_mode','vfr']:[];
  execFileSync(ff,['-nostdin','-loglevel','error','-n','-f','lavfi','-i','testsrc2=size=96x64:duration=40:rate=60',
   '-f','lavfi','-i','anullsrc=r=48000:cl=stereo:d=40','-map','0:v',...Array(6).fill(['-map','1:a']).flat(),
   ...filter,'-c:v','libx264','-threads','1','-preset','ultrafast','-g','60','-c:a','flac',sourcePath],{windowsHide:true,timeout:45000});
  const s=await inspect(root,{sourcePath,times:[5,19.2,31.25]});
  assert.equal(s.classification,variable?'vfr_detected':'cfr_verified',JSON.stringify(s.windows));
  assert.equal(s.audio.length,6);assert.ok(s.audio.every(t=>t.channels===2));
  assert.equal(s.coverage,'sampled-windows');assert.ok(s.cuts.every(c=>c.verified));
 }
});
