'use strict';
const fs=require('fs'),path=require('path'),crypto=require('crypto');
const {atomic,read}=require('./store.cjs');
const {id:pluginId}=require('../uxp/manifest.json');
const protocol=2;

function majorVersion(value){return typeof value==='string'?(value.match(/^(\d+)\.(?=\d)/)?.[1]??null):null;}

function readHeartbeat(dir,expectedProtocol,major){
 if(!dir)return null;
 try{
  const heartbeat=read(path.join(dir,'heartbeat.json'));
  if(!heartbeat||heartbeat.protocol!==expectedProtocol||
   !Number.isFinite(heartbeat.time)||Math.abs(Date.now()-heartbeat.time)>=10000||
   !Number.isFinite(heartbeat.startedAt)||heartbeat.startedAt<=0)return null;
  if(expectedProtocol===protocol&&majorVersion(heartbeat.hostVersion)!==major)return null;
  return heartbeat;
 }catch(ignore){return null;}
}

class UXPTransport{
 constructor(root,{appVersion,appData=process.env.APPDATA,allowLegacy=false}={}){
  this.major=majorVersion(appVersion);
  this.privateDir=this.major&&appData&&path.isAbsolute(appData)?
   path.join(appData,'Adobe','UXP','PluginsStorage','PPRO',this.major,'External',pluginId,'PluginData','bridge-v2'):null;
  // The v1 shared workspace queue has no app identity. It is only suitable for an explicitly selected single Premiere 26 host.
  this.legacyDir=allowLegacy&&this.major==='26'?path.join(root,'The bridge','Pr','runtime','uxp'):null;
 }
 session(){
  const heartbeat=readHeartbeat(this.privateDir,protocol,this.major);
  if(heartbeat)return {dir:this.privateDir,heartbeat};
  const legacy=readHeartbeat(this.legacyDir,1,this.major);
  return legacy?{dir:this.legacyDir,heartbeat:legacy}:null;
 }
 heartbeat(){return this.session()?.heartbeat??null;}
 ready(){return this.heartbeat()!==null;}
 async call(action,payload){
  const session=this.session();
  if(!session)throw Error('UXP_PANEL_NOT_CONNECTED');
  const {dir,heartbeat}=session,modern=heartbeat.protocol===protocol;
  const request=path.join(dir,'request.json'),response=path.join(dir,'response.json');
  if(fs.existsSync(request))throw Error('UXP_PENDING_OPERATION_REQUIRES_REVIEW');
  const id=crypto.randomBytes(16).toString('hex'),job={id,action,payload};
  if(modern){
   job.protocol=protocol;
   job.hostVersion=heartbeat.hostVersion;
   job.workerStartedAt=heartbeat.startedAt;
   if(action==='frames'){
    const {outputRoot,frames,...settings}=payload;
    job.payload={...settings,frames:frames.map(({seconds})=>({seconds}))};
   }
  }
  atomic(request,job);
  const until=Date.now()+60000;
  while(Date.now()<until){
   let r;
   try{r=read(response);}catch(ignore){}
   if(r&&r.id===id){
    fs.unlinkSync(request);
    fs.unlinkSync(response);
    if(!r.ok)throw Error(r.code||'UXP_OPERATION_FAILED');
    if(modern&&action==='frames'){
     if(!Array.isArray(r.result?.frames)||r.result.frames.length!==payload.frames.length||
      r.result.frames.some((f,index)=>f.seconds!==payload.frames[index].seconds))throw Error('UXP_FRAME_RECEIPT_MISMATCH');
     return {...r.result,frames:payload.frames,privateFrames:payload.frames.map((_,index)=>path.join(dir,id+'-'+index+'.png'))};
    }
    return r.result;
   }
   await new Promise(ok=>setTimeout(ok,200));
  }
  throw Error('UXP_RESULT_UNCERTAIN');
 }
}
module.exports={UXPTransport};
