'use strict';
const path=require('path');
const same=(a,b)=>typeof a==='string'&&typeof b==='string'&&path.resolve(a).toLowerCase()===path.resolve(b).toLowerCase();
// Closing the last document can cause CEP to drop an evalScript callback while Home loads.
// Recheck the observable result through a fresh read. Never send the mutation again.
function dispatcher(send,{probeAfter=7000,readTimeout=4500,hostTimeout=285000}={}){
 let fault=null,busy=null;
 async function bounded(operation,ms,code){
  let timer;
  try{return await Promise.race([operation,new Promise((_,fail)=>{timer=setTimeout(()=>fail(Error(code)),ms)})]);}
  finally{clearTimeout(timer)}
 }
 async function confirm(action,p){
  const state=await bounded(send('projectStatus',{}),readTimeout,'EDITOR_STATE_TIMEOUT');
  if(!state?.ok)throw Error('HOST_REPLY_UNCERTAIN');
  if(action==='projectStatus')return state;
  if(action==='projectCloseSaved'&&!state.projectPath&&state.unsavedDocument===false)
    return {ok:true,closed:true,projectPath:p.projectPath,documentId:p.documentId,confirmedByReadback:true};
  if(action==='projectLifecycle'&&p.action==='open'&&same(state.projectPath,p.projectPath))
    return {...state,confirmedByReadback:true};
  throw Error('HOST_REPLY_UNCERTAIN');
 }
 async function run(action,p){
  const read=['state','projectStatus','timeline'].includes(action);
  const lifecycle=action==='projectCloseSaved'||(action==='projectLifecycle'&&p.action==='open');
  if(!read&&fault)throw Object.assign(Error('HOST_REPLY_REQUIRES_REVIEW'),{code:'HOST_REPLY_REQUIRES_REVIEW'});
  busy={action,startedAt:Date.now()};
  let timer;
  try{
   const first=send(action,p);
   if(!lifecycle&&!read)return await bounded(first,hostTimeout,'HOST_REPLY_UNCERTAIN');
   if(action==='timeline'){
    try{return await bounded(first,hostTimeout,'TIMELINE_READ_TIMEOUT');}
    catch(e){if(e.message==='TIMELINE_READ_TIMEOUT')e.code=e.message;throw e;}
   }
   if(action==='state')return await bounded(first,readTimeout,'EDITOR_STATE_TIMEOUT');
   const after=new Promise((resolve,reject)=>{
    timer=setTimeout(()=>confirm(action,p).then(resolve,reject),probeAfter);
   });
   // A slow open may be in progress at probe time. A negative observation cannot confirm failure.
   const observed=after.catch(()=>bounded(first,read?readTimeout:Math.max(readTimeout,45000-probeAfter),'HOST_REPLY_UNCERTAIN'));
   return await Promise.race([first,observed]);
  }catch(error){
   if(['HOST_REPLY_UNCERTAIN','EDITOR_STATE_TIMEOUT','HOST_REPLY_REQUIRES_REVIEW'].includes(error.message)){
    error.code=error.message;
    if(!read&&error.message!=='HOST_REPLY_REQUIRES_REVIEW')fault={action,code:error.message};
   }
   throw error;
  }finally{clearTimeout(timer);busy=null}
 }
 return {run,health:()=>({busy,fault})};
}
module.exports={dispatcher};
