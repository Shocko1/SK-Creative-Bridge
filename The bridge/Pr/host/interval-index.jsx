// ES3. Installed last in the Premiere host file list. No native handles survive a range read.
// Track.clips is temporally ordered. Check that assumption (including disjoint ends) on every
// build. Each index lives for a single synchronous non-append insertion chunk. A user edit,
// ripple, retry or subsequent chunk always starts from the current native inventory.
var PrBridgeIntervals=(function(){
 function bound(rows,t,byEnd){
  var lo=0,hi=rows.length;
  while(lo<hi){
   var mid=Math.floor((lo+hi)/2);
   if(byEnd?rows[mid].b<=t:rows[mid].a<t)lo=mid+1;
   else hi=mid;
  }
  return lo;
 }
 function read(clip){
  var start=clip.start,end=clip.end,a=start.seconds,b=end.seconds,id=String(clip.nodeId);
  if(!id||id==='undefined'||id==='null'||!isFinite(a)||!isFinite(b)||a>=b)throw Error('INVALID_CLIP_BOUNDS');
  return {a:a,b:b,id:id,left:String(start.ticks),right:String(end.ticks)};
 }
 function same(a,b){
  return a&&b&&a.id===b.id&&a.a===b.a&&a.b===b.b&&a.left===b.left&&a.right===b.right;
 }
 function build(track){
  var clips=track.clips,n=clips.numItems,rows=[];
  if(n>200000)throw Error('TRACK_INDEX_TOO_LARGE');
  for(var i=0;i<n;i++){
   var r=read(clips[i]);
   if(i&&rows[i-1].b>r.a)throw Error('OVERLAPPING_TRACK_ITEMS');
   rows.push(r);
  }
  if(n!==clips.numItems)throw Error('TRACK_CHANGED_DURING_INDEX');
  return {id:String(track.id),rows:rows};
 }
 // During insertChunk the only writes are into the interval just queried. Re-resolve its
 // slots and both anchors directly from the host, retaining the original track order.
 function refresh(cache,track){
  var rows=cache.rows,clips=track.clips,n=rows.length,delta=clips.numItems-n;
  var lo=cache.lo,hi=cache.hi,after=hi+delta;
  if(String(track.id)!==cache.id||delta>1||delta<-1||after<lo||after-lo>32)return false;
  if(lo&& !same(read(clips[lo-1]),rows[lo-1]))return false;
  if(hi<n&&!same(read(clips[after]),rows[hi]))return false;
  if(delta===1)rows.splice(hi,0,null);
  if(delta===-1)rows.splice(hi-1,1);
  for(var i=lo;i<after;i++){
   var row=read(clips[i]);
   if(i&&row.a<rows[i-1].b)return false;
   rows[i]=row;
  }
  return !(after&&after<rows.length&&rows[after-1].b>rows[after].a);
 }
 function range(index,s,start,end){
  var out=[],groups=[s.videoTracks,s.audioTracks],building=index.key===undefined;
  var key=[s.sequenceID,s.timebase,groups[0].numTracks,groups[1].numTracks].join('|');
  if(!building&&key!==index.key)return null;
  index.key=key;
  for(var g=0;g<2;g++)for(var t=0;t<groups[g].numTracks;t++){
   var lane=groups[g][t],clips=lane.clips;
   var cache=building?(index[g][t]=build(lane)):index[g][t];
   if(!building&&!refresh(cache,lane))return null;
   var rows=cache.rows,n=rows.length,lo=bound(rows,start,true),hi=bound(rows,end,false);
   // A stale boundary, even if the track count is unchanged, means the shortcut is unsafe.
   for(var i=Math.max(0,lo-1);i<Math.min(n,hi+1);i++){
    var clip=clips[i];
    if(!same(read(clip),rows[i]))return null;
    if(i>=lo&&i<hi)out.push({clip:clip,track:t,type:g?'audio':'video'});
   }
   if(n!==clips.numItems)return null;
   cache.lo=lo;cache.hi=hi;
  }
  return out;
 }
 function install(host){
  if(host.intervalIndexInstalled)return;
  var original=host.range,chunk=host.insertChunk,active=null;
  host.range=function(s,start,end,tailOnly){
   if(active){
    if(!tailOnly&&isFinite(start)&&isFinite(end)&&start<end){
     try{
      var result=range(active,s,start,end);
      if(result!==null)return result;
     }catch(ignore){}
    }
    active=null;
   }
   return original.call(this,s,start,end,tailOnly);
  };
  host.insertChunk=function(p){
   var nested=!!active;
   active=!nested&&p&&p.destination&&(p.destination.kind==='seconds'||p.destination.kind==='marker')?[[],[]]:null;
   try{return chunk.call(this,p);}finally{active=null;}
  };
  host.intervalIndexInstalled=true;
 }
 return {install:install};
}());
if(typeof PrBridgeHost!=='undefined')PrBridgeIntervals.install(PrBridgeHost);
