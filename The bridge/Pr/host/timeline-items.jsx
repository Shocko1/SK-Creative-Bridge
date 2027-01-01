/* Exact timeline clip removal. No ripple or track-selection changes. */
var PrBridgeTimelineItems={
 slipPicture:function(p){
  var s=PrBridgeHost.target(p.target),found=PrBridgeTracks.index(s)[p.nodeId];
  if(!found||found.type!=='video'||String(found.clip.nodeId)!==p.nodeId)throw Error('CLIP_NOT_FOUND');
  var clip=found.clip,info=PrBridgeHost.info(clip,found.track,found.type);
  if(!PrBridgeTracks.same(info,p.expected)||clip.getSpeed()!==1||clip.isSpeedReversed()||clip.disabled)throw Error('SLIP_SOURCE_CHANGED');
  if(PrBridgeTracks.locked(PrBridgeTracks.track(PrBridgeTracks.qe(s),'video',found.track)))throw Error('TRACK_LOCKED');
  var a=new Time(),b=new Time();
  a.ticks=String(p.inTicks);b.ticks=String(p.outTicks);
  if(String(a.ticks)!==p.inTicks||String(b.ticks)!==p.outTicks||b.seconds<=a.seconds||a.seconds<0)throw Error('SLIP_RANGE_INVALID');
  // Keep the source interval valid even for a slip of one whole shot.
  if(p.forward){clip.outPoint=b;clip.inPoint=a;}
  else {clip.inPoint=a;clip.outPoint=b;}
  var result=PrBridgeHost.info(clip,found.track,found.type);
  if(result.inPointTicks!==p.inTicks||result.outPointTicks!==p.outTicks||result.startTicks!==info.startTicks||result.endTicks!==info.endTicks){
   var err=Error('SLIP_SOURCE_READBACK_FAILED');
   err.diagnostics={before:info,after:result};throw err;
  }
  return {ok:true,readback:result};
 },
 editProbe:function(p){
  var s=PrBridgeHost.target(p.target),all=PrBridgeHost.all(s),index=PrBridgeTracks.index(s),found=index[p.nodeId];
  if(!found||String(found.clip.nodeId)!==p.nodeId)throw new Error('CLIP_NOT_FOUND');
  var clip=found.clip,links=PrBridgeTracks.links(clip),peers=[],track=PrBridgeTracks.track(PrBridgeTracks.qe(s),found.type,found.track);
  var earlier=[],slot=-1,at=null,i;
  for(i=0;i<all.length;i++)if(all[i].type===found.type&&all[i].track===found.track){
   if(all[i].nodeId===p.nodeId){slot=earlier.length;at=all[i];}
   earlier.push(all[i]);
  }
  if(slot<0)throw new Error('CLIP_NOT_ON_TRACK');
  for(i=0;i<links.length;i++)if(links[i]!==p.nodeId)peers.push(PrBridgeTracks.detail(s,links[i],index));
  var full=null;
  try{full=String(clip.projectItem.getOutPoint(1).ticks);}catch(ignore){}
  var transition=false,transitionItems=[],speedProbe=null;
  function speedMethods(obj){
   var list=['getSpeed','isSpeedReversed','setSpeed','setSpeedReversed','setReverse','setTimeRemapping','getMulticamAngle','setMulticamAngle','setMultiCamAngle'],r={};
   for(var k=0;k<list.length;k++)try{r[list[k]]=typeof obj[list[k]]==='function';}catch(ignore){r[list[k]]=null;}
   return r;
  }
  if(p.inspectSpeed)speedProbe={cep:speedMethods(clip),qe:null,matchCount:0,qeInspectedOnly:true};
  for(i=0;i<track.numItems;i++){
   var q=track.getItemAt(i);
   if(speedProbe&&q&&String(q.type)==='Clip'&&String(q.start.ticks)===at.startTicks&&String(q.end.ticks)===at.endTicks){
    speedProbe.matchCount++;speedProbe.qe=speedProbe.matchCount===1?speedMethods(q):null;
   }
   if(q&&String(q.type)==='Transition'){
    if(Number(q.start.ticks)<=Number(at.endTicks)&&Number(q.end.ticks)>=Number(at.startTicks))transition=true;
    var tn=null,tm=null;
    try{tn=String(q.name||q.displayName||'')||null;}catch(ignoreName){}
    try{tm=String(q.matchName||'')||null;}catch(ignoreMatch){}
    transitionItems.push({startTicks:String(q.start.ticks),endTicks:String(q.end.ticks),name:tn,matchName:tm});
   }
  }
  var dom=(found.type==='video'?s.videoTracks:s.audioTracks)[found.track],trans=dom.transitions;
  if(trans&&typeof trans.numItems==='number'&&trans.numItems>0){
   var rows=[];
   for(i=0;i<trans.numItems;i++){
    var ti=trans[i],name=null,match=null;
    if(!ti||!ti.start||!ti.end)throw Error('TRANSITION_TIME_UNREADABLE');
    try{name=String(ti.name||ti.displayName||'')||null;}catch(ignoreDomName){}
    try{match=String(ti.matchName||'')||null;}catch(ignoreDomMatch){}
    rows.push({startTicks:String(ti.start.ticks),endTicks:String(ti.end.ticks),name:name,matchName:match});
    if(Number(ti.start.ticks)<=Number(at.endTicks)&&Number(ti.end.ticks)>=Number(at.startTicks))transition=true;
   }
   transitionItems=rows;
  }
  return {ok:true,baseline:PrBridgeJSON.stringify(all),speedProbe:speedProbe,clip:at,index:slot,links:links,peers:peers,sourceLimit:full,
   previous:slot>0?earlier[slot-1]:null,next:earlier[slot+1]||null,locked:PrBridgeTracks.locked(track),transition:transition,transitionItems:transitionItems,
   timebase:String(s.timebase),marks:PrBridgeTracks.detail(s,p.nodeId,index)};
 },
 inspect:function(p){
  var sequence=PrBridgeHost.target(p.target),index=PrBridgeTracks.index(sequence),items=[];
  var qeSequence=p.sourceOnly?PrBridgeTracks.qe(sequence):null;
  for(var i=0;i<p.nodeIds.length;i++){
   var found=index[p.nodeIds[i]];
   if(!found||!found.clip||String(found.clip.nodeId)!==p.nodeIds[i])throw new Error('CLIP_NOT_FOUND');
   var item=PrBridgeHost.info(found.clip,found.track,found.type);
   if(p.sourceOnly&&item.type==='video'){
    PrBridgeTracks.transitions(PrBridgeTracks.track(qeSequence,found.type,found.track),item.start,item.end);
    if(typeof found.clip.getSpeed!=='function'||typeof found.clip.isSpeedReversed!=='function')throw new Error('SOURCE_SPEED_UNAVAILABLE');
    item.speed=Number(found.clip.getSpeed());
    item.reversed=!!found.clip.isSpeedReversed();
    item.components=[];
    for(var c=0;c<found.clip.components.numItems;c++)item.components.push(String(found.clip.components[c].matchName));
   }
   items.push(item);
  }
  return {ok:true,baseline:PrBridgeJSON.stringify(PrBridgeHost.all(sequence)),items:items};
 },
 prepare:function(p){
  var s=PrBridgeHost.target(p.target),q=PrBridgeTracks.qe(s),index=PrBridgeTracks.index(s);
  var all=PrBridgeHost.all(s),items=[],peerIds=[],links={},selected={},seen={},i,j;
  for(i=0;i<p.nodeIds.length;i++)selected['$'+p.nodeIds[i]]=true;
  for(i=0;i<p.nodeIds.length;i++){
   var id=p.nodeIds[i],f=index[id];
   if(!f||!f.clip||String(f.clip.nodeId)!==id)throw new Error('CLIP_NOT_FOUND');
   if(typeof f.clip.remove!=='function')throw new Error('CLIP_REMOVE_API_UNAVAILABLE');
   var item=PrBridgeHost.info(f.clip,f.track,f.type),track=PrBridgeTracks.track(q,f.type,f.track);
   if(PrBridgeTracks.locked(track))throw new Error('TRACK_LOCKED');
   PrBridgeTracks.transitions(track,item.start,item.end);
   items.push(item);
   var ids=PrBridgeTracks.links(f.clip);
   links['$'+id]=ids;
   for(j=0;j<ids.length;j++){
    if(!index[ids[j]])throw new Error('LINKED_CLIP_NOT_FOUND');
    if(!selected['$'+ids[j]]&&!seen['$'+ids[j]]){
     seen['$'+ids[j]]=true;peerIds.push(ids[j]);
    }
   }
  }
  peerIds.sort();
  var peers=[];
  for(i=0;i<peerIds.length;i++){
   var peer=index[peerIds[i]];
   peers.push(PrBridgeHost.info(peer.clip,peer.track,peer.type));
   links['$'+peerIds[i]]=PrBridgeTracks.links(peer.clip);
  }
  return {ok:true,baseline:PrBridgeJSON.stringify(all),items:items,peers:peers,peerIds:peerIds,links:links};
 },
 apply:function(p){
  var prepared=this.prepare(p),s=PrBridgeHost.target(p.target),expected=p.prepared;
  if(prepared.baseline!==expected.baseline||!PrBridgeTracks.same(prepared.links,expected.links))throw new Error('TIMELINE_CHANGED');
  var selected={},preserved=[],i,j;
  for(i=0;i<p.nodeIds.length;i++)selected['$'+p.nodeIds[i]]=true;
  for(i=0;i<prepared.peers.length;i++){
   var peer=PrBridgeTracks.detail(s,prepared.peers[i].nodeId),remainingLinks=[];
   for(j=0;j<peer.links.length;j++)if(peer.links[j]!==peer.info.nodeId&&!selected['$'+peer.links[j]])remainingLinks.push(peer.links[j]);
   peer.links=remainingLinks;
   preserved.push(peer);
  }
  for(i=0;i<p.nodeIds.length;i++){
   // Each removal resolves its node again after earlier removals update the track collection.
   var found=PrBridgeEditing.find(s,p.nodeIds[i]);
   if(found.clip.remove(false,false)===false)throw new Error('CLIP_REMOVE_FAILED');
  }
  var before=PrBridgeJSON.parse(prepared.baseline),after=PrBridgeHost.all(s),retained=[];
  for(i=0;i<before.length;i++)if(!selected['$'+before[i].nodeId])retained.push(before[i]);
  if(!PrBridgeTracks.same(retained,after))throw new Error('CLIP_REMOVE_ALTERED_OTHER_ITEMS');
  for(i=0;i<preserved.length;i++){
   var current=PrBridgeTracks.detail(s,preserved[i].info.nodeId);
   for(j=current.links.length-1;j>=0;j--)if(current.links[j]===current.info.nodeId)current.links.splice(j,1);
   if(!PrBridgeTracks.same(preserved[i],current))throw new Error('CLIP_REMOVE_ALTERED_LINKED_PEER');
  }
  return {ok:true,removedCount:p.nodeIds.length,preservedCount:prepared.peerIds.length};
 },
 verify:function(p){
  var s=PrBridgeHost.target(p.target),index=PrBridgeTracks.index(s),i;
  for(i=0;i<p.nodeIds.length;i++)if(index[p.nodeIds[i]])throw new Error('REMOVED_CLIP_PRESENT');
  for(i=0;i<p.peerIds.length;i++)if(!index[p.peerIds[i]])throw new Error('PRESERVED_CLIP_MISSING');
  return {ok:true,removedCount:p.nodeIds.length,preservedCount:p.peerIds.length};
 },
 refreshDynamicLink:function(p){
  var s=PrBridgeHost.target(p.target), f=PrBridgeEditing.find(s,p.nodeId), item=f.clip.projectItem;
  if(f.type!=='video'||!item||PrBridgeBase._normPath(item.getMediaPath())!==PrBridgeBase._normPath(p.sourcePath))throw new Error('DYNAMIC_LINK_MEDIA_CHANGED');
  if(typeof item.refreshMedia!=='function')throw new Error('DYNAMIC_LINK_REFRESH_UNAVAILABLE');
  var prior=PrBridgeHost.all(s), result=item.refreshMedia();
  if(result===false||typeof result==='number'&&result!==0)throw new Error('DYNAMIC_LINK_REFRESH_REJECTED');
  if(!PrBridgeTracks.same(prior,PrBridgeHost.all(s)))throw new Error('DYNAMIC_LINK_REFRESH_TIMELINE_CHANGED');
  return {ok:true};
 },
 canKeepControl:function(component,j,prop){
  if(prop.animated||typeof prop.value!=='number'||!isFinite(prop.value))return false;
  if(component.matchName!=='AE.ADBE Opacity')return false;
  return (j===0&&prop.value>=0&&prop.value<=100)||(j===1&&prop.value>=0&&Math.floor(prop.value)===prop.value&&prop.value<=255);
 },
 keepExternalBlend:function(clip,source){
  // Preserve compositing on the same Premiere track. The AE picture stays straight.
  for(var i=0;i<source.components.length;i++){
   var comp=source.components[i];
   if(comp.matchName!=='AE.ADBE Opacity')continue;
   var live=clip.components[i];
   if(!live||String(live.matchName)!==comp.matchName||live.properties.numItems!==comp.properties.length)throw Error('REPLACEMENT_PICTURE_CONTROLS_CHANGED');
   for(var j=0;j<2;j++){
    var expected=comp.properties[j],prop=live.properties[j];
    if(prop.isTimeVarying()||String(prop.displayName)!==expected.name)throw Error('REPLACEMENT_PICTURE_CONTROLS_CHANGED');
    if(PrBridgeTracks.same(prop.getValue(),expected.value))continue;
    if(!this.canKeepControl(comp,j,expected)||!PrBridgeTracks.same(prop.getValue(),j===0?100:18))throw Error('REPLACEMENT_PICTURE_CONTROLS_CHANGED');
    prop.setValue(expected.value,1);
    if(!PrBridgeTracks.same(prop.getValue(),expected.value))throw Error('REPLACEMENT_BLEND_NOT_RESTORED');
   }
  }
 },
 pictureState:function(s,source,clipInfo){
  var nativeParts=[],carry=[],info=clipInfo.info,secs=info.end-info.start,
      dt=Number(s.timebase)/254016000000;
  if(!(dt>0)||!(clipInfo.speed>0))throw Error('INVALID_SOURCE_RATE');
  for(var i=0;i<clipInfo.components.length;i++){
   var comp=clipInfo.components[i],motion=comp.matchName==='AE.ADBE Motion',opacity=comp.matchName==='AE.ADBE Opacity';
   var values=null;
   if(motion)values=[[0.5,0.5],100,100,true,0,[0.5,0.5],0,0,0,0,0];
   else if(opacity)values=[100,18,0];
   if(values&&Number(comp.properties.length)!==Number(values.length))throw Error('MOTION_LAYOUT_CHANGED_'+(motion?'MOTION':'OPACITY')+'_'+comp.properties.length+'_EXPECTED_'+values.length);
   var normalized={matchName:comp.matchName,properties:[]};
   for(var j=0;j<comp.properties.length;j++){
    var p=comp.properties[j],retain=opacity&&this.canKeepControl(comp,j,p);
    var changed=!values||p.animated||!PrBridgeTracks.same(p.value,values[j]);
    if(changed&&!retain&&values&&((motion&&j>5)||(opacity&&j!==0)))throw Error('UNSUPPORTED_MOTION_OR_BLEND_CONTROL');
    if(p.animated){
     var samples=[],prop=source.components[i].properties[j],n=Math.ceil(secs/dt-.0000001);
     if(n>4000||typeof prop.getValueAtTime!=='function')throw Error('MOTION_SAMPLING_LIMIT');
     for(var k=0;k<n;k++){
      var t=new Time(),at=k*dt;
      t.seconds=clipInfo.reversed?Math.max(info.inPoint,info.outPoint-(at+dt)*clipInfo.speed):info.inPoint+at*clipInfo.speed;
      samples.push({at:at,value:prop.getValueAtTime(t)});
     }
     p.samples=samples;
    }
    if(values)normalized.properties.push({name:p.name,animated:false,value:retain?p.value:values[j]});
   }
   if(values)nativeParts.push(normalized);
   carry.push(comp);
  }
  clipInfo.components=nativeParts;
  return {schema:1,components:carry};
 },
 sourceForReplacement:function(p){
  var s=PrBridgeHost.target(p.target), index=PrBridgeTracks.index(s), f=index[p.replacementNodeId];
  if(!f||f.type!=='video'||String(f.clip.nodeId)!==p.replacementNodeId)throw new Error('REPLACEMENT_VIDEO_NOT_FOUND');
  var info=PrBridgeTracks.detail(s,p.replacementNodeId,index), clip=info.info;
  var picture=p.carryPicture===true?this.pictureState(s,f.clip,info):null;
  if(clip.disabled||(!picture&&(info.speed!==1||info.reversed))||clip.end<=clip.start)throw new Error('REPLACEMENT_REQUIRES_ENABLED_STRAIGHT_VIDEO');
  var q=PrBridgeTracks.qe(s), track=PrBridgeTracks.track(q,'video',clip.track);
  if(PrBridgeTracks.locked(track))throw new Error('TRACK_LOCKED');
  PrBridgeTracks.transitions(track,clip.start,clip.end);
  var defaults={'AE.ADBE Opacity':[100,18,0],'AE.ADBE Motion':[[0.5,0.5],100,100,true,0,[0.5,0.5],0,0,0,0,0]};
  var seen={}, peers=[], seenPeer={}, i, j;
  for(i=0;i<info.components.length;i++){
   var component=info.components[i], values=defaults[component.matchName];
   if(!values||seen[component.matchName]||values.length!==component.properties.length)throw new Error('REPLACEMENT_REQUIRES_DEFAULT_VIDEO_EFFECTS');
   seen[component.matchName]=true;
   for(j=0;j<values.length;j++){
    var prop=component.properties[j];
    if(prop.animated||(!PrBridgeTracks.same(prop.value,values[j])&&!this.canKeepControl(component,j,prop)))throw new Error('REPLACEMENT_REQUIRES_DEFAULT_VIDEO_EFFECTS');
   }
  }
  if(!seen['AE.ADBE Opacity']||!seen['AE.ADBE Motion'])throw new Error('REPLACEMENT_VIDEO_CONTROLS_UNREADABLE');
  for(i=0;i<info.links.length;i++){
   var id=info.links[i];
   if(id===p.replacementNodeId||seenPeer['$'+id])continue;
   var peer=index[id];
   if(!peer||peer.type!=='audio')throw new Error('REPLACEMENT_REQUIRES_AUDIO_ONLY_PEERS');
   if(PrBridgeTracks.locked(PrBridgeTracks.track(q,peer.type,peer.track)))throw new Error('REPLACEMENT_LINKED_AUDIO_TRACK_LOCKED');
   peers.push(PrBridgeTracks.detail(s,id,index));
   seenPeer['$'+id]=true;
  }
  if(peers.length&&typeof s.linkSelection!=='function')throw new Error('REPLACEMENT_LINK_API_UNAVAILABLE');
  var members=[clip.nodeId];
  for(i=0;i<peers.length;i++)members.push(peers[i].info.nodeId);
  for(i=0;i<peers.length;i++){
   if(!PrBridgeTracks.same(this.withoutId(peers[i].links,peers[i].info.nodeId),this.withoutId(members,peers[i].info.nodeId)))throw new Error('REPLACEMENT_LINK_GROUP_UNREADABLE');
  }
  var result={ok:true,baseline:PrBridgeJSON.stringify(PrBridgeHost.all(s)),source:info,peers:peers};
  if(picture)result.picture=picture;
  return result;
 },
 withoutId:function(ids,id){
  var out=[];
  for(var i=0;i<ids.length;i++)if(ids[i]!==id)out.push(ids[i]);
  return out.sort();
 },
 selectIds:function(s,ids){
  var old=s.getSelection(),i;
  for(i=0;i<old.length;i++)old[i].setSelected(false,i===old.length-1?1:0);
  var index=PrBridgeTracks.index(s);
  for(i=0;i<ids.length;i++)index[ids[i]].clip.setSelected(true,i===ids.length-1?1:0);
  if(!PrBridgeTracks.same(PrBridgeAutomation.ids(s),ids.slice(0).sort()))throw new Error('REPLACEMENT_SELECTION_VERIFY_FAILED');
 },
 verifyReplacement:function(s,replacement,placed,link){
  var detail=PrBridgeTracks.detail(s,placed.nodeId), expected=replacement.source, links=[], peers=[],i;
  if(!PrBridgeTracks.same(detail.components,expected.components)||detail.speed!==1||detail.reversed||detail.info.disabled)throw new Error('REPLACEMENT_PICTURE_CONTROLS_CHANGED');
  for(i=0;i<replacement.peers.length;i++)peers.push(replacement.peers[i].info.nodeId);
  if(link&&peers.length&&!PrBridgeTracks.same(this.withoutId(detail.links,placed.nodeId),peers.slice(0).sort())){
   var selected=PrBridgeAutomation.ids(s),members=peers.concat([placed.nodeId]),partial=false;
   // Premiere keeps the original audio members linked to one another when replacing
   // the picture. Its link command ignores such an already-linked subgroup.
   var index=PrBridgeTracks.index(s),qeSeq=PrBridgeTracks.qe(s);
   for(i=0;i<members.length;i++){
    var member=index[members[i]];
    if(!member||PrBridgeTracks.locked(PrBridgeTracks.track(qeSeq,member.type,member.track)))throw Error('REPLACEMENT_MEMBER_UNAVAILABLE');
    var item=PrBridgeTracks.detail(s,members[i],index),other=this.withoutId(item.links,members[i]);
    if(i<peers.length){
     var original=replacement.peers[i],kept={info:item.info,name:item.name,links:original.links,speed:item.speed,reversed:item.reversed,components:item.components};
     if(!PrBridgeTracks.same(original,kept))throw Error('REPLACEMENT_AUDIO_CHANGED');
    }
    for(var k=0;k<other.length;k++){
     var allowed=false;
     for(var u=0;u<members.length;u++)if(other[k]===members[u])allowed=true;
     if(!allowed)throw Error('REPLACEMENT_FOREIGN_LINK');
     partial=true;
    }
   }
   if(typeof s.linkSelection!=='function'||(partial&&typeof s.unlinkSelection!=='function'))throw Error('REPLACEMENT_LINK_API_UNAVAILABLE');
   try {
    if(partial){
     this.selectIds(s,members);
     if(s.unlinkSelection()===false)throw Error('REPLACEMENT_UNLINK_REFUSED');
     for(i=0;i<members.length;i++){
      var post=PrBridgeTracks.detail(s,members[i]);
      if(this.withoutId(post.links,members[i]).length)throw Error('REPLACEMENT_SUBGROUP_STILL_LINKED');
     }
    }
    this.selectIds(s,members);
    if(s.linkSelection()===false)throw Error('REPLACEMENT_LINK_REFUSED');
   }finally{
    this.selectIds(s,selected);
   }
   detail=PrBridgeTracks.detail(s,placed.nodeId);
  }
  if(!PrBridgeTracks.same(this.withoutId(detail.links,placed.nodeId),peers.slice(0).sort()))throw new Error('REPLACEMENT_PICTURE_LINK_VERIFY_FAILED');
  for(i=0;i<replacement.peers.length;i++){
   var before=replacement.peers[i], current=PrBridgeTracks.detail(s,before.info.nodeId);
   current.links=this.withoutId(current.links,current.info.nodeId);
   links=[];
   for(var j=0;j<before.links.length;j++)links.push(before.links[j]===expected.info.nodeId?placed.nodeId:before.links[j]);
   var peerExpected={info:before.info,name:before.name,links:this.withoutId(links,before.info.nodeId),speed:before.speed,reversed:before.reversed,components:before.components};
   if(!PrBridgeTracks.same(peerExpected,current))throw new Error('REPLACEMENT_AUDIO_CHANGED');
  }
 },
 repairLinks:function(p){
  var s=PrBridgeHost.target(p.target),replacement=p.replacement,original=replacement.source.info;
  var before=PrBridgeJSON.parse(replacement.baseline),current=PrBridgeHost.all(s),matches=[],i;
  if(current.length!==before.length)throw Error('REPAIR_TIMELINE_COUNT_CHANGED');
  var byId={},newItem=null,oldSeen=false;
  for(i=0;i<before.length;i++)byId['$'+before[i].nodeId]=before[i];
  for(i=0;i<current.length;i++){
   var c=current[i],previous=byId['$'+c.nodeId];
   if(previous){
    if(c.nodeId===original.nodeId||!PrBridgeTracks.same(previous,c))throw Error('REPAIR_UNRELATED_CHANGE');
   }else{
    if(newItem||c.type!=='video'||c.track!==original.track||c.startTicks!==original.startTicks||c.endTicks!==original.endTicks||
       c.disabled||Math.abs(c.inPoint-p.start)>0.000001||Math.abs(c.outPoint-p.start-p.duration)>0.000001||
       PrBridgeBase._normPath(c.sourcePath)!==PrBridgeBase._normPath(p.aepPath))throw Error('REPAIR_WRONG_NEW_CLIP');
    newItem=c;
   }
  }
  if(!newItem||!byId['$'+original.nodeId])throw Error('REPAIR_REPLACEMENT_UNCONFIRMED');
  var index=PrBridgeTracks.index(s),clip=index[newItem.nodeId].clip;
  if(!clip.projectItem||String(clip.projectItem.nodeId)!==p.itemId)throw Error('REPAIR_ITEM_MISMATCH');
  var signature={item:newItem,detail:PrBridgeTracks.detail(s,newItem.nodeId,index),peers:[],selection:PrBridgeAutomation.ids(s)};
  for(i=0;i<replacement.peers.length;i++)signature.peers.push(PrBridgeTracks.detail(s,replacement.peers[i].info.nodeId,index));
  if(!p.apply)return {ok:true,signature:signature,canUnlink:typeof s.unlinkSelection==='function'};
  if(!PrBridgeTracks.same(signature,p.guard))throw Error('REPAIR_CHANGED_SINCE_REVIEW');
  this.verifyReplacement(s,replacement,newItem,true);
  if(!PrBridgeTracks.same(current,PrBridgeHost.all(s)))throw Error('REPAIR_TIMING_CHANGED');
  return {ok:true,item:newItem};
 },
 projectItem:function(id){
  var pending=[app.project.rootItem];
  while(pending.length){
   var item=pending.pop();
   if(String(item.nodeId)===id){
    if(Number(item.type)===2||String(item.nodeId)===String(app.project.rootItem.nodeId))throw new Error('PROJECT_ITEM_NOT_MEDIA');
    return item;
   }
   if(Number(item.type)===2||String(item.nodeId)===String(app.project.rootItem.nodeId))for(var i=item.children.numItems-1;i>=0;i--)pending.push(item.children[i]);
  }
  throw new Error('PROJECT_ITEM_NOT_FOUND');
 },
 placePrepare:function(p){
  var s=PrBridgeHost.target(p.target),item=this.projectItem(p.itemId);
  var mapping=item.getAudioChannelMapping;
  if(!mapping||typeof mapping.audioClipsNumber!=='number')throw new Error('PROJECT_ITEM_AUDIO_LAYOUT_UNREADABLE');
  if(mapping.audioClipsNumber!==0)throw new Error('PROJECT_ITEM_REQUIRES_VIDEO_ONLY_SOURCE');
  if(p.videoTrack>=s.videoTracks.numTracks)throw new Error('VIDEO_TRACK_UNAVAILABLE');
  var fps=254016000000/Number(s.timebase),timing=PrBridgeHost.sourceTiming(item,null,fps);
  var start=Math.round(p.start*fps)/fps,sourceStart=p.in||0;
  var bounds=PrBridgeHost.clipBounds({'in':sourceStart,out:sourceStart+p.duration},start,fps,timing,0);
  var oldIn=item.getInPoint(1),oldOut=item.getOutPoint(1);
  if(!oldIn||!oldOut||!isFinite(oldIn.seconds)||!isFinite(oldOut.seconds)||bounds.outPoint>oldOut.seconds+0.000001)throw new Error('PROJECT_ITEM_SOURCE_RANGE_UNAVAILABLE');
  var all=PrBridgeHost.all(s),q=PrBridgeTracks.qe(s),track=PrBridgeTracks.track(q,'video',p.videoTrack);
  if(PrBridgeTracks.locked(track))throw new Error('TRACK_LOCKED');
  var replacement=p.replacementNodeId?this.sourceForReplacement(p):null, eps=0.000001;
  var safeEnd=Math.max(bounds.end,start+bounds.outPoint-bounds.inPoint);
  if(replacement){
   var original=replacement.source.info;
   if(!/\.aep$/i.test(String(item.getMediaPath())))throw new Error('REPLACEMENT_REQUIRES_DYNAMIC_LINK_COMP');
   if(p.in){
    var work=p.dynamicLinkWorkArea;
    if(!work||!isFinite(work.start)||!isFinite(work.duration)||!isFinite(work.compDuration)||
       work.start!==p.in||work.duration!==p.duration||work.compDuration+eps<p.in+p.duration||
       Math.abs(work.compDuration-oldOut.seconds)>0.5/fps+eps||Math.abs(bounds.inPoint-p.in)>eps||
       Math.abs(bounds.outPoint-p.in-p.duration)>eps)throw new Error('UNVERIFIED_REPLACEMENT_HANDLES');
   }
   if(original.track!==p.videoTrack||Math.abs(original.start-bounds.start)>eps||Math.abs(original.end-bounds.end)>eps||Math.abs(original.end-safeEnd)>eps)throw new Error('REPLACEMENT_RANGE_MISMATCH');
  }
  PrBridgeTracks.transitions(track,start,safeEnd);
  for(var i=0;i<all.length;i++)if(all[i].nodeId!==p.replacementNodeId&&all[i].type==='video'&&all[i].track===p.videoTrack&&all[i].start<safeEnd-0.000001&&all[i].end>start+0.000001)throw new Error('DESTINATION_OCCUPIED');
  return {ok:true,baseline:PrBridgeJSON.stringify(all),bounds:bounds,fps:fps,sourceName:String(item.name),sourceIn:oldIn.seconds,sourceOut:oldOut.seconds,replacement:replacement};
 },
 placeApply:function(p){
  var prepared=this.placePrepare(p);
  if(!PrBridgeTracks.same(prepared,p.prepared))throw new Error('TIMELINE_OR_PROJECT_ITEM_CHANGED');
  var s=PrBridgeHost.target(p.target),item=this.projectItem(p.itemId),bounds=prepared.bounds;
  var when=new Time(),oldAudioTracks=s.audioTracks.numTracks,oldVideoTracks=s.videoTracks.numTracks,eps=0.000001;
  when.seconds=bounds.start;
  try{
   item.setInPoint(bounds.inPoint+0.000000001,1);
   item.setOutPoint(bounds.outPoint+0.000000001,1);
   if(Math.abs(item.getInPoint(1).seconds-bounds.inPoint)>eps||Math.abs(item.getOutPoint(1).seconds-bounds.outPoint)>eps)throw new Error('PROJECT_ITEM_SOURCE_MARKS_NOT_SET');
   if(s.overwriteClip(item,when,p.videoTrack,0)===false)throw new Error('PROJECT_ITEM_PLACE_FAILED');
  }finally{
   item.setOutPoint(prepared.sourceOut+0.000000001,1);
   item.setInPoint(prepared.sourceIn+0.000000001,1);
   if(Math.abs(item.getInPoint(1).seconds-prepared.sourceIn)>eps||Math.abs(item.getOutPoint(1).seconds-prepared.sourceOut)>eps)throw new Error('PROJECT_ITEM_SOURCE_MARKS_NOT_RESTORED');
  }
  var original=prepared.replacement?prepared.replacement.source.info:null, before=PrBridgeJSON.parse(prepared.baseline);
  var after=PrBridgeHost.all(s),ids={},kept=[],added=[],retained=[],i;
  if(s.audioTracks.numTracks!==oldAudioTracks||s.videoTracks.numTracks!==oldVideoTracks)throw new Error('PROJECT_ITEM_CHANGED_TRACK_COUNT');
  for(i=0;i<before.length;i++){
   ids['$'+before[i].nodeId]=true;
   if(!original||original.nodeId!==before[i].nodeId)retained.push(before[i]);
  }
  for(i=0;i<after.length;i++){
   if(ids['$'+after[i].nodeId])kept.push(after[i]);else added.push(after[i]);
  }
  if(!PrBridgeTracks.same(kept,retained)||added.length!==1)throw new Error('PROJECT_ITEM_CHANGED_OTHER_CLIPS');
  var placed=added[0],clip=PrBridgeEditing.find(s,placed.nodeId).clip;
  if(placed.type!=='video'||placed.track!==p.videoTrack||!clip.projectItem||String(clip.projectItem.nodeId)!==p.itemId)throw new Error('PROJECT_ITEM_PLACE_IDENTITY_MISMATCH');
  if(Math.abs(placed.start-bounds.start)>eps||Math.abs(placed.end-bounds.end)>0.5/prepared.fps+eps||
   Math.abs(placed.inPoint-bounds.inPoint)>eps||Math.abs(placed.outPoint-bounds.outPoint)>eps)throw new Error('PROJECT_ITEM_PLACE_TIMING_MISMATCH');
  if(original){
   if(Math.abs(placed.end-original.end)>eps)throw new Error('REPLACEMENT_END_MISMATCH');
   this.keepExternalBlend(clip,prepared.replacement.source);
   this.verifyReplacement(s,prepared.replacement,placed,true);
  }
  return {ok:true,item:placed};
 },
 placeVerify:function(p){
  var s=PrBridgeHost.target(p.target),found=PrBridgeEditing.find(s,p.item.nodeId);
  if(!found.clip.projectItem||String(found.clip.projectItem.nodeId)!==p.itemId||!PrBridgeTracks.same(PrBridgeHost.info(found.clip,found.track,found.type),p.item))throw new Error('PLACED_PROJECT_ITEM_CHANGED');
  if(p.replacement){
   if(PrBridgeTracks.index(s)[p.replacement.source.info.nodeId])throw new Error('REPLACEMENT_ORIGINAL_STILL_PRESENT');
   this.verifyReplacement(s,p.replacement,p.item,false);
  }
  return {ok:true,item:p.item};
 }
};
