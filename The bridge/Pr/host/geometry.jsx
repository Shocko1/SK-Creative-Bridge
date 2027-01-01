/* Existing-item move/trim. Source media and ProjectItem marks are never rewritten. */
var PrBridgeGeometry={
 prepare:function(p){
  var s=PrBridgeHost.target(p.target),all=PrBridgeHost.all(s),fps=254016000000/Number(s.timebase),selected={},changes=[],direction=0,i,j;
  for(i=0;i<p.operations.length;i++)selected[p.operations[i].nodeId]=true;
  for(i=0;i<p.operations.length;i++){
   var op=p.operations[i],found=PrBridgeEditing.find(s,op.nodeId),clip=found.clip,before=null;
   for(j=0;j<all.length;j++)if(all[j].nodeId===op.nodeId)before=all[j];
   if((clip.getSpeed&&Math.abs(clip.getSpeed()-1)>0.000001)||(clip.isSpeedReversed&&clip.isSpeedReversed()))throw new Error('RETIMED_GEOMETRY_UNSUPPORTED');
   var media=p.sourceInfo[before.sourcePath];if(!media)throw new Error('SOURCE_INFO_REQUIRED');var sourceFps=media.fps||fps;
   var a=op.inPoint===undefined?before.inPoint:Math.round(op.inPoint*sourceFps)/sourceFps,b=op.outPoint===undefined?before.outPoint:Math.round(op.outPoint*sourceFps)/sourceFps;
   var start=op.start===undefined?before.start:Math.round(op.start*fps)/fps,end=op.inPoint===undefined&&op.outPoint===undefined?start+before.end-before.start:Math.round((start+b-a)*fps)/fps;
   if(a<0||b<=a||(!media.still&&b>media.duration+0.000001)||start<0||end<=start)throw new Error('INVALID_SOURCE_HANDLES');
   if((op.inPoint!==undefined||op.outPoint!==undefined)&&op.start!==undefined&&Math.abs(start-before.start)>0.000001)throw new Error('MOVE_AND_TRIM_REQUIRE_SEPARATE_OPERATIONS');if(Math.abs(start-before.start)>0.000001&&typeof clip.move!=='function')throw new Error('NATIVE_MOVE_UNAVAILABLE');
   var desired={nodeId:op.nodeId,type:before.type,track:before.track,sourcePath:before.sourcePath,start:start,end:end,inPoint:a,outPoint:b};
   if(Math.abs(start-before.start)>.000001){var sign=start>before.start?1:-1;if(direction&&direction!==sign)throw new Error('MIXED_MOVE_DIRECTIONS_REQUIRE_SEPARATE_OPERATIONS');direction=sign;}
   changes.push({before:before,after:desired,tolerance:0.5/sourceFps+0.5/fps+0.000001});
  }
  // Only Premiere's native links determine the group. Preserve intentional offsets.
  if(!p.allowUnlinked)for(i=0;i<changes.length;i++){
   var current=changes[i],links=PrBridgeTracks.links(PrBridgeEditing.find(s,current.before.nodeId).clip);
   current.links=links;
   for(j=0;j<links.length;j++){
    var peer=null;
    for(var q=0;q<changes.length;q++)if(changes[q].before.nodeId===links[j])peer=changes[q];
    if(!peer)throw new Error('SYNCED_PEERS_MUST_BE_INCLUDED');
    for(var z=0;z<4;z++){var field=['start','end','inPoint','outPoint'][z];
     if(Math.abs((peer.after[field]-peer.before[field])-(current.after[field]-current.before[field]))>0.000000001)throw new Error('SYNCED_PEERS_MUST_REMAIN_ALIGNED');
    }
   }
  }
  for(i=0;i<changes.length;i++){
   var c=changes[i].after;
   for(j=0;j<all.length;j++){var other=all[j];if(selected[other.nodeId]){for(var k=0;k<changes.length;k++)if(changes[k].after.nodeId===other.nodeId)other=changes[k].after;}
    if(other.nodeId!==c.nodeId&&other.type===c.type&&other.track===c.track&&other.start<c.end-0.5/fps&&other.end>c.start+0.5/fps)throw new Error('DESTINATION_OCCUPIED');
   }
  }
  return {ok:true,baseline:PrBridgeEditing.state(s),changes:changes,direction:direction};
 },
 apply:function(p){var s=PrBridgeHost.target(p.target);if(PrBridgeEditing.state(s)!==p.prepared.baseline)throw new Error('TIMELINE_CHANGED');
  // Move the rightmost items first for forward moves, the leftmost first for backward moves.
  var changes=p.prepared.changes.slice(0);changes.sort(function(a,b){return p.prepared.direction>0?b.before.start-a.before.start:a.before.start-b.before.start;});
  for(var i=0;i<changes.length;i++){var x=changes[i],clip=PrBridgeEditing.find(s,x.before.nodeId).clip,t=new Time();if(x.links&&PrBridgeJSON.stringify(PrBridgeTracks.links(clip))!==PrBridgeJSON.stringify(x.links))throw new Error('LINKS_CHANGED');
   if(Math.abs(x.after.inPoint-x.before.inPoint)>0.000001){t.seconds=x.after.inPoint;clip.inPoint=t;}
   if(Math.abs(x.after.outPoint-x.before.outPoint)>0.000001){t=new Time();t.seconds=x.after.outPoint;clip.outPoint=t;}
   if(Math.abs(clip.start.seconds-x.after.start)>0.000001){t=new Time();t.seconds=x.after.start-clip.start.seconds;if(clip.move(t)===false)throw new Error('CLIP_MOVE_FAILED');}
   if(Math.abs(clip.end.seconds-x.after.end)>0.000001){t=new Time();t.seconds=x.after.end;clip.end=t;}
  }
  var oldItems=PrBridgeJSON.parse(p.prepared.baseline),newItems=PrBridgeHost.all(s),selected={};
  if(oldItems.length!==newItems.length)throw new Error('UNEXPECTED_TIMELINE_MUTATION');
  for(i=0;i<changes.length;i++)selected[changes[i].before.nodeId]=true;
  for(i=0;i<oldItems.length;i++)if(!selected[oldItems[i].nodeId]){var unchanged=null;for(var n=0;n<newItems.length;n++)if(newItems[n].nodeId===oldItems[i].nodeId)unchanged=newItems[n];if(PrBridgeJSON.stringify(unchanged)!==PrBridgeJSON.stringify(oldItems[i]))throw new Error('UNEXPECTED_TIMELINE_MUTATION');}
  var result=this.verify({target:p.target,changes:p.prepared.changes});if(!result.ok)throw new Error(result.code);return {ok:true,changes:p.prepared.changes};
 },
 verify:function(p){var s=PrBridgeHost.target(p.target),all=PrBridgeHost.all(s);for(var i=0;i<p.changes.length;i++){var x=p.changes[i],actual=null;for(var j=0;j<all.length;j++)if(all[j].nodeId===x.after.nodeId)actual=all[j];if(!actual||actual.sourcePath!==x.after.sourcePath||actual.track!==x.after.track||actual.type!==x.after.type)throw new Error('CLIP_IDENTITY_CHANGED');for(var k=0;k<4;k++){var name=['start','end','inPoint','outPoint'][k];if(Math.abs(actual[name]-x.after[name])>0.000000001)throw new Error('GEOMETRY_VERIFY_FAILED');}}return {ok:true,checked:p.changes.length};}
};
