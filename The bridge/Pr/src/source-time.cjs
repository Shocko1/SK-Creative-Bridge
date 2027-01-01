'use strict';
// Frame presentation timestamps, checked on demand. No frame probing on a normal insert.
const fs=require('node:fs'),path=require('node:path');
const run=require('node:util').promisify(require('node:child_process').execFile);
const TPS=254016000000n;
function demand(v,code='INVALID_TIMING_MAP'){if(!v)throw Error(code)}
const integral=x=>{demand(typeof x==='string'&&/^-?\d{1,24}$/.test(x));return BigInt(x)};
function ratio(s){
 demand(typeof s==='string'&&/^[1-9]\d{0,11}\/[1-9]\d{0,11}$/.test(s),'INVALID_TIMING_RATE');
 return s.split('/').map(BigInt);
}
function divide(x,y){return x<0n?-divide(-x,y):(x+y/2n)/y}
function mapPoint(pts,stream,timing){
 const [num,den]=ratio(stream.time_base);
 const origin=integral(String(stream.start_pts??0)),raw=divide((integral(String(pts))-origin)*num*TPS,den);
 if(!timing)return {sourceTicks:String(raw)};
 const [rateNum,rateDen]=ratio(timing.speed||'1/1');
 let interpreted=raw;
 if(timing.interpretedRate){
  const [a,b]=ratio(stream.r_frame_rate),[c,d]=ratio(timing.interpretedRate);
  interpreted=divide(raw*a*d,b*c);
 }
 const lower=integral(timing.inTicks),upper=integral(timing.outTicks),at=integral(timing.startTicks),zero=integral(timing.zeroTicks||'0');
 demand(upper>lower&&lower>=0n&&at>=0n&&(timing.reversed==null||typeof timing.reversed==='boolean'));
 const row={sourceTicks:String(raw),interpretedTicks:String(interpreted),visible:interpreted>=lower&&interpreted<upper};
 if(!row.visible)return row;
 // A frame is half-open. Its leading edge on reversal is the reflected end of that frame.
 let offset=interpreted-lower;
 if(timing.reversed){
  demand(timing.frameEndTicks!=null,'REVERSE_FRAME_END_REQUIRED');
  const end=integral(timing.frameEndTicks);demand(end>interpreted&&end<=upper,'REVERSE_FRAME_END_REQUIRED');
  offset=upper-end;
 }
 const placed=at+divide(offset*rateDen,rateNum);
 return {...row,sequenceTicks:String(placed),displayTicks:String(placed+zero)};
}
function verifySync(groups){
 demand(Array.isArray(groups)&&groups.length>0&&groups.length<=128,'INVALID_SYNC_GROUPS');
 const items=groups.map(g=>{
  demand(typeof g.id==='string'&&g.id.length>0&&g.id.length<=200&&Number.isInteger(g.sampleRate)&&g.sampleRate>=8000&&g.sampleRate<=384000);
  const [num,den]=ratio(g.fps);
  const lead=integral(g.audioBefore)-integral(g.videoBefore);
  const after=integral(g.audioAfter)-integral(g.videoAfter);
  const drift=after-lead,absolute=drift<0n?-drift:drift;
  return {id:g.id,beforeOffsetTicks:String(lead),afterOffsetTicks:String(after),driftTicks:String(drift),
   driftSamples:Number(drift*BigInt(g.sampleRate))/Number(TPS),frameSlip:absolute*num>=TPS*den,
   withinHalfSample:absolute*BigInt(2*g.sampleRate)<=TPS};
 });
 const failures=items.filter(g=>!g.withinHalfSample);
 return {status:'success',verified:!failures.length,frameSlips:items.filter(g=>g.frameSlip).length,failures:failures.length,count:items.length,items};
}
function intervals(duration,cuts=[]){
 demand(Number.isFinite(duration)&&duration>0,'SOURCE_DURATION_UNKNOWN');
 demand(Array.isArray(cuts)&&cuts.length<=64&&cuts.every(t=>Number.isFinite(t)&&t>=0&&t<=duration),'INVALID_CUT_TIMES');
 const slices=duration<=30?[[0,duration]]:[[0,2.5],[duration*.25-1,duration*.25+1],[duration*.5-1,duration*.5+1],
   [duration*.75-1,duration*.75+1],[duration-2.5,duration]];
 for(const t of cuts)slices.push([Math.max(0,t-.7),Math.min(duration,t+.7)]);
 const windows=[];
 for(const [a,b] of slices.sort((x,y)=>x[0]-y[0])){
  const prev=windows.at(-1);
  if(prev&&a<=prev[1]+.25)prev[1]=Math.max(prev[1],b);else windows.push([a,b]);
 }
 return windows;
}
function evaluate(windows,stream){
 const [n,d]=ratio(stream.time_base).map(Number),unit=n/d;
 const deltas=[];let missing=false,count=0;
 for(const w of windows){
  count+=w.frames.length;
  if(w.frames.length<3||w.missing)missing=true;
  for(let i=1;i<w.frames.length;i++)deltas.push(w.frames[i]-w.frames[i-1]);
 }
 demand(deltas.length<=250000&&windows.every(w=>w.frames.length<=30000),'TIMING_DENSITY_UNSUPPORTED');
 const sorted=deltas.slice().sort((a,b)=>a-b),median=sorted[Math.floor(sorted.length/2)];
 // Quantized constant rates can alternate by one time-base tick. Compare the accumulated
 // cadence as well. An actual missing frame at a 1/fps time base must remain detectable.
 const total=deltas.reduce((s,d)=>s+d,0),slope=total/deltas.length;
 const avgRates=windows.filter(w=>w.frames.length>=4).map(w=>({rate:(w.frames.at(-1)-w.frames[0])/(w.frames.length-1),span:w.frames.length-1}));
 const irregular=Number.isFinite(median)&&(deltas.some(delta=>delta<=0||Math.abs(delta-median)>1)||
  avgRates.some((a,i)=>avgRates.slice(0,i).some(b=>Math.abs(a.rate-b.rate)>1/a.span+1/b.span+1e-6))||
  windows.some(w=>{
   if(w.frames.length<4)return false;
   const cadence=(w.frames.at(-1)-w.frames[0])/(w.frames.length-1);
   const errors=w.frames.map((t,i)=>t-w.frames[0]-i*cadence);
   return Math.max(...errors)-Math.min(...errors)>2.000001||w.frames.length>30&&Math.abs(slope-cadence)>2/(w.frames.length-1)+2/deltas.length;
  }));
 const summary=irregular?'vfr_detected':missing||deltas.length<4||!(median>0)?'inconclusive':'cfr_verified';
 return {classification:summary,frameCount:count,windowCount:windows.length,medianDeltaSeconds:median?median*unit:null,
  minDeltaSeconds:sorted.length?sorted[0]*unit:null,maxDeltaSeconds:sorted.length?sorted.at(-1)*unit:null};
}
async function inspect(root,p){
 const {probeFile}=require('./media.cjs');
 const stamp=()=>{const s=fs.statSync(p.sourcePath,{bigint:true});return [s.dev,s.ino,s.mtimeNs,s.size].join(':')};
 const before=stamp();
 const data=await probeFile(root,p.sourcePath);
 const videos=data.streams.filter(s=>s.codec_type==='video'&&!s.disposition?.attached_pic);
 demand(videos.length===1,'ONE_VIDEO_STREAM_REQUIRED');
 const video=videos[0],duration=Number(video.duration||data.format.duration),origin=Number(video.start_pts||0);
 const [n,d]=ratio(video.time_base).map(Number),unit=n/d,base=origin*unit;
 demand(Number.isSafeInteger(origin),'UNSAFE_SOURCE_TIMESTAMP');
 const config=JSON.parse(fs.readFileSync(path.join(root,'Tools/tools.json'),'utf8').replace(/^\uFEFF/,''));
 const exe=path.resolve(root,config.ffprobe);
 demand(exe.startsWith(path.resolve(root)+path.sep),'INVALID_FFPROBE_TOOL');
 const windows=[],ranges=intervals(duration,p.times);
 for(const [start,end] of ranges){
  const args=['-v','error','-select_streams',String(video.index)];
  if(start>0||end<duration)args.push('-read_intervals',(start?Math.max(0,start+base-.2).toFixed(8):'')+'%'+(end+base+.25).toFixed(8));
  args.push('-show_frames','-show_entries','frame=best_effort_timestamp','-of','json',p.sourcePath);
  const {stdout}=await run(exe,args,{windowsHide:true,timeout:65000,maxBuffer:16*1024*1024,encoding:'utf8'});
  const frames=JSON.parse(stdout).frames.map(f=>Number(f.best_effort_timestamp));
  const range=frames.filter(t=>Number.isSafeInteger(t)&&(t-origin)*unit>=start-unit/2&&(t-origin)*unit<end+unit/2);
  const missing=frames.some(t=>!Number.isSafeInteger(t))||!range.length||(range[0]-origin)*unit>start+.12||(range.at(-1)-origin)*unit<end-.12;
  windows.push({start,end,missing,frames:range});
 }
 demand(stamp()===before,'MEDIA_SOURCE_CHANGED');
 const result=evaluate(windows,video),cuts=[];
 if(p.map?.interpretedRate)demand(result.classification==='cfr_verified','VFR_REINTERPRETATION_UNVERIFIED');
 for(const time of p.times||[]){
  const w=windows.find(x=>time>=x.start&&time<=x.end);
  const at=w.frames.findLastIndex(t=>(t-origin)*unit<=time+1e-9);
  if(at<0){cuts.push({time,verified:false});continue}
  const pts=w.frames[at],next=w.frames[at+1];
  const map=p.map?{...p.map}:undefined;
  if(map?.reversed){
   demand(next!=null,'REVERSE_FRAME_END_REQUIRED');
   const bound=mapPoint(next,video,{...map,reversed:false}).interpretedTicks;
   map.frameEndTicks=String(BigInt(bound)<integral(map.outTicks)?bound:map.outTicks);
  }
  cuts.push({time,verified:!w.missing,pts:String(pts),nextPts:next==null?null:String(next),...mapPoint(pts,video,map)});
 }
 return {status:'success',...result,coverage:ranges.length===1&&ranges[0][1]===duration?'entire-source':'sampled-windows',
  timeBase:video.time_base,avgFrameRate:video.avg_frame_rate,nominalFrameRate:video.r_frame_rate,duration,cuts,
  windows:windows.map(({frames,...w})=>({...w,count:frames.length,first:frames[0],last:frames.at(-1)})),
  audio:data.streams.filter(s=>s.codec_type==='audio').map(s=>({index:s.index,channels:s.channels,sampleRate:s.sample_rate,start:s.start_time}))};
}
async function execute(route,p,root=path.resolve(__dirname,'../../..')){
 if(route==='verify-sync')return verifySync(p.groups);
 if(route==='source-time')return inspect(root,p);
 throw Error('INVALID_TIMING_ACTION');
}
module.exports={execute,mapPoint,evaluate,intervals,verifySync,inspect};
