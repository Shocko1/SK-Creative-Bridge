'use strict';
const {context}=require('./operations.js');
const {sequenceInfo}=require('./library.js');

// One bounded test in a newly generated fixture. Events without a stable identifier
// are observations only. Nothing here starts or stops a batch.
async function measureQueue(api,p){
 const {project,sequence}=await context(api,p);
 const live=await project.getActiveSequence();
 if(!live||String(await live.guid)!==String(await sequence.guid))throw Error('EXPORT_TARGET_NOT_ACTIVE');
 const enc=await api.EncoderManager?.getManager(),type=api.Constants?.ExportType?.QUEUE_TO_AME;
 const events=api.Constants?.EncoderEvent,em=api.EventManager;
 if(!enc||type===undefined||typeof enc.exportSequence!=='function')throw Error('UXP_AME_QUEUE_NOT_AVAILABLE');
 if(!events||!em?.addEventListener||!em?.removeEventListener)throw Error('UXP_EVENT_MANAGER_UNAVAILABLE');
 const listeners=[],observations=[],started=Date.now();let error,accepted=false,sent=false,removed=0,ended=0;
 try{
  for(const tag of ['RENDER_PROGRESS','RENDER_COMPLETE','RENDER_ERROR','RENDER_CANCEL','RENDER_QUEUE']){
   const name=events[tag];
   if(name===undefined)throw Error('MISSING_EVENT_'+tag);
   const callback=(event)=>{
    const observation={tag,elapsed:Date.now()-started};
    for(const key of ['jobID','jobId','requestId','progress','percent','sequenceId','outputPath','status','type']){
     try{
      const value=event?.[key];
      if(key==='outputPath'&&typeof value==='string')observation.matches=value.toLowerCase()===p.outputPath.toLowerCase();
      else if(['number','boolean'].includes(typeof value)||typeof value==='string'&&value.length<90)observation[key]=value;
     }catch{}
    }
    if(observations.length<80)observations.push(observation);
    if(['RENDER_ERROR','RENDER_CANCEL','RENDER_COMPLETE'].includes(tag))ended=Date.now();
   };
   const active=await em.addEventListener(enc,name,callback,false);
   if(active===false)throw Error('CANNOT_LISTEN_'+tag);
   listeners.push([name,callback]);
  }
  sent=true;
  accepted=await enc.exportSequence(sequence,type,p.outputPath,p.presetPath,true);
  if(accepted)while(Date.now()-started<23000&&(!ended||Date.now()-ended<1200))await new Promise(r=>setTimeout(r,400));
 }catch(e){error=String(e.message||e).slice(0,155)}
 finally{for(const [name,fn] of listeners)try{if((await em.removeEventListener(enc,name,fn,false))!==false)removed++}catch{}}
 return {ok:true,sent,accepted:!!accepted,observations,registered:listeners.length,removed,error};
}
async function immediate(api,p){
 if(p.measureQueue===true)return measureQueue(api,p);
 const {project,sequence}=await context(api,p);
 const live=await project.getActiveSequence();
 if(!live||String(await live.guid)!==String(await sequence.guid))throw Error('EXPORT_TARGET_NOT_ACTIVE');
 const info=await sequenceInfo(sequence),duration=Number(info.endTicks)/254016000000,fps=254016000000/Number(info.ticksPerFrame);
 if(!Number.isFinite(fps)||fps<=0||!Number.isFinite(duration)||duration<=0)throw Error('EXPORT_TIMING_UNAVAILABLE');
 const enc=await api.EncoderManager?.getManager(),kind=api.Constants?.ExportType?.IMMEDIATELY;
 if(!enc||kind===undefined||typeof enc.exportSequence!=='function')throw Error('UXP_ENCODER_NOT_AVAILABLE');
 if(!await enc.exportSequence(sequence,kind,p.outputPath,p.presetPath,true))throw Error('UXP_EXPORT_DECLINED');
 return {ok:true,duration,fps,rangeRestored:true,engine:'EncoderManager'};
}
module.exports={immediate};
