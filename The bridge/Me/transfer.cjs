'use strict';
// A topology preview. No host calls, timeline mutation or publication.
function plan({clips,nodeIds,singleCompRequired=false,mergeAcrossCuts=false}){
 const invalid=()=>{throw Error('INVALID_TRANSFER_PLAN');};
 if(!Array.isArray(clips)||clips.length>2000||!Array.isArray(nodeIds)||!nodeIds.length||nodeIds.length>100||
   typeof singleCompRequired!=='boolean'||typeof mergeAcrossCuts!=='boolean')invalid();
 const ids=new Set(nodeIds);
 if(ids.size!==nodeIds.length)invalid();
 const allIds=new Set(),peers=new Set();
 for(const c of clips){
  if(!c||typeof c.nodeId!=='string'||!c.nodeId||allIds.has(c.nodeId)||!Number.isInteger(c.track)||c.track<0||
    !Number.isFinite(c.start)||c.start<0||!Number.isFinite(c.end)||c.end<=c.start)invalid();
  allIds.add(c.nodeId);
 }
 const selected=clips.filter(c=>ids.has(c.nodeId)).sort((a,b)=>a.track-b.track||a.start-b.start);
 if(ids.size!==selected.length)throw Error('TRANSFER_SOURCE_MISSING');
 const intervening=new Set(),horizontal=new Set(),conflicts=new Set();
 const min=Math.min(...selected.map(c=>c.start)),max=Math.max(...selected.map(c=>c.end));
 const relevant=clips.filter(c=>c.start<max&&c.end>min);
 const boundaries=Array.from(new Set(relevant.flatMap(c=>[Math.max(min,c.start),Math.min(max,c.end)]))).sort((a,b)=>a-b);
 const intervals=[];
 for(let i=1;i<boundaries.length;i++){
  const start=boundaries[i-1],end=boundaries[i];
  const active=relevant.filter(c=>c.start<end&&c.end>start);
  const sources=active.filter(c=>ids.has(c.nodeId)),tracks=sources.map(c=>c.track);
  const low=Math.min(...tracks), high=Math.max(...tracks),others=[];
  for(const c of active){
   if(ids.has(c.nodeId))continue;
   if(tracks.includes(c.track))conflicts.add('TRACK_OCCUPIED');
   if(c.track>low&&c.track<high){intervening.add(c.nodeId);others.push(c.nodeId);}
   if(c.adjustmentLayer||c.matte||c.transition)conflicts.add('COMPOSITING_DEPENDENCY_REVIEW');
   if(!sources.length&&selected.some(s=>s.track===c.track&&s.end<=start)&&selected.some(s=>s.track===c.track&&s.start>=end))horizontal.add(c.nodeId);
  }
  if(new Set(tracks).size!==tracks.length)conflicts.add('SELECTED_TRACK_OVERLAP');
  intervals.push({start,end,active:sources.map(c=>c.nodeId),intervening:others});
 }
 const groups=selected.map(c=>{
  const speed=c.speed??1,reverse=c.reverse??c.reversed??false,linkedAudio=c.linkedAudio??[];
  if(!Number.isFinite(speed)||speed<=0||typeof reverse!=='boolean'||!Array.isArray(linkedAudio))invalid();
  for(const audioId of linkedAudio){
   if(typeof audioId!=='string'||!audioId||peers.has(audioId)||ids.has(audioId))throw Error('TRANSFER_LINK_GROUP_CONFLICT');
   peers.add(audioId);
  }
  const visibleDuration=c.end-c.start;
  const sourceIn=c.sourceIn??c.inPoint,sourceOut=c.sourceOut??c.outPoint;
  let preH=null,postH=null,compDuration=visibleDuration;
  if(c.sourceDuration!==undefined&&!c.timeMap){
   if(!Number.isFinite(c.sourceDuration)||!Number.isFinite(sourceIn)||!Number.isFinite(sourceOut)||sourceIn<0||
    sourceOut>c.sourceDuration||sourceOut<=sourceIn||Math.abs(sourceOut-sourceIn-visibleDuration*speed)>.0001)invalid();
   preH=(reverse?c.sourceDuration-sourceOut:sourceIn)/speed;
   postH=(reverse?sourceIn:c.sourceDuration-sourceOut)/speed;
   compDuration+=preH+postH;
  }
  if(c.disabled||c.enabled===false||c.locked||c.transition||c.matte||c.adjustmentLayer)conflicts.add('UNSUPPORTED_SELECTED_SOURCE');
  if(c.timeMap||speed!==1||reverse)conflicts.add('RETIME_REQUIRES_VERIFICATION');
  if(c.untranslatedPremiereEffects?.length)conflicts.add('UNTRANSLATED_PREMIERE_EFFECTS');
  if(c.blend&&c.blend!=='Normal')conflicts.add('BLEND_EQUIVALENCE_REQUIRED');
  return {nodeId:c.nodeId,track:c.track,start:c.start,end:c.end,visibleDuration,linkedAudio,preH,postH,compDuration,
   workArea:preH===null?null:{start:preH,duration:visibleDuration},stretch:c.timeMap?null:(reverse?-100:100)/speed,
   innerBlend:'Normal',premiereBlend:c.blend||'Normal',transparent:true};
 });
 if(mergeAcrossCuts&&selected.length>1)conflicts.add('MERGE_LINK_GROUP_REVIEW');
 if(singleCompRequired&&groups.length>1)return {status:'error',readOnly:true,
  code:intervening.size?'Z_ORDER_SANDWICH_CONFLICT':'SEPARATE_LINK_GROUPS_REQUIRED',interveningNodeIds:[...intervening,...horizontal]};
 return {status:'success',readOnly:true,groups,intervals,interveningNodeIds:[...intervening,...horizontal],review:[...conflicts]};
}
module.exports={plan};

