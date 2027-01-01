'use strict';
const {hash}=require('./store.cjs');
const tick=value=>{check(typeof value==='string'&&/^\d{1,19}$/.test(value),'INVALID_SPEED_TICKS');return BigInt(value);};
function check(ok,code){if(!ok)throw Error(code);}
function plan(snapshot,edit){
 const {items,shared,markers,timebase}=snapshot;
 check(!shared,'SHARED_PROJECT_OWNERSHIP_REQUIRED');
 const index=new Map(items.map(r=>[r.nodeId,r])),source=index.get(edit.nodeId);
 check(index.size===items.length&&source,'SPEED_TARGET_MISSING');
 check(Number.isFinite(edit.rate)&&edit.rate>=.01&&edit.rate<=100&&Math.abs(edit.rate*1e6-Math.round(edit.rate*1e6))<.000001&&
  typeof edit.reversed==='boolean'&&(edit.maintainAudioPitch===undefined||typeof edit.maintainAudioPitch==='boolean'),'INVALID_SPEED_REQUEST');
 const ids=[source.nodeId,...source.links].sort();
 check(ids.length<=32&&new Set(ids).size===ids.length,'INVALID_SPEED_GROUP');
 const rows=ids.map(k=>index.get(k));
 check(rows.every(r=>r&&hash([r.nodeId,...r.links].sort())===hash(ids)),'INCOMPLETE_SPEED_LINKS');
 check(new Set(rows.map(r=>r.type+':'+r.track)).size===rows.length,'DUPLICATE_SPEED_TRACK');
 check(rows.every(r=>!r.transition&&!r.locked&&!r.disabled),'SPEED_TRACK_OR_TRANSITION');
 check(rows.every(r=>r.master&&r.master===source.master&&r.speed===source.speed&&r.reversed===source.reversed&&
  r.startTicks===source.startTicks&&r.endTicks===source.endTicks&&r.inPointTicks===source.inPointTicks&&r.outPointTicks===source.outPointTicks),
  'SPEED_LINKS_REQUIRE_IDENTICAL_RANGES');
 check(Number.isFinite(source.speed)&&source.speed>0&&typeof source.reversed==='boolean','SPEED_UNREADABLE');
 check(source.speed!==edit.rate||source.reversed!==edit.reversed,'SPEED_UNCHANGED');
 const step=tick(timebase),start=tick(source.startTicks),oldEnd=tick(source.endTicks);
 const original=tick(source.outPointTicks)-tick(source.inPointTicks);
 check(step>0n&&start%step===0n&&oldEnd>start&&oldEnd%step===0n&&original>0n,'SPEED_OFF_FRAME');
 // Reject variable rates and preserve the source interval. Never round an end
 // into the next clip or silently drop source samples.
 check(Math.abs(Number(original)/Number(oldEnd-start)-source.speed)<1e-6,'NONLINEAR_TIME_REMAP');
 const denominator=BigInt(Math.round(edit.rate*1e6))*step;
 const n=original*1000000n;
 check(n>=denominator&&n%denominator===0n,'SPEED_DURATION_NOT_WHOLE_FRAMES');
 const duration=n/denominator*step,end=start+duration;
 check(end<=BigInt(Number.MAX_SAFE_INTEGER),'SPEED_TIME_UNREPRESENTABLE');
 const lanes=new Set(rows.map(r=>r.type+':'+r.track));
 check(items.every(r=>ids.includes(r.nodeId)||!lanes.has(r.type+':'+r.track)||tick(r.endTicks)<=start||tick(r.startTicks)>=end),'SPEED_WOULD_OVERLAP');
 check((snapshot.tracks||[]).every(t=>!lanes.has(t.type+':'+t.track)||!t.transitions.some(v=>tick(v.start)<end&&tick(v.end)>start)),'SPEED_TRANSITION_IN_RANGE');
 return {nodeIds:ids,rate:edit.rate,reversed:edit.reversed,maintainAudioPitch:!!edit.maintainAudioPitch,
  startTicks:String(start),endTicks:String(end),durationTicks:String(duration),changes:ids.map(nodeId=>({nodeId})),rippleEdit:false};
}
function verify(before,after,plan){
 const current=new Map(after.items.map(r=>[r.nodeId,r]));
 check(after.items.length===before.items.length&&current.size===after.items.length&&after.timebase===before.timebase&&
  hash(before.markers)===hash(after.markers)&&hash(before.tracks||[])===hash(after.tracks||[]),'SPEED_UNRELATED_SEQUENCE_CHANGE');
 for(const r of before.items){
  const row=current.get(r.nodeId);
  check(row,'SPEED_CLIP_IDENTITY_CHANGED');
  if(!plan.nodeIds.includes(r.nodeId)){check(hash(row)===hash(r),'SPEED_UNRELATED_CLIP_CHANGED');continue;}
  check(Math.abs(row.speed-plan.rate)<1e-6&&row.reversed===plan.reversed&&row.endTicks===plan.endTicks,'SPEED_UNVERIFIED');
  check(hash({...row,speed:r.speed,reversed:r.reversed,endTicks:r.endTicks})===hash(r),'SPEED_SOURCE_RANGE_OR_LINK_CHANGED');
 }
}
// This Premiere build reports a speed-adjusted out point. Keep that contract
// separate from ClipSpeed, which requires unchanged source in and out points.
function qePair(before,work){
 const rateMicro=BigInt(Math.round(work.rate*1e6));
 check(work.rate>=0.1&&work.rate<=10&&!(work.rate===1&&!work.reversed)&&!work.maintainAudioPitch&&!work.rippleEdit,'QE_SPEED_MODE');
 const rows=before.items.filter(r=>work.nodeIds.includes(r.nodeId));
 check(rows.length===2&&work.nodeIds.length===2&&rows.some(r=>r.type==='video')&&rows.some(r=>r.type==='audio')&&
  rows.every(r=>r.speed===1&&r.reversed===false&&r.inPointTicks==='0'&&r.limit===r.outPointTicks&&
   tick(r.outPointTicks)*1000000n===tick(work.durationTicks)*rateMicro),'QE_FULL_SOURCE_REQUIRED');
 return rows.find(r=>r.type==='video');
}
function qeMedia(data,video,timebase){
 const {video:picture,tracks:audio}=require('./media.cjs').topology(data);
 check(picture.length===1&&audio.length===1&&audio[0].channels<=2,'QE_SINGLE_AV_SOURCE_REQUIRED');
 // Compare exact stream lengths. Project-item marks alone can also describe a trim.
 for(const stream of [picture[0],audio[0]]){
  const ratio=/^([1-9]\d*)\/([1-9]\d*)$/.exec(stream.time_base);
  check(ratio&&stream.start_pts===0&&Number.isSafeInteger(stream.duration_ts)&&stream.duration_ts>0&&
   BigInt(stream.duration_ts)*BigInt(ratio[1])*254016000000n===tick(video.limit)*BigInt(ratio[2]),'QE_SOURCE_LENGTH_UNVERIFIED');
 }
 const {fps,averageFps,nominalFps}=require('./media.cjs').frameRates(picture[0]);
 check(fps===averageFps&&fps===nominalFps&&Math.abs(fps-254016000000/Number(timebase))<1e-7&&
  tick(picture[0].nb_frames)*tick(timebase)===tick(video.limit),'QE_SOURCE_RATE_UNVERIFIED');
}
function verifyQE(before,after,work){
 qePair(before,work);
 const rateMicro=BigInt(Math.round(work.rate*1e6));
 const prior=new Map(before.items.map(row=>[row.nodeId,row]));
 const pair=after.items.filter(row=>work.nodeIds.includes(row.nodeId));
 check(pair.length===2&&pair[0].nodeId!==pair[1].nodeId&&after.shared===before.shared,'QE_PAIR_UNVERIFIED');
 // Check the original observations first. Replacing two near-enough but
 // different speeds with the request would hide a linked audio drift.
 for(const row of pair){
  const original=prior.get(row.nodeId);
  check(original&&row.master===original.master&&row.type===original.type&&row.track===original.track&&
   row.limit===original.limit&&row.sourcePath===original.sourcePath&&hash(row.links)===hash(original.links),
   'QE_SOURCE_IDENTITY_CHANGED');
  check(row.startTicks===original.startTicks&&row.startTicks===work.startTicks&&row.endTicks===work.endTicks&&
   tick(row.endTicks)-tick(row.startTicks)===tick(work.durationTicks),'QE_DURATION_UNVERIFIED');
  // Mirror the native forward 0.1x source-boundary quirk. The exact
  // timeline end, linked raw rates and full-source identity remain mandatory.
  const tenth=work.rate===0.1&&!work.reversed&&Math.abs(row.speed-Math.fround(0.1))<1e-12&&
   row.outPointTicks===String(tick(original.limit)-1n);
  const outOk=row.outPointTicks===work.durationTicks||(work.rate<1&&row.outPointTicks===original.limit)||tenth;
  check(row.inPointTicks==='0'&&outOk&&Number.isFinite(row.speed)&&
   (Math.abs(row.speed-work.rate)<=1e-12||Math.abs(row.speed-Math.fround(work.rate))<=1e-12)&&
   row.reversed===work.reversed&&tick(work.durationTicks)*rateMicro===tick(original.limit)*1000000n,
   'QE_SOURCE_MAPPING_UNVERIFIED');
 }
 check(pair[0].speed===pair[1].speed&&pair[0].outPointTicks===pair[1].outPointTicks&&pair[0].endTicks===pair[1].endTicks,'QE_PAIR_DESYNCHRONIZED');
 const normalized=after.items.map(row=>{
  if(!work.nodeIds.includes(row.nodeId))return row;
  return {...row,speed:work.rate,outPointTicks:row.limit};
 });
 verify(before,{...after,items:normalized},work);
}
module.exports={plan,verify,qePair,qeMedia,verifyQE};
