'use strict';
const fs=require('node:fs'),path=require('node:path'),http=require('node:http');
const {hash,clean}=require('../Pr/src/store.cjs');
const user=path.join(process.env.LOCALAPPDATA||require('os').homedir(),'EditWithAI');
const agents=new Map();
function pool(key,app){
 const host=app==='ae'?'ae':'pr';
 if(!agents.has(key)){
  for(const [token,agent] of agents)if(agent.hostGroup===host){agent.destroy();agents.delete(token);}
  agents.set(key,new http.Agent({keepAlive:true,maxSockets:4,maxFreeSockets:2,keepAliveMsecs:1000,scheduling:'lifo'}));
  agents.get(key).hostGroup=host;
 }
 return agents.get(key);
}
function close(){for(const agent of agents.values())agent.destroy();agents.clear()}
function session(app){
  const file=path.join(user,app==='ae'?'Ae':'Pr','session.json');
  if(!fs.existsSync(file)) throw Error('HOST_OFFLINE');
  let s;
  try{s=JSON.parse(fs.readFileSync(file,'utf8'))}catch{throw Error('SESSION_UNREADABLE')}
  if(s.host!=='127.0.0.1'||!Number.isInteger(s.port)||s.port<1||s.port>65535||!/^[a-f0-9]{64}$/i.test(s.token))throw Error('INVALID_SESSION');
  if(s.owner)require('./editor-owner.cjs').validateOwner(s.owner,app==='ae'?'ae':'pr',s.pid,s.appVersion);
  return {...s,id:hash([s.token,s.port]).slice(0,24)};
}
// A long insert can exceed a socket's idle timeout. Extend only on fresh, matching native progress.
function progressClock(current,ms,read,now=Date.now){
 let last=-1,begin=now();
 return ()=>{
  try{
   const p=read(current);
   if(!p||p.updatedAt<begin-1000||p.updatedAt<=last||p.updatedAt<now()-ms||p.lastSaved>p.lastApplied)return false;
   last=p.updatedAt;return true;
  }catch{return false}
 };
}
async function request(app,route,payload,bound,timeout=300000,keepAlive=process.env.SK_KEEP_ALIVE!=='0'){
  const s=session(app);
  if(bound&&s.id!==bound)throw Error('STALE_SESSION');
  const body=payload===undefined?null:JSON.stringify(payload);
  if(body&&Buffer.byteLength(body)>1048576)throw Error('REQUEST_TOO_LARGE');
  return new Promise((resolve,reject)=>{
    let sent=false;
    const bad=()=>reject(Error((sent||q.headersSent)&&body?'TRANSPORT_LOST_AFTER_SEND':'HOST_UNREACHABLE'));
    const q=http.request({host:s.host,port:s.port,path:route,method:body?'POST':'GET',agent:keepAlive?pool(s.id,app):false,
      headers:{authorization:'Bearer '+require('./wire-access.cjs').tokenFor(s,route,payload),...(keepAlive?{'x-sk-connection':'reuse'}:{}),...(body?{'content-type':'application/json','content-length':Buffer.byteLength(body)}:{})}},
    r=>{
      let data='';
      r.setEncoding('utf8');
      r.on('data',chunk=>{data+=chunk;if(data.length>16*1024*1024)q.destroy()});
      r.on('aborted',bad);r.on('error',bad);
      r.on('end',()=>{
        try {
          const result=clean(JSON.parse(data));
          if(!result||typeof result!=='object')return bad();
          if(r.statusCode>=400) return reject(Error(result.code||'HOST_REJECTED'));
          resolve(result);
        }catch{bad()}
      });
    });
    q.on('finish',()=>{sent=true});q.on('error',bad);
    const batch=route==='/batch-resume'?payload?.request:route==='/batch'?payload:null;
    const progress=batch?.target&&timeout>=60000?
      progressClock({action:'pr.batch.insert',target:batch.target,id:batch.operationId,requestHash:hash(batch)},timeout,
       current=>require('./recovery.cjs').batchProgress(current)):null;
    function idle(){
      if(progress&&progress()&&!q.destroyed){q.setTimeout(timeout,idle);return;}
      q.destroy();
    }
    q.setTimeout(timeout,idle);q.end(body);
  });
}
async function state(app){
  let s,h;
  try{
    s=session(app);
    h=app==='ae'?{}:await request(app,'/health',undefined,s.id,3500);
    if(h.dispatch?.hostIssue)return {app,adapterConnected:true,connected:false,sessionId:s.id,code:h.dispatch.hostIssue,readiness:'hostUnavailable',uxpReady:h.uxpReady};
    if(h.dispatch?.fault)return {app,adapterConnected:true,connected:false,sessionId:s.id,code:h.dispatch.fault.code,readiness:'requiresReview',uxpReady:h.uxpReady};
    if(h.dispatch?.busy&&Date.now()-h.dispatch.busy.startedAt>3000)return {app,adapterConnected:true,connected:app!=='me',sessionId:s.id,readiness:'busy',operation:h.dispatch.busy.action,uxpReady:h.uxpReady};
    if(app==='me'){
      const me=await request(app,'/media-encoder',{action:'encoder-status'},s.id,5500);
      return {app,connected:me.status==='success'&&me.ok===true,adapterConnected:true,sessionId:s.id,
        adapterPid:s.pid,readiness:me.batchStatus||'unavailable',code:me.code,appVersion:me.appVersion,
        encoderTarget:me.encoderTarget,adapter:'Premiere CEP to AME BridgeTalk'};
    }
    const r=await request(app,'/state',undefined,s.id,5500);
    const v=r.state||r, seq=v.activeSequence;
    return {app,connected:r.status!=='error',code:r.code,sessionId:s.id,adapterPid:s.pid,
      ...(s.owner?{editorPid:s.owner.pid,editorStartedAtMs:s.owner.startedAtMs,editorBuild:s.owner.build}:{}),appVersion:h.appVersion||v.appVersion||s.appVersion,
      uxpReady:h.uxpReady,readiness:v.readiness||v.code||v.status,operation:v.operation,
      ...(app==='pr'?{production:v.production,workspace:v.workspace||(seq?'activeSequence':v.project?.path&&v.code==='NO_ACTIVE_SEQUENCE'?'projectWithoutSequence':'unknown'),
        ...(v.workspace==='empty'?{homeVisible:null}:{})}:{}),
      projectId:(v.projectPath||v.project?.path)?hash((v.projectPath||v.project.path).replace(/\\/g,'/').toLowerCase()).slice(0,24):undefined,
      projectPath:v.projectPath||v.project?.path||null,documentId:v.project?.documentId||v.documentId,
      ...(app==='pr'&&Array.isArray(v.openProjects)?{openProjects:v.openProjects.map(p=>({
        projectPath:p.projectPath||p.path||null,documentId:p.documentId||null,name:p.name||null,
        active:p.documentId!=null&&String(p.documentId)===String(v.project?.documentId??v.documentId),
        sequenceId:p.sequenceId||p.activeSequenceId||null,dirty:typeof p.dirty==='boolean'?p.dirty:null
      }))}:{}),
      ...(app==='ae'?{items:v.items,documentInstance:v.documentInstance,renderQueueState:v.renderQueueState,renderQueueItems:v.renderQueueItems}:{}),
      fileAccess:app==='ae'?v.fileAccess:undefined,dirty:app==='ae'?v.dirty:v.project?.dirty,sequenceId:seq?.sequenceID||seq?.sequenceId||null,compId:v.activeCompId||v.activeComp?.id,
      revision:v.revision??v.project?.revision,adapter:'CEP'};
  }catch(e){
    if(h?.status==='success')return {app,connected:false,adapterConnected:true,sessionId:s.id,adapterPid:s.pid,uxpReady:h.uxpReady,readiness:'hostUnavailable',code:e.message==='HOST_UNREACHABLE'?'EDITOR_STATE_TIMEOUT':e.message};
    return {app,connected:false,code:e.message};
  }
}
module.exports={request,state,session,user,close,progressClock};
