/* Premiere's CEP Encoder object submits work to the separate AME process. */
var MeBridgePremiereState = typeof MeBridgePremiereState === 'undefined'
 ? {jobs:{},ids:{},bindings:{},submitting:null}
 : MeBridgePremiereState;

if (!MeBridgePremiereState.sessionId) MeBridgePremiereState.sessionId = String(new Date().getTime()) + '-' + String(Math.random()).slice(2);
var MeBridgePremiere = {
 // Only this fixed implementation can run in the installed, already-running AME host.
 // Arguments are independently URI-encoded strings. Neither transport accepts a caller script.
 encoderWorker: function(verb,code,src,dst,preset,expected,guidArg,fmtArg,extArg) {
  try{
   var host=app.getEncoderHost(),root=$.global,api=app.getExporter(),job,key='sk_'+code;
   if(!root.__skMediaV1)root.__skMediaV1={session:String(new Date().getTime())+'-'+String(Math.random()).slice(2),jobs:{}};
   var state=root.__skMediaV1,table=state.jobs;
   if(verb==='inspect'){
    var activeCount=0, running='unknown', handle;
    for(handle in table)if(table.hasOwnProperty(handle)){
     var item=table[handle];
     if(!item||(item.phase!=='completed'&&item.phase!=='failed'&&item.phase!=='canceled'))activeCount++;
    }
    try{if(typeof host.isBatchRunning==='function')running=String(host.isBatchRunning());}catch(ignoreRunning){}
    return ['SK',state.session,String(host.getBatchEncoderStatus()),String(app.version||(typeof BridgeTalk!=='undefined'&&BridgeTalk.appVersion)||''),
     typeof api.exportItem==='function'?1:0,typeof app.getFrontend().addDLToBatch==='function'?1:0,running,activeCount].join('|');
   }
   var exclusive=verb==='isolated-composition',direct=exclusive||verb==='composition',sending=direct||verb==='submit';
   if(sending&&decodeURIComponent(expected||'')!==state.session)return 'CHANGED';
   job=table[key];
   if(verb==='forget'){
    if(job&&(job.phase==='completed'||job.phase==='failed'||job.phase==='canceled'))delete table[key];
    return 'CLEARED';
   }
   if(sending&&!job){
    if(String(host.getBatchEncoderStatus())!=='stopped')return 'BUSY';
    var input=decodeURIComponent(src),output=decodeURIComponent(dst),profile=decodeURIComponent(preset);
    if(!(new File(input)).exists||!(new File(profile)).exists||!(new Folder(output)).exists)return 'MISSING';
    job=table[key]={id:code,phase:'submitted',progress:0,output:output,events:[]};
    try{
     var wrapper;
     if(direct){
      if(exclusive&&typeof host.runBatch!=='function')return 'MISSING';
      var front=app.getFrontend(),guid=decodeURIComponent(guidArg),format=decodeURIComponent(fmtArg),ext=decodeURIComponent(extArg||''),defExt='';
      if(format==='H.264'){defExt='.mp4';}
      else if(format==='HEVC (H.265)'){defExt='.mp4';}
      else if(format==='QuickTime'){defExt='.mov';}
      else if(format==='MXF OP1a'){defExt='.mxf';}
      else if(format==='AVI'){defExt='.avi';}
      else if(format==='Animated GIF'){defExt='.gif';}
      else if(format==='Waveform Audio'){defExt='.wav';}
      else if(format==='MP3'){defExt='.mp3';}
      else if(format==='AIFF'){defExt='.aif';}
      if(!/^[0-9a-f-]{32,36}$/i.test(guid)||!defExt)return 'MISSING';
      if(!ext){ext=defExt;}
      if(ext.charAt(0)!=='.'||!/^[a-z0-9]{2,5}$/i.test(ext.slice(1)))return 'MISSING';
      job.direct={guid:guid,created:0,errors:0,missing:-1,range:0};
      var added=function(event){job.direct.created++;};
      var rejected=function(event){job.direct.errors++;};
      front.addEventListener('onItemAddedToBatch',added,false);
      front.addEventListener('onBatchItemCreationFailed',rejected,false);
      try{
       // AME 27 treats the last path component as a filename. A directory
       // named ".sk-ame-xxx" alone would produce ".mp4" in its parent.
       // Use a private, non-dot filename and never accept a parent-directory result.
       var destination=output+'\\SK-DL-'+code+ext;
       // AME can reject the preset browser's display label as an API
       // format. Use the host's short name or let the pinned HEVC preset
       // select the exporter. Submit only once, never retry a null wrapper.
       var nativeFormat=format;
       if(format==='HEVC (H.265)'){
        nativeFormat='';
        job.direct.hevcListed='unknown';
        try{
         var names=host.getFormatList(),fi;
         if(names&&names.length){
          job.direct.hevcListed='none';
          for(fi=0;fi<names.length;fi++){
           var name=String(names[fi]);
           if(name==='HEVC'||name==='H.265'){
            nativeFormat=name;
            job.direct.hevcListed=name;
            break;
           }
           if(name===format)job.direct.hevcListed='display';
          }
         }
        }catch(noFormatList){}
        job.direct.formatMode=nativeFormat||'preset';
       }
       wrapper=front.addDLToBatch(input,nativeFormat,profile,guid,destination);
      }finally{
       try{front.removeEventListener('onItemAddedToBatch',added,false);}catch(noRemove1){}
       try{front.removeEventListener('onBatchItemCreationFailed',rejected,false);}catch(noRemove2){}
      }
      if(wrapper){
       var missing=wrapper.getMissingAssets(true,false);
       if(missing&&typeof missing.length==='number')job.direct.missing=missing.length;
       try{if(wrapper.setWorkArea(0,0,0))job.direct.range=1;}catch(noRange){}
       if(job.direct.range===0){
        try{if(wrapper.setWorkAreaInTicks(0,'0','0'))job.direct.range=2;}catch(noTickRange){}
       }
       job.phase='queued';
       if(job.direct.errors||job.direct.missing!==0||!job.direct.range){
        job.phase='uncertain';job.reason='DIRECT_ITEM_NEEDS_REVIEW';
       }
      }
     }else{wrapper=api.exportItem(input,output,profile,false,false);}
     if(!wrapper){job.phase='failed';job.reason='NO_WRAPPER';}
     else{
      job.wrapper=wrapper;
      wrapper.addEventListener('onEncodeFinished',function(event){
       var status=String(event.result);
       if(job.events.length<8)job.events.push(status.slice(0,40));
       // Some AME versions signal an item result and then stop the queue.
       // Keep the item result. A late queue notification cannot reverse it.
       if(job.phase==='completed'||job.phase==='failed'||job.phase==='canceled')return;
       // This function is serialized by ExtendScript. Keep conditionals explicit in its source.
       if(status==='Done!'){job.phase='completed';}
       else if(status==='Stopped!'){job.phase='canceled';}
       else{job.phase='failed';}
       job.reason=status;
       if(job.phase==='completed')job.progress=100;
      },false);
      wrapper.addEventListener('onEncodeProgress',function(event){
       if(job.phase==='submitted'||job.phase==='queued'||job.phase==='rendering'){
        job.phase='rendering';var v=Number(event.result);
        if(isFinite(v))job.progress=v;
       }
      },false);
      if(exclusive&&job.phase==='queued'){
       if(job.direct.created>1||String(host.getBatchEncoderStatus())!=='stopped'||job.direct.errors||!job.direct.range||job.direct.missing!==0){
        job.phase='uncertain';job.reason='ISOLATED_QUEUE_CHANGED';
       }else{host.runBatch();}
      }
     }
    }catch(submission){job.phase='uncertain';job.reason=String(submission.number);}
   }
   if(!job)return 'LOST';
   var files=null,count=0,first='',second='';
   try{
    if(job.wrapper){files=job.wrapper.outputFiles;count=files&&files.length?Number(files.length):0;if(count>0)first=String(files[0]);if(count===2)second=String(files[1]);}
   }catch(ignored){}
   var response=['JOB',state.session,job.id,job.phase,job.progress,count,encodeURIComponent(first),encodeURIComponent(job.reason||''),String(host.getBatchEncoderStatus()),encodeURIComponent((job.events||[]).join(','))];
   if(job.direct)response.push(job.direct.guid,job.direct.created,job.direct.errors,job.direct.missing,job.direct.range);
   if(job.direct)response.push(encodeURIComponent(second),encodeURIComponent(job.direct.formatMode||''),encodeURIComponent(job.direct.hevcListed||''));
   return response.join('|');
  }catch(problem){return 'ERROR|'+String(problem.number);}
 },
 // A bare getSpecifier('ame') can denote a closed, newer installation.
 // Prefer a single already running, versioned encoder. Never launch to discover it.
 runningEncoder: function() {
  if(typeof BridgeTalk==='undefined')return {ok:false,code:'AME_BRIDGETALK_UNAVAILABLE'};
  var candidates=[],target=null,version=null,major=0,item,match,i;
  try{
   if(typeof BridgeTalk.getTargets==='function')candidates=BridgeTalk.getTargets(-99)||[];
   candidates.push(BridgeTalk.getSpecifier('ame'));
   for(i=0;i<candidates.length;i++){
    item=String(candidates[i]||'');
    match=/^ame-(\d+(?:\.\d+)*)(?:-[a-z]{2}_[a-z]{2})?$/i.exec(item);
    if(!match||!BridgeTalk.isRunning(item))continue;
    major=parseInt(match[1],10);
    if(major<26)return {ok:false,code:'AME_VERSION_UNVERIFIED'};
    if(version&&version!==match[1])return {ok:false,code:'AME_MULTIPLE_SESSIONS'};
    version=match[1];target=item;
   }
   if(!target||!BridgeTalk.isRunning(target))return {ok:false,code:'AME_NOT_RUNNING'};
   return {ok:true,target:target};
  }catch(err){return {ok:false,code:'AME_DISCOVERY_UNVERIFIED'};}
 },
 encoderCall: function(verb,p) {
  var live=this.runningEncoder();
  if(!live.ok)return live;
  var target=live.target;
  if(verb!=='inspect'&&!/^[a-f0-9]{40}$/.test(p.monitorId))return {ok:false,code:'INVALID_AME_MONITOR'};
  var msg=new BridgeTalk(),answer=null,values=[verb,p.monitorId||'',p.sourcePath||'',p.directory||'',p.presetPath||'',p.encoderSession||'',p.guid||'',p.format||'',p.extension||''],args=[];
  for(var k=0;k<values.length;k++)args.push('"'+encodeURIComponent(values[k])+'"');
  msg.target=target;
  msg.body='('+this.encoderWorker.toString()+')('+args.join(',')+');';
  msg.onResult=function(reply){answer=String(reply.body);};
  msg.onError=function(){answer='ERROR';};
  if(!BridgeTalk.isRunning(target))return {ok:false,code:'AME_NOT_RUNNING'};
  msg.send((verb==='composition'||verb==='isolated-composition')?65:(verb==='submit'?30:4));
  if(!answer||answer.indexOf('ERROR')===0)return {ok:false,code:'AME_STATUS_UNAVAILABLE'};
  if(answer==='CHANGED')return {ok:false,code:'AME_SESSION_CHANGED'};
  if(answer==='BUSY')return {ok:false,code:'AME_QUEUE_BUSY'};
  if(answer==='MISSING')return {ok:false,code:'AME_INPUT_MISSING'};
  if(answer==='LOST')return {ok:false,code:'AME_JOB_RECEIPT_LOST'};
  if(answer==='CLEARED')return {ok:true};
  var fields=answer.split('|');
  if(fields[0]==='SK'&&(fields.length===6||fields.length===8))return {ok:true,encoderTarget:String(target),sessionId:fields[1],batchStatus:fields[2],appVersion:fields[3]||(String(target).match(/^ame-(\d+(?:\.\d+)*)/)||[])[1]||null,mediaExport:fields[4]==='1',directLink:fields[5]==='1',batchRunning:fields[6]==='true'?true:fields[6]==='false'?false:null,activeSkJobs:fields.length===8?Number(fields[7]):null};
  if(fields[0]!=='JOB'||(fields.length!==10&&fields.length!==15&&fields.length!==18))return {ok:false,code:'AME_STATUS_UNAVAILABLE'};
  var proof=fields.length>=15?{guid:fields[10],created:Number(fields[11]),errors:Number(fields[12]),missing:Number(fields[13]),range:Number(fields[14])}:undefined;
  if(fields.length===18&&fields[16]){proof.formatMode=decodeURIComponent(fields[16]);proof.hevcListed=decodeURIComponent(fields[17]);}
  var paths;
  if(fields.length===18&&fields[5]==='2'&&fields[15])paths=[decodeURIComponent(fields[6]),decodeURIComponent(fields[15])];
  return {ok:true,direct:proof,outputPaths:paths,sessionId:fields[1],monitorId:fields[2],jobId:fields[2],phase:fields[3],progress:Number(fields[4]),
          outputCount:Number(fields[5]),resultPath:decodeURIComponent(fields[6]),message:decodeURIComponent(fields[7]),batchStatus:fields[8],eventResults:decodeURIComponent(fields[9])};
 },
 terminal: function(phase) {
  return phase==='completed'||phase==='failed'||phase==='canceled';
 },
 event: function(name,id,value) {
  var state=MeBridgePremiereState,key='$'+String(id),job=state.ids[key];
  if (!job) {
   if (state.submitting && state.submitting.length<32) state.submitting.push([name,id,value]);
   return;
  }
  if (this.terminal(job.phase)) return;
  if (name==='queued') {
   if (job.phase==='submitted') job.phase='queued';
  } else if (name==='progress') {
   job.phase='rendering';
   if (value!==undefined&&value!==null&&isFinite(Number(value))) job.progress=Number(value);
  } else if (name==='completed') {
   job.phase='completed';
   job.resultPath=value ? String(value) : '';
  } else if (name==='error') {
   job.phase='failed';
   job.message=value ? String(value).slice(0,1500) : '';
  } else if (name==='canceled') {
   job.phase='canceled';
  }
 },
 bind: function() {
  var events={
   onEncoderJobQueued:'queued',onEncoderJobProgress:'progress',
   onEncoderJobComplete:'completed',onEncoderJobError:'error',onEncoderJobCanceled:'canceled'
  };
  var state=MeBridgePremiereState;
  function handler(name) {
   return function(id,value) { MeBridgePremiere.event(name,id,value); };
  }
  for (var eventName in events) {
   if (!state.bindings[eventName]) {
    app.encoder.bind(eventName,handler(events[eventName]));
    state.bindings[eventName]=true;
   }
  }
 },
 supported: function() {
  return !!app.encoder&&typeof app.encoder.bind==='function'
   &&typeof app.encoder.encodeSequence==='function';
 },
 execute: function(p) {
  if (p.action==='target') {
   PrBridgeHost.target(p.target);
   var dirty=null,documentId=null;
   try {
    var value=typeof app.project.isDirty==='function'?app.project.isDirty():app.project.isDirty;
    if (typeof value!=='boolean') value=app.project.dirty;
    if (typeof value==='boolean') dirty=value;
   } catch(ignore) {}
   try {if (app.project.documentID) documentId=String(app.project.documentID);} catch(ignoreId) {}
   return {ok:true,version:String(app.version),sessionId:MeBridgePremiereState.sessionId,documentId:documentId,dirty:dirty};
  }
  if (p.action==='encoder-status'){
   var inspection=this.encoderCall('inspect',{}),local=MeBridgePremiereState,jobKey;
   if(inspection.ok){
    for(jobKey in local.jobs)if(local.jobs.hasOwnProperty(jobKey)&&!this.terminal(local.jobs[jobKey].phase))inspection.activeSkJobs++;
    if(local.submitting)inspection.activeSkJobs++;
    inspection.fullQueueObserved=false;
   }
   return inspection;
  }
  if (p.action==='composition-submit')return this.encoderCall(p.exclusive===true?'isolated-composition':'composition',p);
  if (p.action==='media-submit')return this.encoderCall('submit',p);
  if (p.action==='media-status')return this.encoderCall('status',p);
  if (p.action==='media-forget')return this.encoderCall('forget',p);
  if (p.sessionId && p.sessionId!==MeBridgePremiereState.sessionId) return {ok:false,code:'AME_SESSION_CHANGED'};
  if (!this.supported()) return {ok:false,code:'AME_PREMIERE_API_UNAVAILABLE'};
  if (p.action==='capabilities') {
   var talk=false,encoderTarget=null;
   try {talk=typeof BridgeTalk!=='undefined';if(talk)encoderTarget=this.runningEncoder().target||null;}catch(ignore){}
   return {ok:true,version:String(app.version),queueStart:false,bridgeTalk:talk,encoderTarget:encoderTarget,sessionId:MeBridgePremiereState.sessionId};
  }
  var state=MeBridgePremiereState;
  if (p.action==='submit') return this.submit(p);
  var job=state.jobs[p.monitorId];
  if (!job||(p.jobId && job.jobId!==p.jobId)) return {ok:false,code:'AME_JOB_RECEIPT_LOST'};
  if (p.action==='start-queue') return {ok:false,code:'AME_SHARED_QUEUE_UNSAFE'};
  if (p.action==='forget') {
   if (this.terminal(job.phase)) {
    if (state.ids['$'+job.jobId]===job) delete state.ids['$'+job.jobId];
    delete state.jobs[p.monitorId];
   }
  } else if (p.action!=='status') {
   return {ok:false,code:'INVALID_AME_HOST_ACTION'};
  }
  return job;
 },
 submit: function(p) {
  var state=MeBridgePremiereState,job=state.jobs[p.monitorId];
  if (job) return job;
  var sequence=PrBridgeHost.target(p.target);
  if(p.documentId && String(app.project.documentID)!==p.documentId)throw Error('PROJECT_INSTANCE_CHANGED');
  if(p.requireSaved && this.execute({action:'target',target:p.target}).dirty!==false)throw Error('SAVED_REVISION_UNCONFIRMED');
  var fps=254016000000/Number(sequence.timebase);
  var sequenceEnd=(Number(sequence.end)-Number(sequence.zeroPoint||0))/254016000000;
  if (!isFinite(fps)||fps<=0||!isFinite(sequenceEnd)||sequenceEnd<=0) throw Error('EXPORT_SEQUENCE_DURATION_UNREADABLE');
  var output=new File(p.outputPath),preset=new File(p.presetPath);
  if (output.exists) throw Error('EXPORT_OUTPUT_EXISTS');
  if (!preset.exists) throw Error('EXPORT_PRESET_NOT_FOUND');
  var extension=String(sequence.getExportFileExtension(preset.fsName)||'').replace(/^\./,'').toLowerCase();
  if (!extension||String(output.name).split('.').pop().toLowerCase()!==extension) throw Error('EXPORT_PRESET_EXTENSION_MISMATCH');
  var useInOut=p.range.kind==='in-out',start=0,end=sequenceEnd,oldIn,oldOut,result,rangeRestored=true;
  if (useInOut) {
   start=Math.round(p.range.start*fps)/fps;
   end=Math.round(p.range.end*fps)/fps;
   if (start<0||end>sequenceEnd+0.000001||end<=start) throw Error('INVALID_EXPORT_RANGE');
   oldIn=sequence.getInPointAsTime().seconds;
   oldOut=sequence.getOutPointAsTime().seconds;
  }
  this.bind();
  if(!p.encoderRunning||!p.encoderSession)return {ok:false,code:'AME_LAUNCH_REQUIRED'};
  var check=this.encoderCall('inspect',{});
  if(!check.ok)return check;
  if(check.sessionId!==p.encoderSession||check.batchStatus!=='stopped')return {ok:false,code:'AME_QUEUE_CHANGED'};
  var earlyEvents=[];
  state.submitting=earlyEvents;
  try {
   if (useInOut) {
    sequence.setInPoint(start);
    sequence.setOutPoint(end);
    if (Math.abs(sequence.getInPointAsTime().seconds-start)>.000001
        ||Math.abs(sequence.getOutPointAsTime().seconds-end)>.000001) throw Error('EXPORT_RANGE_NOT_SET');
   }
   PrBridgeHost.target(p.target);
   result=app.encoder.encodeSequence(sequence,output.fsName,preset.fsName,useInOut?1:0,1,false);
  } finally {
   state.submitting=null;
   if (useInOut) {
    try {
     sequence.setInPoint(oldIn);
     sequence.setOutPoint(oldOut);
     rangeRestored=Math.abs(sequence.getInPointAsTime().seconds-oldIn)<=.000001
       &&Math.abs(sequence.getOutPointAsTime().seconds-oldOut)<=.000001;
    } catch (ignore) { rangeRestored=false; }
   }
  }
  if (!result||String(result)==='0') throw Error(rangeRestored?'AME_SUBMISSION_FAILED':'EXPORT_RANGE_RESTORE_FAILED');
  if (state.ids['$'+String(result)]) throw Error('AME_DUPLICATE_JOB_ID');
  job={ok:true,monitorId:p.monitorId,sessionId:state.sessionId,outputPath:output.fsName,jobId:String(result),phase:'submitted',progress:null,duration:end-start,fps:fps,rangeRestored:rangeRestored};
  state.jobs[p.monitorId]=job;
  state.ids['$'+job.jobId]=job;
  for (var i=0;i<earlyEvents.length;i++) {
   var received=earlyEvents[i];
   if (String(received[1])===job.jobId) this.event(received[0],received[1],received[2]);
  }
  return job;
 }
};
