'use strict';
// Legacy, explicitly requested enqueue only. A version alone cannot identify
// a compatible and idle encoder. Read trusted process and queue evidence locally.
const fs=require('fs'),path=require('path');
const full=v=>typeof v==='string'&&/^\d+\.\d+\.\d+\.\d+$/.test(v);
function readPairs(){
 try{
  const m=JSON.parse(fs.readFileSync(path.resolve(__dirname,'../../shared/compatibility-matrix.json'),'utf8'));
  const gate=m.afterEffects?.queueInAME;
  if(gate?.mode==='enqueue-only'&&Array.isArray(gate.verifiedPairs))return gate.verifiedPairs;
 }catch{}
 return [];
}
function encoder(){
 const d=require('../../shared/adobe-discovery.cjs');
 return d.select(d.discover(),'me');
}
async function observe(build){
 const {request}=require('../../Pr/client.cjs');
 return require('../../Me/queue-proof.cjs').observe((_host,payload)=>request('/media-encoder',payload),build);
}
async function prove(state,owner,input,{pairs=readPairs(),getEncoder=encoder,readQueue=observe}={}){
 if(input.startQueue===true)throw Error('AME_SHARED_QUEUE_UNSAFE');
 const eligible=pairs.filter(p=>p&&p.hostVersion===state.appVersion&&p.ae===owner?.build&&full(p.ae)&&
   full(p.me)&&p.enqueueOnly===true&&p.cleanExit===true&&/^[a-f0-9]{64}$/.test(p.evidence||''));
 if(!eligible.length)throw Error('AE_TO_AME_REQUIRES_VERIFIED_BUILD');
 if(!state.documentInstance||!Number.isSafeInteger(state.revision)||state.dirty!==false)
  throw Error('SAVED_PROJECT_REQUIRED_FOR_RENDER');
 const me=await getEncoder();
 if(!me?.pid||!me.processCheck||!me.eligible||me.app!=='me'||!eligible.some(p=>p.me===me.version))
  throw Error('AE_TO_AME_REQUIRES_VERIFIED_PAIR');
 const proof=await readQueue(me.version);
 if(!proof?.sessionId||proof?.version!==me.version||!/^[a-f0-9]{64}$/.test(proof?.hash||''))throw Error('AME_QUEUE_STATE_UNAVAILABLE');
 return {hostVersion:state.appVersion,ae:owner.build,me:me.version,encoderPid:me.pid,sessionId:proof.sessionId,
  revision:state.revision,document:state.documentInstance,compId:input.compId,mode:'enqueue-only'};
}
function recheck(before,after){
 if(!before||JSON.stringify(before)!==JSON.stringify(after))throw Error('AE_TO_AME_CONTEXT_CHANGED');
 return after;
}
module.exports={prove,recheck,readPairs};
