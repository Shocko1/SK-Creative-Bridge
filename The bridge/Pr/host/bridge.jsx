/* Premiere project helpers in the SK host namespace. ES3. */
var PrBridgeHost = {
 target: function(t) {
  if (!app.project || !t || !t.projectPath || PrBridgeBase._normPath(app.project.path) !== PrBridgeBase._normPath(t.projectPath)) throw new Error('PROJECT_TARGET_MISMATCH');
  if(t.documentId && String(app.project.documentID)!==String(t.documentId))throw new Error('PROJECT_DOCUMENT_MISMATCH');
  var s=app.project.activeSequence;
  if(!s || String(s.sequenceID)!==String(t.sequenceId)) throw new Error('SEQUENCE_TARGET_MISMATCH');
  return s;
 },
 ticks:function(t){
  if (t && typeof t.ticks==='string' && /^-?[0-9]+$/.test(t.ticks)) return t.ticks;
  if (!t || !isFinite(t.seconds) || Math.abs(t.seconds*254016000000)>9007199254740991) throw new Error('EXACT_TICKS_UNAVAILABLE');
  return String(Math.round(t.seconds*254016000000));
 },
 sameTiming:function(a,b){
  var names=['inPoint','outPoint','start','end'];
  for(var i=0;i<names.length;i++){
   var k=names[i];
   if(b[k+'Ticks']!==undefined){if(a[k+'Ticks']!==b[k+'Ticks'])return false;}
   else if(a[k]!==b[k])return false;
  }
  return true;
 },
 info: function(c,track,type) {
  // Each getter crosses the ExtendScript/native boundary. Resolve each handle once per snapshot.
  var gain=null,component,prop,props,x,y,mediaPath='';
  if(type==='audio'){
   var components=c.components,n=components.numItems;
   for(x=0;x<n;x++){
    component=components[x];
    if(component.matchName==='AE.ADBE Audio Volume'||component.displayName==='Volume'){
     props=component.properties;
     var count=props.numItems;
     for(y=0;y<count;y++){
      prop=props[y];
      if(prop.displayName==='Level')gain=Number(prop.getValue());
     }
    }
   }
  }
  try{var item=c.projectItem;if(item)mediaPath=item.getMediaPath()||'';}catch(ignore){}
  var sourceIn=c.inPoint,sourceOut=c.outPoint,start=c.start,end=c.end;
  return {nodeId:String(c.nodeId),track:track,type:type,sourcePath:mediaPath,
          inPointTicks:this.ticks(sourceIn),outPointTicks:this.ticks(sourceOut),startTicks:this.ticks(start),endTicks:this.ticks(end),
          inPoint:sourceIn.seconds,outPoint:sourceOut.seconds,start:start.seconds,end:end.seconds,disabled:!!c.disabled,gain:gain};
 },
 all: function(s) {
  var out=[],groups=[s.videoTracks,s.audioTracks];
  for(var g=0;g<2;g++){
   var tracks=groups[g],n=tracks.numTracks;
   for(var t=0;t<n;t++){
    var clips=tracks[t].clips,count=clips.numItems;
    for(var i=0;i<count;i++)out.push(this.info(clips[i],t,g?'audio':'video'));
   }
  }
  return out;
 },
 range: function(s,start,end,tailOnly) {
  var out=[],groups=[s.videoTracks,s.audioTracks];
  for(var g=0;g<2;g++)for(var t=0;t<groups[g].numTracks;t++){
   var clips=groups[g][t].clips,count=clips.numItems;
   // In an uninterrupted append chunk, only its last video/audio items can touch the new range.
   // The full sequence is checked at preflight and again before saving.
   for(var i=tailOnly?Math.max(0,count-1):0;i<count;i++){
    var clip=clips[i];
    if(clip.start.seconds<end&&clip.end.seconds>start)out.push({clip:clip,track:t,type:g?'audio':'video'});
   }
  }
  return out;
 },
 appendEnd: function(items,fps) {
  var end=0;
  for(var i=0;i<items.length;i++)end=Math.max(end,items[i].end);
  return Math.ceil((end-0.000001)*fps)/fps;
 },
 sourceTiming: function(item,source,fps) {
  var interpreted=0;
  try{if(item&&typeof item.getFootageInterpretation==='function')interpreted=Number(item.getFootageInterpretation().frameRate);}catch(ignore){}
  var valid=isFinite(interpreted)&&interpreted>0.1;
  return {sourceFps:valid?interpreted:(source&&source.fps||fps),sourceFpsOrigin:valid?'premiere':'probe-or-sequence',averageFps:source&&source.averageFps||null,nominalFps:source&&source.nominalFps||null};
 },
 clipBounds: function(c,at,fps,timing,expectedAudioTracks) {
  var rate=timing.sourceFps,a=Math.round(c.in*rate)/rate,b=Math.round(c.out*rate)/rate;
  var end=Math.round((at+b-a)*fps)/fps;
  if(b<=a||end<=at)throw new Error('SUBFRAME_RANGE');
  return {inPoint:a,outPoint:b,start:at,end:end,sourceFps:rate,sourceFpsOrigin:timing.sourceFpsOrigin,averageFps:timing.averageFps,nominalFps:timing.nominalFps,timingTolerance:0.5/rate+0.5/fps+0.000001,expectedAudioTracks:expectedAudioTracks};
 },
 markerTime: function(s,d) {if(d.kind==='seconds')return d.seconds;var m=s.markers.getFirstMarker(),matches=[];while(m){if(String(m.name)===d.name)matches.push(m.start.seconds);m=s.markers.getNextMarker(m);}if(matches.length!==1)throw new Error('MARKER_NOT_UNIQUE');return matches[0]+Number(d.offsetSeconds||0);},
 preflight: function(p) {
  var s=this.target(p.target),fps=254016000000/Number(s.timebase),existing=this.all(s),clips=[],sources={},start;
  if(p.destination.kind==='append'){
   start=this.appendEnd(existing,fps);
   if(Math.abs(start-p.destination.expectedEnd)>0.000001)throw new Error('STALE_APPEND_END');
  }else start=Math.round(this.markerTime(s,p.destination)*fps)/fps;
  if(!isFinite(start)||start<0)throw new Error('INVALID_DESTINATION');
  var at=start;
  for(var i=0;i<p.clips.length;i++){
   var c=p.clips[i],key='$'+c.sourcePath,source=p.sourceInfo&&p.sourceInfo[c.sourcePath];
   if(!sources[key]){
    if(!(new File(c.sourcePath)).exists)throw new Error('SOURCE_NOT_FOUND');
    sources[key]=this.sourceTiming(PrBridgeBase._findProjectItemByPath(app.project.rootItem,c.sourcePath),source,fps);
   }
   var bounds=this.clipBounds(c,at,fps,sources[key],source?source.audioTracks:(p.audio?p.audio.trackCount:null));
   if(source&&source.videoStreams===0)bounds.audioOnly=true;
   if(source&&source.layouts)bounds.layouts=source.layouts;
   clips.push(bounds);at=bounds.end;
  }
  for(var j=0;j<existing.length;j++)if(existing[j].start<at-0.000001&&existing[j].end>start+0.000001)throw new Error('DESTINATION_OCCUPIED');
  if(!s.videoTracks.numTracks||(!s.audioTracks.numTracks&&clips[0].expectedAudioTracks!==0))throw new Error('TRACKS_UNAVAILABLE');

  return {ok:true,supportsChunk:true,fps:fps,start:start,end:at,clips:clips,baseline:existing};
 },
 insertChunk: function(p){
  if(!p.clips||p.clips.length<1||p.clips.length>10||p.prepared.clips.length!==p.clips.length)throw new Error('INVALID_HOST_CHUNK');
  var at=(new Date()).getTime(),rows=[],readbackMs=0;
  for(var i=0;i<p.clips.length;i++){
   p.index=i;
   try{
    var step=this.insert(p,i>0);step.receipt.index=p.indexOffset+i;
    rows.push(step.receipt);readbackMs+=step.readbackMs;p.previousEnd=step.receipt.appendEnd;
   }catch(e){return {ok:false,receipts:rows,code:String(e.message),diagnostics:e.diagnostics||{}};}
   if((new Date()).getTime()-at>=2000)break;
  }
  return {ok:true,receipts:rows,readbackMs:readbackMs};
 },
 verifyAudioOnly:function(entry,info,bounds,sourcePath,fps){
  // Premiere 27 can shorten both the source Out and the timeline end of a
  // freshly inserted WAV by one frame. The destination was preflighted empty.
  var precision=0.000001,frame=1/fps;
  if(entry.type!=='audio'||PrBridgeBase._normPath(info.sourcePath)!==PrBridgeBase._normPath(sourcePath)||
     Math.abs(info.start-bounds.start)>precision||Math.abs(info.inPoint-bounds.inPoint)>precision)throw Error('AUDIO_SOURCE_OR_START_CHANGED');
  if(Math.abs(bounds.end-info.end-frame)<=precision&&Math.abs(bounds.outPoint-info.outPoint-frame)<=precision){
   var nativeClip=entry.clip,t=new Time(),scale=254016000000;
   if(Math.max(bounds.end,bounds.outPoint)*scale>9007199254740991)throw Error('AUDIO_BOUNDS_UNREPRESENTABLE');
   t.ticks=String(Math.round(bounds.outPoint*scale));nativeClip.outPoint=t;
   if(Math.abs(nativeClip.end.seconds-bounds.end)>precision){
    t=new Time();t.ticks=String(Math.round(bounds.end*scale));nativeClip.end=t;
   }
   var corrected=this.info(nativeClip,entry.track,entry.type);
   if(corrected.nodeId!==info.nodeId||corrected.sourcePath!==info.sourcePath)throw Error('AUDIO_SOURCE_CHANGED');
   info=corrected;
  }
  if(Math.abs(info.start-bounds.start)>precision||Math.abs(info.end-bounds.end)>precision||
     Math.abs(info.inPoint-bounds.inPoint)>precision||Math.abs(info.outPoint-bounds.outPoint)>precision)throw Error('AUDIO_ONLY_TIMING_MISMATCH');
  return info;
 },
 insert: function(p,continuing) {
  var s=this.target(p.target),c=p.clips[p.index],fps=p.prepared.fps,i;
  var preparedBounds=p.prepared.clips[p.index],start=p.previousEnd===undefined?preparedBounds.start:p.previousEnd;
  var epsilon=0.000001,source=p.sourceInfo&&p.sourceInfo[c.sourcePath];
  var bounds=this.clipBounds(c,start,fps,preparedBounds,preparedBounds.expectedAudioTracks);
  var checkedEnd=bounds.end,videoExpected=preparedBounds.audioOnly?0:1,append=p.destination.kind==='append';
  // Sequence.end is a native upper bound. For nonzero timecode or missing end metadata, use a full scan.
  var ticks=Number(s.end),precisionSafe=ticks>0&&ticks<=9007199254740991&&Number(s.zeroPoint)===0;
  var atTail=append&&(continuing===true||(precisionSafe&&ticks/254016000000<=bounds.start+epsilon));
  if(this.range(s,bounds.start+epsilon,append?Infinity:bounds.end-epsilon,atTail).length)throw new Error(append?'STALE_APPEND_END':'DESTINATION_CHANGED');
  var item=PrBridgeBase._findProjectItemByPath(app.project.rootItem,c.sourcePath);
  if(!item){if(!app.project.importFiles([new File(c.sourcePath).fsName],true,app.project.rootItem,false))throw new Error('IMPORT_FAILED');item=PrBridgeBase._findProjectItemByPath(app.project.rootItem,c.sourcePath);}
  if(!item)throw new Error('SOURCE_NOT_LOCATED');
  var timing=this.sourceTiming(item,source||{fps:preparedBounds.sourceFps,averageFps:preparedBounds.averageFps,nominalFps:preparedBounds.nominalFps},fps);
  bounds=this.clipBounds(c,start,fps,timing,preparedBounds.expectedAudioTracks);
  if(!append&&bounds.end>checkedEnd&&this.range(s,bounds.start+epsilon,bounds.end-epsilon).length)throw new Error('DESTINATION_CHANGED');
  // No automatic swap, gain, track mute, or marker. Existing source interpretation is preserved by default.
  if(p.audio&&p.audio.channelMap){var mapping=item.getAudioChannelMapping;if(!mapping||typeof item.setAudioChannelMapping!=='function')throw new Error('AUDIO_MAPPING_UNSUPPORTED');for(i=0;i<p.audio.channelMap.length;i++)if(!mapping.setMappingForChannel(i,p.audio.channelMap[i]))throw new Error('AUDIO_MAPPING_FAILED');if(!item.setAudioChannelMapping(mapping))throw new Error('AUDIO_MAPPING_FAILED');}
  var priorIn=item.getInPoint(4).seconds,priorOut=item.getOutPoint(4).seconds,when=new Time();when.seconds=bounds.start;
  try{item.setInPoint(bounds.inPoint+0.000000001,4);item.setOutPoint(bounds.outPoint+0.000000001,4);if(s.overwriteClip(item,when,0,0)===false)throw new Error('INSERT_FAILED');}
  finally{item.setInPoint(priorIn,4);item.setOutPoint(priorOut,4);}
  var readStarted=(new Date()).getTime();
  var affected=this.range(s,bounds.start+epsilon,bounds.end-epsilon,append),added=[];
  for(i=0;i<affected.length;i++)added.push(this.info(affected[i].clip,affected[i].track,affected[i].type));
  if(preparedBounds.audioOnly){
   if(added.length!==preparedBounds.expectedAudioTracks)throw Error('INSERTION_TRACK_MISMATCH');
   for(i=0;i<added.length;i++)added[i]=this.verifyAudioOnly(affected[i],added[i],bounds,c.sourcePath,fps);
  }
  var videoCount=0,audioCount=0;
  for(i=0;i<added.length;i++){var a=added[i];if(Math.abs(a.start-bounds.start)>(bounds.timingTolerance||1/p.prepared.fps)||Math.abs(a.end-bounds.end)>(bounds.timingTolerance||1/p.prepared.fps)||PrBridgeBase._normPath(a.sourcePath)!==PrBridgeBase._normPath(c.sourcePath)||Math.abs(a.inPoint-bounds.inPoint)>(bounds.timingTolerance||1/p.prepared.fps)||Math.abs(a.outPoint-bounds.outPoint)>(bounds.timingTolerance||1/p.prepared.fps)){var mismatch=new Error('INSERTION_MISMATCH');mismatch.diagnostics={expected:bounds,actual:added};throw mismatch;}if(a.type==='video')videoCount++;else audioCount++;}
  if(videoCount!==videoExpected||(bounds.expectedAudioTracks===null&&!audioCount)||(bounds.expectedAudioTracks!==null&&audioCount!==bounds.expectedAudioTracks)||(p.audio&&audioCount!==p.audio.trackCount))throw new Error('INSERTION_TRACK_MISMATCH');
  var removedAudio=0;
  if(p.audio&&p.audio.tracks)for(var k=0;k<p.audio.tracks.length;k++){
   var rule=p.audio.tracks[k],track=s.audioTracks[rule.index],clip=null;
   for(var n=0;n<track.clips.numItems;n++)if(Math.abs(track.clips[n].start.seconds-bounds.start)<0.5/p.prepared.fps){clip=track.clips[n];break;}
   if(!clip)throw new Error('AUDIO_CLIP_MISSING');
   if(rule.remove){if(clip.remove(false,false)===false)throw new Error('AUDIO_REMOVE_FAILED');removedAudio++;continue;}
   if(rule.mute!==undefined){clip.disabled=rule.mute;if(!!clip.disabled!==rule.mute)throw new Error('AUDIO_MUTE_UNSUPPORTED');}
   if(rule.gainDb!==undefined||rule.level!==undefined){if(rule.gainDb!==undefined&&rule.level!==undefined)throw Error('CONFLICTING_AUDIO_GAIN');var level=null;for(var x=0;x<clip.components.numItems;x++)if((clip.components[x].matchName==='AE.ADBE Audio Volume'||clip.components[x].displayName==='Volume'))for(var y=0;y<clip.components[x].properties.numItems;y++)if(clip.components[x].properties[y].displayName==='Level')level=clip.components[x].properties[y];if(!level)throw new Error('AUDIO_LEVEL_UNSUPPORTED');if(level.isTimeVarying())throw new Error('KEYFRAMED_GAIN_UNSUPPORTED');var value=rule.level!==undefined?rule.level:Math.pow(10,(rule.gainDb-15)/20);level.setValue(value,true);if(Math.abs(Number(level.getValue())-value)>0.00001)throw new Error('AUDIO_LEVEL_VERIFY_FAILED');}
  }
  if(p.audio&&p.audio.tracks&&p.audio.tracks.length){
   affected=this.range(s,bounds.start+epsilon,bounds.end-epsilon,append);added=[];
   for(i=0;i<affected.length;i++)added.push(this.info(affected[i].clip,affected[i].track,affected[i].type));
  }
  var finalVideo=0,finalAudio=0,actualVideoEnd=0;
  for(i=0;i<added.length;i++)if(added[i].type==='video'){finalVideo++;actualVideoEnd=added[i].end;}else finalAudio++;
  if(preparedBounds.audioOnly){bounds.audioOnly=true;actualVideoEnd=this.appendEnd(added,fps);}
  if(preparedBounds.layouts)bounds.layouts=preparedBounds.layouts;
  if(!added.length||finalVideo!==videoExpected||finalAudio!==audioCount-removedAudio)throw new Error('POST_AUDIO_TRACK_MISMATCH');
  if(p.markers){var mark=s.markers.createMarker(bounds.start);mark.name=String(c.title||'Clip '+((p.indexOffset||0)+p.index+1));mark.end=bounds.end;mark.comments=String(c.note||'');}
  return {ok:true,readbackMs:(new Date()).getTime()-readStarted,receipt:{index:p.index,items:added,bounds:bounds,actualVideoEnd:actualVideoEnd,appendEnd:this.appendEnd(added,fps)}};
 },
 verify: function(p){var s=this.target(p.target),all=this.all(s),lookup={},failures=[],checked=0;if(p.snapshotOnly===true)return {ok:true,items:all,appendEnd:this.appendEnd(all,254016000000/Number(s.timebase))};if(!p.receipts||!p.receipts.length)return {ok:false,checkedItems:0,failures:[{code:'EMPTY_RECEIPTS'}],items:all};for(var i=0;i<all.length;i++)lookup[all[i].nodeId]=all[i];
  if(p.baseline){
   var expectedCount=p.baseline.length;
   for(i=0;i<p.receipts.length;i++)expectedCount+=p.receipts[i].items.length;
   if(all.length!==expectedCount)failures.push({code:'UNEXPECTED_TIMELINE_ITEM_COUNT'});
   for(i=0;i<p.baseline.length;i++){
    var baselineItem=p.baseline[i];
    var matching=lookup[baselineItem.nodeId];
    if(!matching||!this.sameTiming(matching,baselineItem)||matching.type!==baselineItem.type||matching.track!==baselineItem.track||
       matching.disabled!==baselineItem.disabled||matching.gain!==baselineItem.gain||matching.sourcePath!==baselineItem.sourcePath)
      failures.push({nodeId:baselineItem.nodeId,code:'UNRELATED_TIMELINE_ITEM_CHANGED'});
   }
  }
  for(var r=0;r<p.receipts.length;r++){
   var receipt=p.receipts[r],expectedVideos=0;
   for(var j=0;j<receipt.items.length;j++){
    var wanted=receipt.items[j],actual=lookup[wanted.nodeId],reason=null;
    if(wanted.type==='video')expectedVideos++;
    if(!actual)reason='CLIP_MISSING';
    else if(!this.sameTiming(actual,wanted))reason='CLIP_TIMING_DRIFTED_TICKS';
    else if(actual.type!==wanted.type||actual.track!==wanted.track||PrBridgeBase._normPath(actual.sourcePath)!==PrBridgeBase._normPath(wanted.sourcePath)||actual.disabled!==wanted.disabled||(wanted.gain!==null&&Math.abs(actual.gain-wanted.gain)>0.00001))reason='CLIP_CHANGED';
    if(reason)failures.push({index:r,nodeId:wanted.nodeId,code:reason});else checked++;
   }
   if(!receipt.items.length||expectedVideos!==(receipt.bounds&&receipt.bounds.audioOnly?0:1))failures.push({index:r,code:'INVALID_RECEIPT_VIDEO_COUNT'});
  }return {ok:failures.length===0,checkedItems:checked,failures:failures,items:all,appendEnd:this.appendEnd(all,254016000000/Number(s.timebase))};
 },
 markerOwner:function(p){
  var s=this.target(p.target);
  if(p.scope!=='source')return s;
  // Use a master ProjectItem, never the clip instance ID or a bin display name.
  var item=PrBridgeProject.find(app.project,p.sourceItemId);
  if(!item||String(item.nodeId)!==p.sourceItemId||Number(item.type)===2||typeof item.getMarkers!=='function'||
     (typeof item.isSequence==='function'&&item.isSequence()))throw Error('SOURCE_MARKERS_UNAVAILABLE');
  var markers=item.getMarkers(),end=item.getOutPoint(4),path=String(item.getMediaPath()||'');
  if(!markers||!path||!end||!(Number(end.ticks)>0))throw Error('SOURCE_MARKERS_UNAVAILABLE');
  var identity={sourceItemId:String(item.nodeId),path:path,outTicks:String(end.ticks)};
  if(p.identity&&!PrBridgeTracks.same(identity,p.identity))throw Error('MARKER_SOURCE_CHANGED');
  return {markers:markers,end:identity.outTicks,identity:identity};
 },
 markerInventory:function(seq,includeObjects){
  var collection=seq.markers,item=collection.getFirstMarker(),rows=[],objects=[],color,i;
  while(item){
   i=rows.length;
   if(i>=1000000)throw Error('MARKER_COLLECTION_INVALID');
   color=null;
   try{var value=item.getColorByIndex(i);if(typeof value==='number'&&value>=0&&value<=7)color=value;}catch(ignore){}
   rows.push({name:String(item.name),guid:String(item.guid),startTicks:String(item.start.ticks),endTicks:String(item.end.ticks),
     comments:String(item.comments||''),markerType:String(item.type||''),colorIndex:color});
   if(rows[i].markerType==='WebLink'){
    rows[i].url=String(item.getWebLinkURL()||'');rows[i].frameTarget=String(item.getWebLinkFrameTarget()||'');
   }
   if(includeObjects)objects.push(item);
   item=collection.getNextMarker(item);
  }
  return {rows:rows,objects:objects};
 },
 markerMatch:function(row,p){
  function compare(a,b){
   var left=String(a),right=String(b),j,d;
   if(left.length!==right.length)return left.length-right.length;
   for(j=0;j<left.length;j++){d=left.charCodeAt(j)-right.charCodeAt(j);if(d!==0)return d;}
   return 0;
  }
  return (!p.name||p.name===row.name)&&(!p.guid||p.guid===row.guid)&&
   (typeof p.colorIndex!=='number'||p.colorIndex===row.colorIndex)&&
   (!p.fromTicks||compare(row.startTicks,p.fromTicks)>=0)&&(!p.toTicks||compare(row.startTicks,p.toTicks)<0);
 },
 markerTimeExact:function(marker,field,seconds,ticks){
  // The marker API accepts seconds. Premiere may truncate a fractional-frame
  // decimal just below its intended tick. Correct only this exact conversion
  // error on the same marker and still require an exact native readback.
  marker[field]=seconds;
  var current=String(marker[field].ticks),wanted=Number(ticks),miss=wanted-Number(current);
  if(current===ticks)return;
  if(wanted<=9007199254740991&&Math.abs(miss)===1){
   marker[field]=(wanted+miss*0.375)/254016000000;
   if(String(marker[field].ticks)===ticks)return;
  }
  throw Error('MARKER_TIME_MISMATCH');
 },
 markerPatch:function(seq,marker,v,i,prior){
  var time=typeof v.startTicks==='string'?v.startSeconds:Number(prior.startTicks)/254016000000;
  if(time<0||time>=Number(seq.end)/254016000000||typeof v.endTicks==='string'&&(v.endSeconds>Number(seq.end)/254016000000||v.endSeconds<time))throw Error('MARKER_OUTSIDE_SEQUENCE');
  if(typeof v.colorIndex==='number'&&(prior.colorIndex===null||typeof marker.setColorByIndex!=='function'))throw Error('MARKER_COLOR_UNAVAILABLE');
  if(v.markerType){
   if(v.markerType==='WebLink')marker.setTypeAsWebLink(v.url,v.frameTarget);
   else if(v.markerType==='Comment')marker.setTypeAsComment();
   else if(v.markerType==='Chapter')marker.setTypeAsChapter();
   else if(v.markerType==='Segmentation')marker.setTypeAsSegmentation();
   else throw Error('INVALID_MARKER_TYPE');
  }
  if(typeof v.colorIndex==='number')marker.setColorByIndex(v.colorIndex,i);
  if(typeof v.startTicks==='string'){
   if(time>Number(prior.endTicks)/254016000000)this.markerTimeExact(marker,'end',v.endSeconds,v.endTicks);
   this.markerTimeExact(marker,'start',time,v.startTicks);
  }
  if(typeof v.endTicks==='string')this.markerTimeExact(marker,'end',v.endSeconds,v.endTicks);
  if(typeof v.comments==='string')marker.comments=v.comments;
  if(typeof v.name==='string')marker.name=v.name;
 },
 markerChange:function(p){
  var seq=this.markerOwner(p),markers=seq.markers,current=this.markerInventory(seq,true),rows=current.rows,selected=[],i;
  if(!PrBridgeTracks.same(rows,p.expected))throw Error('MARKER_COLLECTION_CHANGED');
  // The Node adapter checked the half-open tick interval and color using BigInt.
  // Require that exact ordered GUID subset of this unchanged collection.
  if(!p.guids||p.guids.length!==p.count||p.count<1||p.count>2000)throw Error('MARKER_SELECTION_CHANGED');
  for(i=0;i<rows.length;i++){
   if(selected.length<p.count&&rows[i].guid===p.guids[selected.length])selected.push(i);
  }
  if(selected.length!==p.count)throw Error('MARKER_SELECTION_CHANGED');
  if(p.mode==='update'){
   if(selected.length!==1)throw Error('MARKER_NOT_UNIQUE');
   i=selected[0];
   var marker=current.objects[i],v=p.values,prior=rows[i];
   this.markerPatch(seq,marker,v,i,prior);
  }else if(p.mode==='remove'||p.mode==='clear'){
   if(typeof markers.deleteMarker!=='function')throw Error('MARKER_DELETE_UNAVAILABLE');
   for(i=selected.length-1;i>=0;i--)markers.deleteMarker(current.objects[selected[i]]);
  }else throw Error('INVALID_MARKER_OPERATION');
  return {ok:true,items:this.markerInventory(seq,false).rows};
 },
 sequenceMarkers:function(p,create){
  var seq=this.markerOwner(p),markers=seq.markers,rows=this.markerInventory(seq,false).rows,items=[],total=0;
  var first=p.offset||0,limit=p.limit||1;
  for(var i=0;i<rows.length;i++){
   if(this.markerMatch(rows[i],p)){
    if(total>=first&&items.length<limit)items.push(rows[i]);
    total++;
   }
  }
  if(create){
   if(total)throw Error('MARKER_NAME_EXISTS');
   if(p.seconds<0||p.seconds>=Number(seq.end)/254016000000)throw Error('MARKER_OUTSIDE_SEQUENCE');
   if(p.occurrence){
    var probe=PrBridgeTimelineItems.editProbe({target:p.target,nodeId:p.occurrence.nodeId}),id=p.occurrence;
    if(probe.marks.speed!==1||probe.marks.reversed||!this.sameTiming(probe.clip,id)||probe.clip.sourcePath!==id.sourcePath||probe.clip.track!==id.track||probe.clip.type!==id.type)throw Error('OCCURRENCE_CHANGED');
   }
   if(p.values&&p.values.endSeconds>Number(seq.end)/254016000000)throw Error('MARKER_OUTSIDE_SEQUENCE');
   var marker=markers.createMarker(p.seconds);
   if(!marker)throw Error('MARKER_ADD_FAILED');
   if(String(marker.start.ticks)!==p.startTicks){
    var drift=Number(p.startTicks)-Number(marker.start.ticks);
    if(Math.abs(drift)!==1)throw Error('MARKER_TIME_MISMATCH');
    if(drift>0)this.markerTimeExact(marker,'end',p.seconds,p.startTicks);
    this.markerTimeExact(marker,'start',p.seconds,p.startTicks);
    this.markerTimeExact(marker,'end',p.seconds,p.startTicks);
   }
   marker.name=p.name;
   if(p.values){
    var inventory=this.markerInventory(seq,true),rowIndex=-1;
    for(i=0;i<inventory.rows.length;i++)if(inventory.rows[i].guid===String(marker.guid))rowIndex=i;
    if(rowIndex<0)throw Error('MARKER_UNVERIFIED');
    this.markerPatch(seq,marker,p.values,rowIndex,inventory.rows[rowIndex]);
   }
   if(String(marker.start.ticks)!==p.startTicks)throw Error('MARKER_TIME_MISMATCH');
  }
  var result={ok:true,items:items,total:total,nextOffset:total>first+limit?first+limit:null};
  if(seq.identity)result.identity=seq.identity;
  return result;
 },
 dispatch:function(action,json){try{if(typeof PrBridgeEditing!=='undefined'){PrBridgeEditing._lookupCache=null;PrBridgeEditing._useLookupCache=action==='editPrepare'||action==='editApply'||action==='editVerify'||action==='parameters'||action==='automationRead'||action==='automationPrepare'||action==='automationApply';}var p=PrBridgeJSON.parse(json||'{}'),result;if(action==='advancedFixtureSpeed')result=PrBridgeAdvanced.fixtureSpeed(p);else if(action==='advancedProxy')result=PrBridgeAdvanced.proxy(p);else if(action==='advancedRead')result=PrBridgeAdvanced.state(p);else if(action==='advancedContext')result=PrBridgeAdvanced.context(p);else if(action==='advancedMulticam')result=PrBridgeAdvanced.multicam(p);else if(action==='advancedApply')result=PrBridgeAdvanced.apply(p);else if(action==='sequenceMarkerChange')result=this.markerChange(p);else if(action==='sequenceMarkers'||action==='sequenceMarkerAdd')result=this.sequenceMarkers(p,action==='sequenceMarkerAdd');else if(action==='projectStatus')result=PrBridgeProject.status();else if(action==='retireEmptyTest')result=PrBridgeProject.retireEmptyTest();else if(action==='projectCloseSaved')result=PrBridgeProject.closeSaved(p);else if(action==='projectLifecycle')result=PrBridgeProject.lifecycle(p);else if(action==='projectTree')result=PrBridgeProject.tree(p);else if(action==='projectReferencePreview')result=PrBridgeProject.referencePreview(p);else if(action==='projectPanelEdit')result=PrBridgeProject.panelEdit(p);else if(action==='projectEmptySequence')result=PrBridgeProject.emptySequence(p);else if(action==='projectSequenceVerify')result=PrBridgeProject.sequenceVerify(p);else if(action==='cloneVideoPrepare')result=PrBridgeCloneVideo.prepare(p);else if(action==='cloneVideoVerifyNew')result=PrBridgeCloneVideo.verifyNew(p);else if(action==='cloneVideoVerifyReplay')result=PrBridgeCloneVideo.verifyReplay(p);else if(action==='audioTransitionPrepare')result=PrBridgeAudioTransition.prepare(p);else if(action==='audioTransitionApply')result=PrBridgeAudioTransition.apply(p);else if(action==='audioTransitionVerify')result=PrBridgeAudioTransition.verify(p);else if(action==='ripplePrepare')result=PrBridgeRipple.prepare(p);else if(action==='rippleVerify')result=PrBridgeRipple.verify(p);else if(action==='repairLinks')result=PrBridgeTimelineItems.repairLinks(p);else if(action==='slipPicture')result=PrBridgeTimelineItems.slipPicture(p);else if(action==='editProbe')result=PrBridgeTimelineItems.editProbe(p);else if(action==='timelineItemsInspect')result=PrBridgeTimelineItems.inspect(p);else if(action==='timelineItemsPrepare')result=PrBridgeTimelineItems.prepare(p);else if(action==='timelineItemsApply')result=PrBridgeTimelineItems.apply(p);else if(action==='timelineItemsVerify')result=PrBridgeTimelineItems.verify(p);else if(action==='projectItemPlacePrepare')result=PrBridgeTimelineItems.placePrepare(p);else if(action==='projectItemPlaceApply')result=PrBridgeTimelineItems.placeApply(p);else if(action==='projectItemPlaceVerify')result=PrBridgeTimelineItems.placeVerify(p);else if(action==='refreshDynamicLink')result=PrBridgeTimelineItems.refreshDynamicLink(p);else if(action==='replacementSource')result=PrBridgeTimelineItems.sourceForReplacement(p);else if(action==='timelineRazorPrepare')result=PrBridgeTimelineRazor.prepare(p);else if(action==='timelineRazorCompare')result=PrBridgeTimelineRazor.compare(p);else if(action==='timelineRazorQe')result=PrBridgeTimelineRazor.qeCut(p);else if(action==='timelineRazorVerify')result=PrBridgeTimelineRazor.verify(p);else if(action==='mediaEncoder'&&typeof MeBridgePremiere!=='undefined')result=MeBridgePremiere.execute(p);else if(action==='effectPresetStatus')result=PrBridgeEffectPresets.lookup(p);else if(action==='productionExport')result=PrBridgePreview.exportProduction(p);else if(action==='sequenceCreateCheck')result=PrBridgeAutomation.sequenceCreateCheck(p);else if(action==='sequenceCreate')result=PrBridgeAutomation.sequenceCreate(p);else if(action==='sequenceCreatedVerify')result=PrBridgeAutomation.sequenceCreatedVerify(p);else if(action==='automationRead')result=PrBridgeAutomation.read(p);else if(action==='automationPrepare')result=PrBridgeAutomation.prepare(p);else if(action==='automationApply')result=PrBridgeAutomation.apply(p);else if(action==='automationVerify')result=PrBridgeAutomation.verify(p);else if(action==='state')result=PrBridgeJSON.parse(PrBridgeBase.getPremiereState());else if(action==='tracksFixture')result=PrBridgeTracks.fixture(p);else if(action==='tracksInspect')result=PrBridgeTracks.inspect(p);else if(action==='tracksPrepare')result=PrBridgeTracks.prepare(p);else if(action==='tracksApply')result=PrBridgeTracks.apply(p);else if(action==='tracksVerify')result=PrBridgeTracks.verify(p);else if(action==='save'){this.target(p.target);result=PrBridgeProject.save(p.target);this.target(p.target);}else if(action==='timeline'||action==='parameters'||action==='setupTest'||action==='closeTest'||action==='captionImport')result=PrBridgeEditing[action](p);else if(action==='placePrepare')result=PrBridgeEditing.placePrepare(p);else if(action==='placeApply')result=PrBridgeEditing.placeApply(p);else if(action==='placeVerify')result=PrBridgeEditing.placeVerify(p);else if(action==='previewExport')result=PrBridgePreview.exportRange(p);else if(action==='geometryPrepare')result=PrBridgeGeometry.prepare(p);else if(action==='geometryApply')result=PrBridgeGeometry.apply(p);else if(action==='geometryVerify')result=PrBridgeGeometry.verify(p);else if(action==='editPrepare')result=PrBridgeEditing.prepare(p);else if(action==='editApply')result=PrBridgeEditing.edit(p);else if(action==='editVerify')result=PrBridgeEditing.verify(p);else if(action==='preflight'||action==='insertChunk'||action==='insert'||action==='verify')result=this[action](p);else throw new Error('UNKNOWN_ACTION');
  // Keep the exact serialized revision, without escaping the entire timeline a second time.
  if(action==='timeline'&&p.skWire==='timeline-v1'&&result.ok&&typeof result.baseline==='string'){
   var original=result.baseline;
   delete result.baseline;
   return 'SK-PAGE-1\n'+PrBridgeJSON.stringify(result)+'\n'+original;
  }
  return PrBridgeJSON.stringify(result);}catch(e){return PrBridgeJSON.stringify({ok:false,code:String(e.message),message:String(e.message),line:e.line||null,diagnostics:e.diagnostics||{}});}}
};
