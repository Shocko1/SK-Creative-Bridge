'use strict';
// Local source tests have no host dependency. --live additionally opens ONE disposable document in an idle Premiere.
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process'),{createRequire}=require('node:module');
const {inspect,verifySync}=require('../src/source-time.cjs');
const TPS=254016000000n,sample=TPS/48000n;
const specifications=[
 ['25',25,1],['30',30,1],['60',60,1],['29.97',30000,1001],['59.94',60000,1001],['VFR',60,1]
];
function run(exe,args){
 return execFileSync(exe,args,{windowsHide:true,timeout:60000,maxBuffer:6*1024*1024});
}
function tools(root){
 const cfg=JSON.parse(fs.readFileSync(path.join(root,'Tools','tools.json'),'utf8').replace(/^\uFEFF/,''));
 const ffmpeg=path.resolve(root,cfg.ffmpeg);
 assert.ok(ffmpeg.startsWith(root+path.sep)&&fs.statSync(ffmpeg).isFile());
 return ffmpeg;
}
function decode(ffmpeg,file){
 const args=['-nostdin','-v','error','-i',file];
 const gray=run(ffmpeg,[...args,'-map','0:v:0','-vf','scale=2:2','-fps_mode','passthrough','-pix_fmt','gray','-f','rawvideo','pipe:1']);
 const stereo=run(ffmpeg,[...args,'-map','0:a:0','-c:a','pcm_s16le','-f','s16le','pipe:1']);
 const pulses=[],flashes=[];
 for(let i=0;i<stereo.length;i+=4){
  const a=stereo.readInt16LE(i),b=stereo.readInt16LE(i+2);
  if(a||b){assert.ok(a>12000&&b===a,'BOTH_CHANNELS_MUST_MATCH');pulses.push(i/4);}
 }
 for(let i=0;i<gray.length;i+=4)if(gray[i]>192)flashes.push(i/4);
 return {pulses,flashes,frames:gray.length/4,samples:stereo.length/4};
}
async function fixture(root,dir,spec){
 const [label,num,den]=spec,fps=num+'/'+den,vfr=label==='VFR';
 const frame=TPS*BigInt(den)/BigInt(num),ffmpeg=tools(root);
 const sourcePath=path.join(dir,'timing-'+label+'.mov');
 const whole=Math.round(num/den),frames=[Math.floor(whole/5),Math.floor(whole*1.5),Math.floor(whole*3.2)];
 // Every flash carries a distinct intentional lead or lag, including fractional-rate rounding.
 const pts=frames.map(n=>BigInt(n)*frame);
 const pulses=pts.map((t,i)=>Number((t+sample/2n)/sample)+[3,-5,8][i]);
 const select=x=>x.map(n=>'eq(n,'+n+')').join('+');
 const video="drawbox=x=0:y=0:w=iw:h=ih:c=white:t=fill:enable='"+select(frames)+"'"+
  (vfr?",select='not(between(n,60,119))+not(mod(n,2))'":'');
 const audio="aevalsrc='0.6*("+select(pulses)+")|0.6*("+select(pulses)+")':s=48000:d=4";
 run(ffmpeg,['-nostdin','-n','-v','error','-f','lavfi','-i','color=c=black:s=640x360:r='+fps+':d=4',
  '-f','lavfi','-i',audio,'-vf',video,'-fps_mode','passthrough','-threads','2','-c:v','libx264','-bf','0',
  '-preset','ultrafast','-pix_fmt','yuv420p','-video_track_timescale',String(num),'-c:a','pcm_s16le',sourcePath]);
 const decoded=decode(ffmpeg,sourcePath);
 assert.deepEqual(decoded.pulses,pulses);assert.equal(decoded.samples,192000);
 const kept=n=>!vfr||n<60||n>=120||!(n%2);
 const saved=Array.from({length:whole*4},(_,i)=>i).filter(kept);
 assert.deepEqual(decoded.flashes,frames.map(i=>saved.indexOf(i)));
 assert.equal(decoded.frames,saved.length);
 const times=pts.map(v=>Number(v)/Number(TPS));
 const origin=frame*7n,zero=TPS*3600n;
 const map={inTicks:'0',outTicks:String(TPS*4n),startTicks:String(origin),zeroTicks:String(zero)};
 const probe=await inspect(root,{sourcePath,times,map});
 assert.equal(probe.coverage,'entire-source');
 assert.equal(probe.classification,vfr?'vfr_detected':'cfr_verified');
 assert.equal(probe.frameCount,decoded.frames);
 assert.equal(probe.audio.length,1);assert.equal(probe.audio[0].channels,2);assert.equal(Number(probe.audio[0].sampleRate),48000);
 assert.equal(Number(probe.audio[0].start),0);assert.equal(probe.windows[0].first,0);
 assert.equal(probe.timeBase,'1/'+num);
 const [first,last]=[Math.floor(whole*2),Math.floor(whole*3.75)];
 const resume=first+Math.floor(whole/4),cuts=[[0,first],[resume,last]];
 const clips=cuts.map(([a,b])=>({sourcePath,in:a*den/num,out:b*den/num}));
 const groups=probe.cuts.map((c,i)=>{
  assert.ok(c.verified&&c.visible);
  assert.equal(c.sourceTicks,String(pts[i]));assert.equal(c.sequenceTicks,String(pts[i]+origin));assert.equal(c.displayTicks,String(pts[i]+origin+zero));
  assert.equal(c.pts,String(saved[decoded.flashes[i]]*den));
  assert.equal(c.nextPts,String(saved[decoded.flashes[i]+1]*den));
  const a=BigInt(decoded.pulses[i])*sample;
  return {id:label+'-'+i,sampleRate:48000,fps,videoBefore:c.sourceTicks,audioBefore:String(a),audioAfter:String(a+origin),videoAfter:c.sequenceTicks};
 });
 const sync=verifySync(groups);assert.ok(sync.verified&&sync.frameSlips===0);
 const drift=verifySync(groups.map((g,i)=>({...g,audioAfter:String(BigInt(g.audioAfter)+[0n,sample,frame][i])})));
 assert.equal(drift.failures,2);assert.equal(drift.frameSlips,1);
 const reverse=await inspect(root,{sourcePath,times,map:{...map,reversed:true,speed:'2/1'}});
 reverse.cuts.forEach((c,i)=>{
  const end=BigInt(saved[decoded.flashes[i]+1])*frame;
  assert.equal(c.sequenceTicks,String(origin+(4n*TPS-end)/2n));
 });
 if(vfr)await assert.rejects(inspect(root,{sourcePath,times,map:{...map,interpretedRate:'30/1'}}),/VFR_REINTERPRETATION_UNVERIFIED/);
 return {sourcePath,clips,groups,frame,cuts,report:{label,classification:probe.classification,frames:decoded.frames,
  samplesPerChannel:decoded.samples,checks:sync.count,negativeControls:drift.failures,frameSlipDetected:drift.frameSlips,flashes:decoded.flashes,pulses}};
}
function verifyPlaced(fixture,view){
 const {frame,cuts,groups,report}=fixture;
 const videos=view.items.filter(r=>r.type==='video'),audio=view.items.filter(r=>r.type==='audio');
 assert.equal(videos.length,2);assert.equal(audio.length,2);
 const timebase=BigInt(view.timebase);
 if(report.label!=='VFR')assert.equal(timebase,frame,'SEQUENCE_RATE_CHANGED');
 let cursor=0n;
 const measured=[];
 for(let i=0;i<2;i++){
  const v=videos[i],a=audio[i],start=frame*BigInt(cuts[i][0]),end=frame*BigInt(cuts[i][1]);
  assert.equal(v.startTicks,String(cursor),'UNEXPECTED_GAP');
  for(const [key,wanted] of [['inPointTicks',start],['outPointTicks',end],['endTicks',cursor+end-start]]){
   const actual=BigInt(v[key]),d=actual-wanted;
   assert.ok((d<0n?-d:d)*2n<timebase,'VIDEO_DRIFT_'+key);
  }
  cursor=BigInt(v.endTicks);
  for(const g of groups){
   if(BigInt(g.videoBefore)<start||BigInt(g.videoBefore)>=end)continue;
   const audioAfter=BigInt(g.audioBefore)+BigInt(a.startTicks)-BigInt(a.inPointTicks);
   const videoAfter=BigInt(g.videoBefore)+BigInt(v.startTicks)-BigInt(v.inPointTicks);
   assert.ok(audioAfter>=BigInt(a.startTicks)&&audioAfter<BigInt(a.endTicks));
   assert.ok(videoAfter>=BigInt(v.startTicks)&&videoAfter<BigInt(v.endTicks));
   measured.push({...g,audioAfter:String(audioAfter),videoAfter:String(videoAfter)});
  }
 }
 const sync=verifySync(measured);
 assert.equal(sync.count,3);assert.ok(sync.verified,'AUDIO_VIDEO_OFFSET_CHANGED_'+JSON.stringify(sync.items));
 return {timebase:view.timebase,placedPulses:sync.count,driftSamples:sync.items.map(r=>r.driftSamples)};
}
async function live(root,cases){
 const use=createRequire(path.join(root,'The bridge','shared','cli.cjs'));
 const tr=use('./transport.cjs'),{invoke}=use('./bridge-client.cjs'),policy=use('./policy.cjs');
 const host=await tr.state('pr');assert.ok(host.connected&&host.uxpReady,'IDLE_HOST_WITH_UXP_REQUIRED');
 const status=()=>tr.request('pr','/project',{action:'status'},host.sessionId,90000);
 const before=await status();assert.ok(before.status==='success'||before.ok===true);
 assert.ok(!before.projectPath&&!before.unsavedDocument,'PRESERVE_OPEN_DOCUMENT');
 const scratch=path.join(root,'One time use things');
 assert.equal(fs.realpathSync(scratch),scratch);assert.equal(scratch,policy.scratch);
 const dir=fs.mkdtempSync(path.join(scratch,'pr-timing-')),id=path.basename(dir);
 const target={projectPath:path.join(dir,'Timing.prproj'),sessionId:host.sessionId};
 function record(row){console.log(JSON.stringify(row));fs.appendFileSync(path.join(dir,'summary.ndjson'),JSON.stringify(row)+'\n');}
 record({dir,caseCount:cases.length});
 const fixtures=[];
 for(const spec of cases){const f=await fixture(root,dir,spec);fixtures.push(f);record(f.report);}
 const action=async(label,key,input={})=>{
  const r=await invoke('execute',{operationId:id+'-'+label,action:'pr.'+key,input,target,return:'details'});
  fs.appendFileSync(path.join(dir,'receipts.ndjson'),JSON.stringify({label,key,r})+'\n');
  if(r.status!=='success')throw Error(label+'_'+(r.code||r.problem?.code||r.status));
  return r.result;
 };
 target.documentId=(await action('create','project.create')).documentId;
 target.expectedRevision=(await action('before-bin','project.tree')).revision;
 const binId=(await action('bin','project.create-bin',{name:'Timing probes'})).item.id;
 target.expectedRevision=(await action('after-bin','project.tree')).revision;
 await action('import','project.import-media',{binId,sources:fixtures.map(f=>f.sourcePath)});
 delete target.expectedRevision;
 for(const [i,f] of fixtures.entries()){
  const label=f.report.label;
  delete target.sequenceId;
  const seq=await action('sequence-'+i,'sequence.create-empty',{name:'Timing '+label,sourcePath:f.sourcePath,binId,
   ...(label==='VFR'?{}:{expectedSettings:{timebase:String(f.frame)}})});
  target.sequenceId=seq.sequence.sequenceId;
  await action('assemble-'+i,'batch.insert',{clips:f.clips,destination:{kind:'seconds',seconds:0}});
  const view=await action('inspect-'+i,'advanced.inspect',{mode:'timeline'});
  const final=await status();assert.equal(final.projectPath,target.projectPath);assert.notEqual(final.dirty,true);assert.equal(final.activeSequenceId,target.sequenceId);
  record({label,projectPath:target.projectPath,sequenceId:target.sequenceId,...verifyPlaced(f,view)});
 }
}
async function main(){
 const [mode,installation,...selection]=process.argv.slice(2);
 assert.ok(['--offline','--live'].includes(mode)&&installation,'CHOOSE_MODE_AND_INSTALLATION');
 const root=fs.realpathSync(installation);
 const cases=selection.length?selection.map(s=>specifications.find(r=>r[0]===s)):specifications;
 assert.ok(cases.every(Boolean)&&new Set(cases).size===cases.length,'UNKNOWN_OR_DUPLICATE_RATE');
 if(mode==='--live')return live(root,cases);
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'sk-timing-'));
 try{
  for(const spec of cases)console.log(JSON.stringify((await fixture(root,dir,spec)).report));
 }finally{fs.rmSync(dir,{force:true,recursive:true});}
}
if(require.main===module)main().catch(e=>{console.error(e.stack);process.exitCode=1;});
module.exports={verifyPlaced,specifications};
