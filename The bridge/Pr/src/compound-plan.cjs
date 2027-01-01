'use strict';
// Timeline arithmetic is integer ticks throughout. A link is defined by Premiere, never by guessing from coincident edges.
const {hash}=require('./store.cjs');
const times=['startTicks','endTicks','inPointTicks','outPointTicks'];
function check(ok,code){if(!ok)throw Error(code);}
function integer(t){
 check(typeof t==='string'&&/^(?:0|[1-9]\d{0,18})$/.test(t),'INVALID_TICKS');
 return BigInt(t);
}
const track=r=>r.type+':'+r.track;
const ids=(a)=>a.map(r=>r.nodeId).sort();
const wide=(r)=>times.map(k=>integer(r[k]));
const different=(a,b)=>hash(a)!==hash(b);
function plan(state,e){
 const all=state.items,byId=new Map(all.map(r=>[r.nodeId,r])),frame=integer(state.timebase);
 check(frame>0n&&byId.size===all.length,'TIMELINE_IDENTITY_REQUIRED');
 const one=id=>{const r=byId.get(id);check(r,'CLIP_NOT_FOUND');return r;};
 const selection=()=>{check(Array.isArray(e.nodeIds)&&e.nodeIds.length&&e.nodeIds.length===new Set(e.nodeIds).size,'UNIQUE_NODE_IDS_REQUIRED');return e.nodeIds.map(one);};
 const group=r=>{
  const linked=[r,...r.links.map(one)];
  for(const a of linked)check(!different(ids(linked),[a.nodeId,...a.links].sort()),'PARTIAL_LINK_GROUP');
  return linked;
 };
 const requireUnlocked=rows=>check(rows.every(v=>!v.locked),'TRACK_LOCKED');
 const safe=r=>{
  check(!r.locked,'TRACK_LOCKED');
  check(r.speed===1&&r.reversed===false,'RETIME_REQUIRES_SEPARATE_EDIT');
  check(!r.transition,'TRANSITION_REQUIRES_SEPARATE_EDIT');
 };
 const changes=new Map(),order=[];
 function put(row,delta){
  safe(row);
  check(!changes.has(row.nodeId),'AMBIGUOUS_CHANGE');
  const bounds=wide(row).map((v,i)=>v+delta[i]),[a,b,c,d]=bounds;
  check(a>=0n&&b>a&&c>=0n&&d>c&&b-a>=frame&&delta[1]-delta[0]===delta[3]-delta[2],'INVALID_TRIM_RESULT');
  if(delta[3]>0n)check(row.limit&&d<=integer(row.limit),'INSUFFICIENT_MEDIA_HANDLES');
  const result={...row};
  times.forEach((k,i)=>{result[k]=String(bounds[i]);});
  changes.set(row.nodeId,result);order.push(row.nodeId);
 }
 function finish(){
  check(changes.size&&changes.size<=500,'NO_OR_OVERSIZE_CHANGE');
  const lanes=new Map();
  for(const r of all){
   if(changes.has(r.nodeId))for(const link of r.links)check(changes.has(link),'LINKED_PEER_MISSING');
   const lane=track(r);
   if(!lanes.has(lane))lanes.set(lane,[]);
   lanes.get(lane).push(changes.get(r.nodeId)||r);
  }
  for(const rows of lanes.values()){
   rows.sort((a,b)=>Number(integer(a.startTicks)-integer(b.startTicks)));
   for(let i=1;i<rows.length;i++)if(changes.has(rows[i-1].nodeId)||changes.has(rows[i].nodeId))
    check(integer(rows[i-1].endTicks)<=integer(rows[i].startTicks),'EDIT_WOULD_OVERLAP');
  }
  return {mode:e.mode,changes:order.map(id=>({nodeId:id,...Object.fromEntries(times.map(k=>[k,changes.get(id)[k]]))}))};
 }
 if(e.mode==='switch-angle'){
  const rows=selection(),active=one(e.nodeId);requireUnlocked(rows);
  check(rows.length>1&&rows.includes(active)&&new Set(rows.map(track)).size===rows.length&&
    rows.every(r=>r.type==='video'&&!r.transition&&r.startTicks===active.startTicks&&r.endTicks===active.endTicks),'MATCHED_ANGLES_REQUIRED');
  check(rows.some(r=>r.disabled!==(r!==active)),'ANGLE_ALREADY_ACTIVE');
  return {...e,nativeMulticam:false,preservedAudio:true};
 }
 if(e.mode==='clip'){
  const row=one(e.nodeId);requireUnlocked([row]);
  check(!row.transition||e.enabled===undefined,'CLIP_TRANSITION_REQUIRES_REVIEW');
  check(e.name!==undefined&&e.name!==row.name||e.enabled!==undefined&&e.enabled===row.disabled,'NO_CLIP_CHANGE');
  return e;
 }
 if(['link','unlink'].includes(e.mode)){
  const items=selection();requireUnlocked(items);
  check(items.length>=2,'TWO_CLIPS_REQUIRED');
  if(e.mode==='link'){
   check(items.filter(r=>r.type==='video').length<=1&&new Set(items.map(track)).size===items.length,'INVALID_LINK_LAYOUT');
   check(items.every(r=>r.links.length===0),'UNLINK_EXISTING_GROUP_FIRST');
  }else check(items.every(r=>!different(ids(group(r)),ids(items))),'SELECT_COMPLETE_LINK_GROUP');
  return e;
 }
 if(['nest','multicam-angles'].includes(e.mode)){
  const rows=selection();requireUnlocked(rows);
  const a=rows.map(r=>integer(r.startTicks)).reduce((x,y)=>x<y?x:y),b=rows.map(r=>integer(r.endTicks)).reduce((x,y)=>x>y?x:y);
  check(rows.some(r=>r.type==='video')&&rows.every(r=>!r.transition&&r.links.every(id=>e.nodeIds.includes(id))),'NEST_REQUIRES_WHOLE_LINKED_CLIPS');
  check(!different(ids(rows),ids(all.filter(r=>integer(r.endTicks)>a&&integer(r.startTicks)<b))),'NEST_UNSELECTED_OVERLAP');
  if(e.mode==='multicam-angles'){
   const video=rows.filter(r=>r.type==='video');
   check(new Set(video.map(track)).size>=2&&video.every(r=>integer(r.startTicks)===a&&integer(r.endTicks)===b),'SYNCHRONIZED_ANGLES_REQUIRED');
  }else{
   // Keep all selected layers inside the child. Fold to the lowest selected lanes.
   const minimum=type=>Math.min(...rows.filter(r=>r.type===type).map(r=>r.track));
   const videoTrack=minimum('video'),audioTrack=rows.some(r=>r.type==='audio')?minimum('audio'):0;
   for(const type of ['video','audio']){
    const dest=type==='video'?videoTrack:audioTrack;
    if(state.tracks)check(state.tracks.some(r=>r.type===type&&r.track===dest&&!r.locked),'NEST_DESTINATION_LOCKED');
   }
   e={...e,videoTrack,audioTrack,hasAudio:rows.some(r=>r.type==='audio'),
    foldLayers:rows.some(r=>r.track!==(r.type==='video'?videoTrack:audioTrack))};
  }
  check(state.captions===0&&!state.markers.some(m=>integer(m.startTicks)<b&&integer(m.endTicks)>=a),'NEST_MARKERS_OR_CAPTIONS');
  return {...e,startTicks:String(a),endTicks:String(b),durationTicks:String(b-a),nativeMulticam:false};
 }
 let d;
 if(e.mode!=='close-gaps'){
  check(Number.isSafeInteger(e.frames)&&e.frames!==0&&Math.abs(e.frames)<=1000000,'NONZERO_FRAMES_REQUIRED');
  d=BigInt(e.frames)*frame;
 }
 if(['roll','slide'].includes(e.mode)){
  const selected=selection(),groups=selected.map(group);
  check(selected.length===(e.mode==='roll'?2:3),'WRONG_TRIM_GROUP_SIZE');
  check(new Set(selected.map(track)).size===1,'SAME_TRACK_REQUIRED');
  const sig=g=>g.map(track).sort();
  check(groups.every(g=>!different(sig(g),sig(groups[0]))&&new Set(sig(g)).size===g.length),'LINK_LAYOUT_MISMATCH');
  for(const lane of sig(groups[0])){
   const chain=groups.map(g=>g.find(r=>track(r)===lane));
   check(chain.every((r,i)=>i===0||r.startTicks===chain[i-1].endTicks),'ADJACENT_CLIPS_REQUIRED');
   const left=()=>put(chain[0],[0n,d,0n,d]),right=()=>put(chain[chain.length-1],[d,0n,d,0n]);
   (d>0n?right:left)();
   if(chain.length===3)put(chain[1],[d,d,0n,0n]);
   (d>0n?left:right)();
  }
  return finish();
 }
 check(['ripple-trim','close-gaps'].includes(e.mode),'INVALID_EDIT_MODE');
 let edges=new Map(),earliest,anchor,linked=[];
 if(e.mode==='close-gaps'){
  const a=integer(e.startTicks),b=integer(e.endTicks);
  check(a<b&&(b-a)%frame===0n&&all.some(r=>integer(r.startTicks)===b)&&(a===0n||all.some(r=>integer(r.endTicks)===a)),'EXACT_GAP_REQUIRED');
  check(all.every(r=>integer(r.startTicks)>=b||integer(r.endTicks)<=a),'GAP_NOT_EMPTY');
  d=a-b;earliest=a;anchor=b;
 }else{
  const clip=one(e.nodeId);
  check(['start','end'].includes(e.edge),'TRIM_EDGE_REQUIRED');
  linked=group(clip);anchor=integer(clip.endTicks);
  for(const r of linked)edges.set(track(r),integer(r.endTicks));
  check(edges.size===linked.length,'AMBIGUOUS_LINK_TRACK');
  earliest=linked.map(v=>integer(v.startTicks)).reduce((x,y)=>x<y?x:y);
 }
 check(state.captions===0&&!state.markers.some(m=>integer(m.endTicks)>=earliest),'PROTECTED_MARKERS_OR_CAPTIONS');
 const moving=[];
 for(const row of all){
  if(linked.includes(row))continue;
  const edge=edges.get(track(row))??anchor;
  if(integer(row.startTicks)>=edge)moving.push(row);
  else check(integer(row.endTicks)<=edge,'RIPPLE_CROSSES_OTHER_CLIP');
 }
 for(const r of moving)check(r.links.every(id=>moving.some(x=>x.nodeId===id)),'RIPPLE_WOULD_SPLIT_LINK');
 moving.sort((a,b)=>Number(integer(a.startTicks)-integer(b.startTicks))*(d>0n?-1:1));
 const trim=()=>{for(const r of linked)put(r,e.edge==='start'?[0n,d,-d,0n]:[0n,d,0n,d]);};
 if(d<0n)trim();
 for(const r of moving)put(r,[d,d,0n,0n]);
 if(d>0n)trim();
 return finish();
}
function verify(before,after,work,native){
 const map=new Map(after.items.map(v=>[v.nodeId,v]));
 const expected=before.items.map(v=>({...v}));
 const at=id=>expected.find(v=>v.nodeId===id);
 if(work.changes)for(const c of work.changes)Object.assign(at(c.nodeId),c);
 if(['link','unlink'].includes(work.mode))for(const id of work.nodeIds)at(id).links=work.mode==='link'?work.nodeIds.filter(k=>k!==id).sort():[];
 if(work.mode==='switch-angle')for(const id of work.nodeIds)at(id).disabled=id!==work.nodeId;
 if(work.mode==='clip'){
  if(work.name!==undefined)at(work.nodeId).name=work.name;
  if(work.enabled!==undefined)at(work.nodeId).disabled=!work.enabled;
 }
 if(work.mode==='nest'){
  const replacements=after.items.filter(r=>!expected.some(q=>q.nodeId===r.nodeId));
  check(replacements.length===(native.audioIncluded===false?1:2)&&replacements.some(r=>r.type==='video')&&(native.audioIncluded===false?!work.hasAudio:replacements.some(r=>r.type==='audio'))&&
   replacements.every(r=>r.track===(r.type==='video'?work.videoTrack:work.audioTrack)&&r.startTicks===work.startTicks&&r.endTicks===work.endTicks&&r.master===native.nestedMaster),'NEST_UNVERIFIED');
  check(work.nodeIds.every(id=>!map.has(id)),'ORIGINAL_CLIPS_REMAIN');
 }
 const keep=expected.filter(v=>work.mode!=='nest'||!work.nodeIds.includes(v.nodeId));
 check(map.size===keep.length+(work.mode==='nest'?(native.audioIncluded===false?1:2):0),'TIMELINE_COUNT_CHANGED');
 for(const item of keep)check(!different(item,map.get(item.nodeId)||null),'TIMELINE_READBACK_MISMATCH');
 check(!different(before.markers,after.markers)&&before.timebase===after.timebase,'UNRELATED_SEQUENCE_CHANGE');
}
module.exports={plan,verify,integer};
