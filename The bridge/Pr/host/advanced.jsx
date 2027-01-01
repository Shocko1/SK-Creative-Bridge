/* Exact Premiere actions. All input is typed metadata. Never run client code. ES3. */
var PrBridgeAdvanced={
 time:function(value){
  var t=new Time();t.ticks=String(value);
  if(String(t.ticks)!==String(value))throw Error('EXACT_TIME_UNAVAILABLE');
  return t;
 },
 moveDelta:function(to,from){
  // ExtendScript has no BigInt. Subtract the two positions as decimal strings.
  // Converting 1 + 2/30 seconds to an offset in seconds loses one native tick.
  to=String(to);from=String(from);
  if(!/^(0|[1-9][0-9]{0,18})$/.test(to)||!/^(0|[1-9][0-9]{0,18})$/.test(from))throw Error('INVALID_MOVE_TICKS');
  var negative=to.length<from.length||(to.length===from.length&&to<from);
  var a=negative?from:to,b=negative?to:from,borrow=0,digits='';
  for(var i=a.length-1,j=b.length-1;i>=0;i--,j--){
   var digit=a.charCodeAt(i)-48-(j<0?0:b.charCodeAt(j)-48)-borrow;
   borrow=digit<0?1:0;
   digits=String(digit+borrow*10)+digits;
  }
  return this.time((negative?'-':'')+(digits.replace(/^0+/,'')||'0'));
 },
 proxy:function(p){
  PrBridgeHost.target(p.target);
  if(typeof app.getEnableProxies!=='function')throw Error('PROXY_MODE_UNAVAILABLE');
  var result=app.getEnableProxies();
  if(result!==0&&result!==1&&result!==true&&result!==false)throw Error('PROXY_MODE_UNREADABLE');
  var before=!!result;
  if(p.action==='set-proxy'){
   if(before!==p.expected)throw Error('PROXY_MODE_CHANGED');
   if(typeof p.enabled!=='boolean'||typeof app.setEnableProxies!=='function')throw Error('PROXY_MODE_UNAVAILABLE');
   if(before!==p.enabled)app.setEnableProxies(p.enabled?1:0);
   result=app.getEnableProxies();
   if(result!==(p.enabled?1:0)&&result!==p.enabled)throw Error('PROXY_MODE_UNVERIFIED');
  }
  return {ok:true,applicationWide:true,previous:before,enabled:!!result};
 },
 sharedProject:function(){
  var project=app.project;
  function flag(key){
   var v=project[key];return typeof v==='function'?!!project[key]():!!v;
  }
  return flag('isTeamProject')||flag('isSharedProject')||flag('isReadOnly');
 },
 context:function(p){
  var s=PrBridgeHost.target(p.target),q=PrBridgeTracks.qe(s),item=null,type=p.type,index=p.track;
  if(p.nodeId){
   var found=PrBridgeEditing.find(s,p.nodeId),slot=-1;
   type=found.type;index=found.track;
   var lane=(type==='video'?s.videoTracks:s.audioTracks)[index];
   for(var i=0;i<lane.clips.numItems;i++)if(String(lane.clips[i].nodeId)===p.nodeId)slot=i;
   if(slot===-1)throw Error('CLIP_NOT_FOUND');
   item={type:type,track:index,index:slot,expected:PrBridgeHost.info(found.clip,index,type)};
  }
  if((type!=='video'&&type!=='audio')||typeof index!=='number')throw Error('ADVANCED_TARGET_REQUIRED');
  return {ok:true,locked:PrBridgeTracks.locked(PrBridgeTracks.track(q,type,index)),shared:this.sharedProject(),clip:item};
 },
 state:function(p){
  var s=PrBridgeHost.target(p.target),q=PrBridgeTracks.qe(s),items=[],groups=[s.videoTracks,s.audioTracks],tracks=[];
  for(var g=0;g<2;g++)for(var t=0;t<groups[g].numTracks;t++){
   var lane=groups[g][t],type=g?'audio':'video',nativeTrack=PrBridgeTracks.track(q,type,t);
   var locked=PrBridgeTracks.locked(nativeTrack),transitions=[];
   for(var h=0;h<nativeTrack.numItems;h++){
    var el=nativeTrack.getItemAt(h);
    if(el&&String(el.type)==='Transition')transitions.push({start:PrBridgeHost.ticks(el.start),end:PrBridgeHost.ticks(el.end)});
   }
   tracks.push({type:type,track:t,name:String(lane.name),locked:locked,transitions:transitions});
   for(var i=0;i<lane.clips.numItems;i++){
    if(items.length>=900)throw Error('COMPOUND_TIMELINE_LIMIT');
    var c=lane.clips[i],id=String(c.nodeId),projectItem=c.projectItem,raw=PrBridgeTracks.links(c),links=[],j;
    for(j=0;j<raw.length;j++)if(raw[j]!==id)links.push(raw[j]);
    var row={nodeId:id,type:type,track:t,name:String(c.name),master:projectItem?String(projectItem.nodeId):null,
     startTicks:PrBridgeHost.ticks(c.start),endTicks:PrBridgeHost.ticks(c.end),
     inPointTicks:PrBridgeHost.ticks(c.inPoint),outPointTicks:PrBridgeHost.ticks(c.outPoint),
     links:links,locked:locked,disabled:!!c.disabled,speed:typeof c.getSpeed==='function'?Number(c.getSpeed()):null,
     reversed:typeof c.isSpeedReversed==='function'?!!c.isSpeedReversed():null,transition:false,limit:null};
    for(j=0;j<transitions.length;j++)if(Number(row.startTicks)<=Number(transitions[j].end)&&Number(row.endTicks)>=Number(transitions[j].start))row.transition=true;
    try{row.limit=String(projectItem.getOutPoint(g?2:1).ticks);}catch(ignore){}
    items.push(row);
   }
  }
  return {ok:true,timebase:String(s.timebase),items:items,tracks:tracks,shared:this.sharedProject(),markers:PrBridgeHost.markerInventory(s,false).rows};
 },
 fixtureSpeed:function(p){
  var s=PrBridgeHost.target(p.target);
  var exp=/[\\\/]One time use things[\\\/]pr-advanced-profiles-[A-Za-z0-9]{6}[\\\/]Fixture\.prproj$/;
  if(!exp.test(String(app.project.path))||String(s.name)!==p.sequenceName||
     !/^SK [a-f0-9]{10} qe-(rate|reverse)$/.test(p.sequenceName)||String(app.project.documentID)!==p.target.documentId||
     app.projects.numProjects!==1||this.sharedProject())throw Error('QE_DISPOSABLE_REQUIRED');
  if(!PrBridgeTracks.same(this.state(p),p.expected)||p.expected.items.length!==2)throw Error('QE_FIXTURE_CHANGED');
  var clips=PrBridgeHost.all(s),i;
  if(clips.length!==2)throw Error('QE_FIXTURE_CLIP_COUNT');
  for(i=0;i<clips.length;i++){
   var r=clips[i];
   if(r.track!==0||r.sourcePath!==p.source||r.startTicks!=='0'||r.endTicks!=='1524096000000'||
      r.inPointTicks!=='0'||r.outPointTicks!=='1524096000000'||(r.type==='video'&&r.nodeId!==p.videoId))throw Error('QE_FIXTURE_SOURCE_CHANGED');
  }
  var reversed=p.profile==='qe-reverse';
  if(!reversed&&p.profile!=='qe-rate')throw Error('QE_FIXTURE_MODE');
  return this.linkedSpeed(p,reversed);
 },
 speedItem:function(s,row){
  var track=PrBridgeTracks.track(PrBridgeTracks.qe(s),row.type,row.track),candidate=null,i;
  for(i=0;i<track.numItems;i++){
   var q=track.getItemAt(i);
   if(q&&String(q.type)==='Clip'&&String(q.start.ticks)===row.startTicks&&String(q.end.ticks)===row.endTicks){
    if(candidate)throw Error('QE_SPEED_AMBIGUOUS');
    candidate=q;
   }
  }
  if(!candidate||typeof candidate.setSpeed!=='function')throw Error('QE_SET_SPEED_MISSING');
  var methods=candidate.reflect.methods,signature=[],k;
  for(i=0;i<methods.length;i++)if(String(methods[i].name)==='setSpeed'){
   var args=methods[i].arguments;
   for(k=0;k<args.length;k++)signature.push(String(args[k].dataType).toLowerCase());
  }
  var ready=/^(number|double|float),string,(bool|boolean),(bool|boolean),(bool|boolean)$/.test(signature.join(','));
  return {item:candidate,ready:ready,signature:signature};
 },
 // Separate saved fixtures and rendered picture/audio checks for constant speed and reverse.
 verifiedSpeedRules:[],
 speedBuildQualified:function(build){
  return this.verifiedSpeedRules.length===1 && this.verifiedSpeedRules[0]===build;
 },
 projectSpeed:function(p,s){
  var w=p.work,build=String(app.version)+'.'+String(app.build);
  if(w.useQE!==true)throw Error('QE_OPTIN_REQUIRED');
  if(w.maintainAudioPitch!==false)throw Error('QE_PITCH_MODE');
  if(w.rippleEdit!==false)throw Error('QE_RIPPLE_MODE');
  if(!(typeof w.rate==='number'&&isFinite(w.rate)&&w.rate>=0.1&&w.rate<=10&&typeof w.reversed==='boolean'&&!(w.rate===1&&w.reversed===false)))
   throw Error('QE_RATE_UNSUPPORTED');
  if(!this.speedBuildQualified(build,w.reversed)){
   if(p.write)throw Error('QE_SPEED_BUILD_UNQUALIFIED');
   return {ok:true,ready:false,build:build,reason:'QE_SPEED_BUILD_UNQUALIFIED'};
  }
  if(!p.target.documentId||String(app.project.documentID)!==p.target.documentId||
     app.projects.numProjects!==1||app.production||this.sharedProject())throw Error('QE_SPEED_PROJECT_CHANGED');
  if(!w.source||w.nodeIds.length!==2)throw Error('QE_SPEED_SOURCE_REQUIRED');
  for(var i=0;i<2;i++){
   var found=PrBridgeEditing.find(s,w.nodeIds[i]),clip=found.clip,source=clip.projectItem;
   if(!source||String(source.getMediaPath())!==w.source||source.isSequence()||source.isMergedClip()||source.isMulticamClip()||
      source.isOffline()||source.hasProxy()||found.type==='video'&&String(clip.nodeId)!==w.videoId)
    throw Error('QE_SPEED_SOURCE_CHANGED');
   var components=clip.components;
   for(var j=0;j<components.numItems;j++){
    var c=components[j];
    if(!/Time Remap/i.test(String(c.matchName))&&!/Time Remap/i.test(String(c.displayName)))continue;
    for(var k=0;k<c.properties.numItems;k++)if(c.properties[k].isTimeVarying())throw Error('QE_ANIMATED_REMAP');
   }
  }
  return this.linkedSpeed({target:p.target,expected:p.expected,videoId:w.videoId,rate:w.rate,durationTicks:w.durationTicks,source:w.source,write:p.write===true},w.reversed);
 },
 linkedSpeed:function(p,reversed){
  var s=PrBridgeHost.target(p.target),build=String(app.version)+'.'+String(app.build);
  if(!this.speedBuildQualified(build,reversed))throw Error('QE_SPEED_BUILD_UNQUALIFIED');
  var video=null,audio=null,i,row,items=p.expected.items;
  for(i=0;i<items.length;i++)if(items[i].nodeId===p.videoId)video=items[i];
  if(!video||video.type!=='video'||video.links.length!==1)throw Error('QE_VIDEO_PAIR_REQUIRED');
  for(i=0;i<items.length;i++)if(items[i].nodeId===video.links[0])audio=items[i];
  if(!audio||audio.type!=='audio'||audio.links.length!==1||audio.links[0]!==video.nodeId||
     !video.master||audio.master!==video.master||audio.startTicks!==video.startTicks||
     audio.endTicks!==video.endTicks||audio.outPointTicks!==video.outPointTicks)throw Error('QE_AUDIO_PAIR_REQUIRED');
  var rate=typeof p.rate==='number'?p.rate:(reversed?1:2);
  var rateMicro=Math.round(rate*1000000);
  var duration=p.durationTicks?Number(p.durationTicks):Math.round(Number(video.outPointTicks)*1000000/rateMicro);
  var end=Number(video.startTicks)+duration;
  if(!(rate>=0.1&&rate<=10&&duration>0&&end<=9007199254740991&&duration%Number(p.expected.timebase)===0&&
       Math.abs(duration*rateMicro-Number(video.outPointTicks)*1000000)<1))throw Error('QE_SPEED_DURATION');
  for(i=0;i<2;i++){
   row=i?audio:video;
   if(row.speed!==1||row.reversed!==false||row.inPointTicks!=='0'||row.limit!==row.outPointTicks||
      Number(row.endTicks)-Number(row.startTicks)!==Number(row.outPointTicks)||row.locked||row.disabled||row.transition)
    throw Error('QE_FULL_SOURCE_REQUIRED');
  }
  var a=this.speedItem(s,audio),v=this.speedItem(s,video),ready=a.ready&&v.ready;
  if(!p.write)return {ok:true,ready:ready,signature:v.signature,audioSignature:a.signature,build:build};
  if(!ready)throw Error('QE_SIGNATURE_UNVERIFIED');
  var self=this,result={ok:false,accepted:false,videoAccepted:false,audioAccepted:false,audioAlreadyChanged:false};
  // Only a fully matched linked clip may have its old end extended. A
  // stale handle, source change or unexpected trim must stop the edit.
  // ExtendScript has no Math.fround. The validated rate is in [0.1,10].
  // Round its 24 significant bits to nearest, ties to even.
  var unit=1,scaleIndex;
  for(scaleIndex=0;scaleIndex<4&&rate<unit;scaleIndex++)unit/=2;
  for(scaleIndex=0;scaleIndex<4&&rate>=unit*2;scaleIndex++)unit*=2;
  var quantum=unit/8388608,scaled=rate/quantum,whole=Math.floor(scaled),fraction=scaled-whole;
  var singleRate=(whole+((fraction>0.5||(fraction===0.5&&whole%2===1))?1:0))*quantum;
  function readPair(allowUntouched,allowOldEnd){
   var actual=self.state(p),seenVideo=false,seenAudio=false,untouched=false,speed=null,rawOut=null,stale=[];
   for(var k=0;k<actual.items.length;k++){
    var r=actual.items[k],old=r.nodeId===video.nodeId?video:(r.nodeId===audio.nodeId?audio:null);
    if(!old)continue;
    if(old===audio)seenAudio=true;else seenVideo=true;
    var current=PrBridgeEditing.find(PrBridgeHost.target(p.target),old.nodeId).clip;
    if(!current||!current.projectItem||String(current.projectItem.getMediaPath())!==p.source)throw Error('QE_SPEED_SOURCE_CHANGED');
    if(old===audio&&allowUntouched&&PrBridgeTracks.same(r,old)){untouched=true;continue;}
    var oldEnd=allowOldEnd&&rate<1&&r.endTicks===old.endTicks;
    // At forward 0.1x Premiere may report the full source one tick short
    // with its float32 rate. Never relax timeline ends or source identity.
    var tenth=rate===0.1&&!reversed&&Math.abs(r.speed-0.10000000149012)<1e-12&&
       r.outPointTicks===String(Number(old.limit)-1);
    if(typeof r.speed!=='number'||!isFinite(r.speed)||(Math.abs(r.speed-rate)>1e-12&&Math.abs(r.speed-singleRate)>1e-12)||r.reversed!==reversed||
       (r.endTicks!==String(end)&&!oldEnd)||(r.outPointTicks!==String(duration)&&!tenth&&!(rate<1&&r.outPointTicks===old.limit)))
     throw Error('QE_LINKED_RESULT_UNVERIFIED');
    if(speed!==null&&(r.speed!==speed||r.outPointTicks!==rawOut))throw Error('QE_PAIR_DESYNCHRONIZED');
    speed=r.speed;rawOut=r.outPointTicks;
    if(oldEnd)stale.push(old);
    // Normalize only the fields that this operation may change. The
    // following full comparison includes master, limits, links and starts.
    r.speed=old.speed;r.reversed=old.reversed;r.outPointTicks=old.outPointTicks;r.endTicks=old.endTicks;
   }
   if(!seenVideo||!seenAudio||!PrBridgeTracks.same(actual,p.expected))throw Error('QE_VIDEO_OR_LINK_CHANGED');
   return {untouched:untouched,stale:stale};
  }
  function verifyEnds(allowUntouched){
   var pair=readPair(allowUntouched,true);
   // A DOM end change can itself update both linked clips. Re-read
   // before touching the other clip and never repeat a failed extension.
   for(var j=0;j<2&&pair.stale.length;j++){
    var old=pair.stale[0],clip=PrBridgeEditing.find(PrBridgeHost.target(p.target),old.nodeId).clip;
    if(!clip||!clip.end||String(clip.end.ticks)!==old.endTicks)throw Error('QE_OLD_END_UNVERIFIED');
    clip.end=self.time(String(end));
    var next=readPair(allowUntouched,true);
    if(next.stale.length&&next.stale[0]===old)throw Error('QE_END_EXTENSION_FAILED');
    if(!pair.untouched&&next.untouched)throw Error('QE_AUDIO_LINK_CHANGED');
    pair=next;
   }
   if(pair.stale.length)throw Error('QE_END_EXTENSION_FAILED');
   return pair;
  }
  try{
   result.videoAccepted=v.item.setSpeed(rate,String(duration),reversed,false,false)===true;
   if(!result.videoAccepted)throw Error('QE_VIDEO_SPEED_REJECTED');
   // A video operation can invalidate the QE audio handle. Only change the
   // partner if a fresh sequence read proves everything else is untouched.
   result.audioAlreadyChanged=!verifyEnds(true).untouched;
   if(!result.audioAlreadyChanged){
    var targetSeq=PrBridgeHost.target(p.target);
    var fresh=this.speedItem(targetSeq,audio);
    if(!fresh.ready||!PrBridgeTracks.same(fresh.signature,a.signature))throw Error('QE_AUDIO_SIGNATURE_CHANGED');
    result.audioAccepted=fresh.item.setSpeed(rate,String(duration),reversed,false,false)===true;
    if(!result.audioAccepted)throw Error('QE_AUDIO_SPEED_REJECTED');
    verifyEnds(false);
   }
   readPair(false,false);
   result.ok=true;result.accepted=true;
  }catch(err){result.code=String(err.message||err);result.reconciliationRequired=true;}
  return result;
 },
 multicam:function(p){
  var s=PrBridgeHost.target(p.target),clip=PrBridgeEditing.find(s,p.nodeId).clip,item=clip.projectItem;
  if(!item||typeof item.isMulticamClip!=='function')throw Error('MULTICAM_IDENTITY_UNAVAILABLE');
  return {ok:true,master:String(item.nodeId),name:String(item.name),multicam:!!item.isMulticamClip(),angleSwitchAvailable:false};
 },
 sequence:function(p){
  var s=PrBridgeHost.target(p.target),work=p.work,oldIn=s.getInPointAsTime(),oldOut=s.getOutPointAsTime();
  if(!oldIn||!oldOut||typeof s.createSubsequence!=='function')throw Error('SUBSEQUENCE_MARKS_UNAVAILABLE');
  var priorIn=String(oldIn.ticks),priorOut=String(oldOut.ticks),a=this.time(work.startTicks),b=this.time(work.endTicks),nested=null;
  var unmarked=Number(priorIn)<0||Number(priorOut)<0,known={};
  for(var k=0;k<app.project.sequences.numSequences;k++){
   var seq=app.project.sequences[k];
   if(String(seq.name)===work.name)throw Error('SEQUENCE_NAME_EXISTS');
   known['$'+seq.sequenceID]=true;
  }
  if(unmarked){
   // Never touch marks on an unmarked source. Trim a verified fresh clone.
   var partial=work.startTicks!=='0'||String(s.end)!==work.endTicks;
   if(typeof s.clone!=='function'||partial&&typeof app.project.deleteSequence!=='function')throw Error('SET_SEQUENCE_MARKS_BEFORE_NEST');
   if(!s.clone())throw Error('SEQUENCE_CLONE_REJECTED');
   for(k=0;k<app.project.sequences.numSequences;k++){
    seq=app.project.sequences[k];
    if(!known['$'+seq.sequenceID]){
     if(nested)throw Error('AMBIGUOUS_SEQUENCE_CLONE');
     nested=seq;
    }
   }
   if(partial){
    var temp=nested;
    if(!temp||!temp.projectItem||known['$'+temp.sequenceID]||String(temp.end)!==String(s.end))throw Error('UNVERIFIED_SEQUENCE_CLONE');
    temp.setInPoint(a.seconds);temp.setOutPoint(b.seconds);
    if(String(temp.getInPointAsTime().ticks)!==work.startTicks||String(temp.getOutPointAsTime().ticks)!==work.endTicks)throw Error('SUBSEQUENCE_MARKS_REJECTED');
    nested=temp.createSubsequence(true);
    if(!nested||!nested.projectItem||known['$'+nested.sequenceID]||String(nested.sequenceID)===String(temp.sequenceID)||
       String(nested.projectItem.nodeId)===String(temp.projectItem.nodeId))throw Error('SUBSEQUENCE_IDENTITY_UNVERIFIED');
    if(String(app.project.activeSequence.sequenceID)!==String(s.sequenceID))app.project.openSequence(s.sequenceID);
    PrBridgeHost.target(p.target);
    if(!app.project.deleteSequence(temp))throw Error('TEMPORARY_CLONE_DELETE_REFUSED');
   }
  }else{
   try{
    s.setInPoint(a.seconds);s.setOutPoint(b.seconds);
    if(String(s.getInPointAsTime().ticks)!==work.startTicks||String(s.getOutPointAsTime().ticks)!==work.endTicks)throw Error('SUBSEQUENCE_MARKS_REJECTED');
    nested=s.createSubsequence(true);
   }finally{
    s.setInPoint(this.time(priorIn).seconds);s.setOutPoint(this.time(priorOut).seconds);
    if(String(s.getInPointAsTime().ticks)!==priorIn||String(s.getOutPointAsTime().ticks)!==priorOut)throw Error('SOURCE_MARKS_CHANGED');
   }
  }
  if(String(s.getInPointAsTime().ticks)!==priorIn||String(s.getOutPointAsTime().ticks)!==priorOut)throw Error('SOURCE_MARKS_CHANGED');
  if(!nested||!nested.projectItem||String(nested.end)!==work.durationTicks)throw Error('SUBSEQUENCE_DURATION_UNVERIFIED');
  nested.name=work.name;
  if(String(nested.name)!==work.name)throw Error('SUBSEQUENCE_NAME_UNVERIFIED');
  var created=PrBridgeHost.all(nested),original=PrBridgeHost.all(s),n=0;
  if(created.length!==work.nodeIds.length)throw Error('NEST_CONTENT_COUNT_CHANGED');
  for(var j=0;j<original.length;j++)for(var z=0;z<work.nodeIds.length;z++)if(original[j].nodeId===work.nodeIds[z]){
   var match=0;
   for(k=0;k<created.length;k++){
    var row=created[k],o=original[j];
    if(row.type===o.type&&row.track===o.track&&row.sourcePath===o.sourcePath&&row.inPointTicks===o.inPointTicks&&row.outPointTicks===o.outPointTicks&&
       Math.abs(row.start+a.seconds-o.start)<0.000000001&&Math.abs(row.end+a.seconds-o.end)<0.000000001)match++;
   }
   if(match!==1)throw Error('NEST_CONTENT_UNVERIFIED');
   n++;
  }
  if(n!==created.length)throw Error('NEST_SELECTION_CHANGED');
  if(String(app.project.activeSequence.sequenceID)!==String(s.sequenceID))app.project.openSequence(s.sequenceID);
  PrBridgeHost.target(p.target);
  if(work.mode==='nest'){
   if(!PrBridgeTracks.same(this.state(p),p.expected))throw Error('SOURCE_SEQUENCE_CHANGED');
   if(s.overwriteClip(nested.projectItem,a,work.videoTrack||0,work.audioTrack||0)===false)throw Error('NEST_OVERWRITE_REFUSED');
   if(work.videoTrack!==undefined){
    var after=this.state(p),extras=[],nestedVideo=0,nestedAudio=0,master=String(nested.projectItem.nodeId);
    for(var li=0;li<after.items.length;li++){
     var live=after.items[li];
     if(live.master===master&&live.startTicks===work.startTicks&&live.endTicks===work.endTicks){
      if(live.type==='video'&&live.track===work.videoTrack)nestedVideo++;
      else if(live.type==='audio'&&live.track===work.audioTrack)nestedAudio++;
      else throw Error('NEST_UNEXPECTED_DESTINATION');
     }
     for(var ai=0;ai<work.nodeIds.length;ai++)if(live.nodeId===work.nodeIds[ai]){
      var originalRow=null;
      for(var oi=0;oi<p.expected.items.length;oi++)if(p.expected.items[oi].nodeId===live.nodeId)originalRow=p.expected.items[oi];
      if(!originalRow||!work.foldLayers||live.track===(live.type==='video'?work.videoTrack:work.audioTrack)||
         originalRow.master!==live.master||originalRow.type!==live.type||originalRow.track!==live.track||
         originalRow.startTicks!==live.startTicks||originalRow.endTicks!==live.endTicks||live.locked)throw Error('NEST_LAYER_CHANGED');
      extras.push(live.nodeId);
     }
    }
    if(nestedVideo!==1||nestedAudio>1||work.hasAudio&&!nestedAudio)throw Error('NEST_OVERWRITE_UNVERIFIED');
    // Remove only the selected upper-layer instances now verified in the child.
    for(k=0;k<extras.length;k++){
     var remaining=PrBridgeEditing.find(s,extras[k]).clip;
     if(String(remaining.nodeId)!==extras[k]||remaining.remove(false,false)===false)throw Error('NEST_EXTRA_LAYER_REMOVE_REFUSED');
    }
   }
  }
  return {ok:true,nestedId:String(nested.sequenceID),nestedMaster:String(nested.projectItem.nodeId),name:String(nested.name),
   nativeMulticam:false,audioIncluded:nestedAudio!==0,sourceReplaced:work.mode==='nest',verifiedChildClips:n};
 },
 apply:function(p){
  var s=PrBridgeHost.target(p.target),work=p.work,before=this.state(p);
  if(before.shared)throw Error('SHARED_PROJECT_OWNERSHIP_REQUIRED');
  if(!PrBridgeTracks.same(before,p.expected))throw Error('COMPOUND_TIMELINE_CHANGED');
  if(work.mode==='qe-linked-speed')return this.projectSpeed(p,s);
  var clip,i;
  if(work.mode==='nest'||work.mode==='multicam-angles')return this.sequence(p);
  if(work.mode==='link'||work.mode==='unlink'){
   var selected=PrBridgeAutomation.ids(s);
   try{
    PrBridgeTimelineItems.selectIds(s,work.nodeIds);
    if(work.mode==='link'){
     if(typeof s.linkSelection!=='function'||s.linkSelection()===false)throw Error('LINK_UNAVAILABLE');
    }else if(typeof s.unlinkSelection!=='function'||s.unlinkSelection()===false)throw Error('UNLINK_UNAVAILABLE');
   }finally{PrBridgeTimelineItems.selectIds(s,selected);}
  }else if(work.mode==='switch-angle'){
   for(i=0;i<work.nodeIds.length;i++)PrBridgeEditing.find(s,work.nodeIds[i]).clip.disabled=work.nodeIds[i]!==work.nodeId;
  }else if(work.mode==='clip'){
   clip=PrBridgeEditing.find(s,work.nodeId).clip;
   if(typeof work.name==='string')clip.name=work.name;
   if(typeof work.enabled==='boolean')clip.disabled=!work.enabled;
  }else if(work.changes&&work.changes.length>0){
   for(i=0;i<work.changes.length;i++){
    var to=work.changes[i],a=this.time(to.startTicks),b=this.time(to.endTicks);
    clip=PrBridgeEditing.find(s,to.nodeId).clip;
    if(String(clip.inPoint.ticks)!==to.inPointTicks)clip.inPoint=this.time(to.inPointTicks);
    if(String(clip.outPoint.ticks)!==to.outPointTicks)clip.outPoint=this.time(to.outPointTicks);
    if(String(clip.start.ticks)!==to.startTicks){
      var delta=this.moveDelta(to.startTicks,clip.start.ticks);
     if(typeof clip.move!=='function'||clip.move(delta)===false)throw Error('MOVE_REJECTED');
    }
    if(String(clip.end.ticks)!==to.endTicks)clip.end=b;
   }
  }else throw Error('INVALID_COMPOUND_WORK');
  return {ok:true};
 }
};
