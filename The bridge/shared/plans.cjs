'use strict';
const {hash}=require('../Pr/src/store.cjs');
const MAX_REQUEST=1048576, MAX_STEPS=2000, MAX_CLIPS=500, MAX_PLAN=16*1024*1024, MAX_LOCAL_STEPS=100000;
const size=value=>Buffer.byteLength(JSON.stringify(value));
const idFor=(op,step)=>op+'-'+hash([op,step]).slice(0,20);
function splitClips(step,target,op){
 const fields=step.input||{};
 if(step.action!=='pr.batch.insert'||!Array.isArray(fields.clips)||!fields.clips.length)return [step];
 const {clips,...rest}=fields;
 const context={projectPath:target.projectPath,sequenceId:target.sequenceId};
 const requestBytes=(items,destination)=>size({...rest,clips:items,destination,target:context,operationId:idFor(op,step.id)});
 if(clips.length<=MAX_CLIPS&&requestBytes(clips,rest.destination)<=MAX_REQUEST)return [step];
 if(!['seconds','append','marker'].includes(rest.destination?.kind))throw Error('INVALID_DESTINATION');
 const parts=[];
 let first=0;
 while(first<clips.length){
  const prev=parts.at(-1)?.id,append=rest.destination.kind==='append';
  const destination=!prev?rest.destination:append?{kind:'append',expectedEnd:{fromStep:prev,field:'appendEnd'}}:
   {kind:'seconds',seconds:{fromStep:prev,field:'lastClipEnd'}};
  const estimate=!prev?destination:append?{kind:'append',expectedEnd:0.00000012345678901234567}:{kind:'seconds',seconds:0.00000012345678901234567};
  let n=Math.min(clips.length-first,MAX_CLIPS);
  if(requestBytes(clips.slice(first,first+n),estimate)>MAX_REQUEST){
   let low=0,high=n;
   while(low+1<high){
    const mid=Math.floor((low+high)/2);
    if(requestBytes(clips.slice(first,first+mid),estimate)<=MAX_REQUEST)low=mid;else high=mid;
   }
   n=low;
  }
  if(!n)throw Error('CLIP_EXCEEDS_REQUEST_LIMIT');
  // Preserve the public step name on the last chunk for subsequent references.
  const id=first+n===clips.length?step.id:'part-'+hash([step.id,first]).slice(0,24);
  parts.push({id,action:step.action,input:{...rest,destination,clips:clips.slice(first,first+n)}});
  first+=n;
 }
 return parts;
}
function expand(plan){
 const input=plan.steps||[{id:'single',action:plan.action,input:plan.input||{}}];
 const steps=input.flatMap(s=>splitClips(s,plan.target||{},plan.operationId||''));
 if(steps.length>MAX_LOCAL_STEPS)throw Error('LOCAL_PLAN_TOO_LARGE');
 return {steps,pages:Math.ceil(steps.length/MAX_STEPS),expanded:input.length!==steps.length};
}
function pages(steps){
 const chunks=[];
 for(let i=0;i<steps.length;i+=MAX_STEPS)chunks.push(steps.slice(i,i+MAX_STEPS));
 return chunks;
}
function validateLocal(payload,schema,check){
 if(!Array.isArray(payload.steps)||payload.steps.length<=MAX_STEPS)return check(schema,payload);
 if(payload.steps.length>MAX_LOCAL_STEPS)throw Error('LOCAL_PLAN_TOO_LARGE');
 for(const group of pages(payload.steps))check(schema,{...payload,steps:group});
}
module.exports={idFor,splitClips,expand,pages,validateLocal,MAX_CLIPS,MAX_STEPS,MAX_REQUEST,MAX_PLAN,MAX_LOCAL_STEPS};
