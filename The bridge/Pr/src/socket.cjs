'use strict';
// One authenticated UXP worker, one outstanding host operation. Connection loss
// can trigger a claim lookup, never a second dispatch or a transport change.
const fs=require('fs'),path=require('path'),crypto=require('crypto');
const {WebSocketServer}=require('../vendor/ws');
const {read,atomic,hash}=require('./store.cjs');
const {UXPTransport}=require('./uxp-transport.cjs');
const jobs=require('../../shared/workspace.cjs');
const random=n=>crypto.randomBytes(n).toString('hex');
const maxPayload=1024*1024;
const allowed=new Set(['activate-sequence','effects','verify-effects','project-media','editor','encoder','advanced','library','references','clone-video','linked-razor','ripple-delete','frames']);
// A final worker result does not prove a write was saved. Only these read paths
// can retire a transport claim across workers. Bind the classification to the
// original step ID without retaining the payload or relying on a client flag.
const probes=new Set(['effects/catalog','effects/inspect','effects/parameters',
 'library/document-state','library/index','library/inspect','references/list-media',
 'references/list-offline','references/proxy-status','project-media/preview','linked-razor/preview']);
function probeStep(p){
 return hash({action:p.action,operationId:p.operationId,projectPath:p.projectPath||null,probe:p.probe});
}
function evidence(file){
 const s=fs.lstatSync(file);
 if(!s.isFile()||s.nlink!==1||s.size<2||s.size>maxPayload||
    !jobs.equal(fs.realpathSync.native(file),file))throw Error('UNSAFE_CLAIM_FILE');
 return read(file);
}
function equal(a,b){
 if(typeof a!=='string'||a.length!==b.length)return false;
 const x=Buffer.from(a),y=Buffer.from(b);
 return x.length===y.length&&crypto.timingSafeEqual(x,y);
}
class SocketTransport{
 constructor(root,opts){
  const file=new UXPTransport(root,opts);
  this.dir=file.privateDir;
  this.major=file.major;
  this.protocol=3;
  this.token=random(32);
  this.session=random(16);
  this.runtime=path.join(root,'The bridge','Pr','runtime','uxp-claims');
  this.jobOptions=opts.useJobPaths?{box:root,home:opts.userDirectory||jobs.user}:null;
  this.current=path.join(this.runtime,'pending.json');
  this.pending=read(this.current);
  this.timeout=opts.timeout||60000;
 }
 attach(server){
  if(!this.dir)return;
  this.wss=new WebSocketServer({noServer:true,maxPayload,perMessageDeflate:false});
  this.upgrade=(req,socket,head)=>{
   const local=req.socket.remoteAddress==='127.0.0.1'&&['127.0.0.1:'+server.address()?.port,'localhost:'+server.address()?.port].includes(req.headers.host);
   this.lastHandshake={local,pathMatched:req.url==='/uxp-ws',origin:req.headers.origin?String(req.headers.origin).split(':')[0].slice(0,24):'absent',time:Date.now()};
   if(!local||req.url!=='/uxp-ws'||(req.headers.origin&&req.headers.origin!=='null'&&!/^file:\/\/\/?$/.test(req.headers.origin))||this.wss.clients.size>=4)return socket.destroy();
   this.wss.handleUpgrade(req,socket,head,ws=>this.connect(ws));
  };
  server.on('upgrade',this.upgrade);
  this.server=server;
  this.endpoint=path.join(this.dir,'endpoint.json');
  atomic(this.endpoint,{protocol:3,port:server.address().port,serverSessionId:this.session,uxpToken:this.token,pid:process.pid,startedAt:Date.now(),transport:'websocket-v3'});
  this.timer=setInterval(()=>{
   if(this.active){
    if(Date.now()-this.alive>30000)this.active.terminate();
    else this.active.ping();
   }
  },10000);
  this.timer.unref?.();
 }
 connect(ws){
  const timer=setTimeout(()=>ws.terminate(),5000);
  ws.on('close',()=>{clearTimeout(timer);if(this.active===ws)this.active=null;});
  ws.on('error',()=>ws.terminate());
  ws.on('pong',()=>{if(this.active===ws)this.alive=Date.now();});
  ws.on('message',(data,binary)=>{
   try{
    const m=JSON.parse(data.toString());
    if(binary||m.protocol!==3||m.serverSessionId!==this.session||m.role!=='worker')throw Error('UXP_INVALID_MESSAGE');
    if(m.type==='hello'){
     if(this.active||!equal(m.token,this.token)||!Number.isSafeInteger(m.workerStartedAt)||m.workerStartedAt<=0||
      typeof m.hostVersion!=='string'||m.hostVersion.split('.')[0]!==this.major||!require('../../shared/build-matrix.cjs').workerAtLeast(m.workerVersion,'0.4.0'))throw Error('UXP_AUTH');
     clearTimeout(timer);
     this.active=ws;
     this.alive=Date.now();
     this.worker={startedAt:m.workerStartedAt,hostVersion:m.hostVersion,workerVersion:m.workerVersion,protocol:3};
     this.send({type:'ready'});
     if(this.pending){
      if(this.pending.workerStartedAt!==m.workerStartedAt){
       this.fail('UNCERTAIN_HOST_RESTARTED');
       this.recoverProbe();
      }
      else this.query();
     }
     return;
    }
    if(this.active!==ws||m.workerStartedAt!==this.worker.startedAt)throw Error('UXP_STALE_WORKER');
    const p=this.pending;
    if(!p||m.workerStartedAt!==p.workerStartedAt||m.type!=='claim'||m.requestId!==p.requestId||m.operationId!==p.operationId||m.stepId!==p.stepId)return;
    if(m.state==='running')return;
    if(m.state==='absent'){this.fail('UNCERTAIN_HOST_RESTARTED');return;}
    if(!['failed','completed'].includes(m.state))throw Error('UXP_INVALID_CLAIM');
    const receipt={...p,state:m.state,code:m.code,result:m.result,hostMs:m.hostMs,elapsedMs:Date.now()-p.sentAt};
    const name=p.requestId+'.json';
    const output=this.jobOptions&&p.projectPath?jobs.runtime(jobs.job(p.projectPath,{...this.jobOptions,create:true}),'pr','UXP',name):path.join(this.runtime,name);
    atomic(output,receipt);
    // A completed host response can arrive after the caller timed out. Keep
    // the receipt so clients can inspect the original operation by ID.
    fs.unlinkSync(this.current);
    this.pending=null;
    if(m.state==='failed')this.fail(m.code||'UXP_OPERATION_FAILED');
    else if(this.waiter){this.waiter.resolve(m.result);this.clear();}
   }catch(e){ws.terminate();}
  });
 }
 recoverProbe(){
  const p=this.pending;
  try{
   if(!p?.probe||!this.ready()||this.worker.startedAt===p.workerStartedAt||
      p.state!=='running'||typeof p.operationId!=='string'||!p.operationId||p.operationId.length>200||
      !Number.isSafeInteger(p.workerStartedAt)||p.workerStartedAt<1||!Number.isSafeInteger(p.sentAt)||
      !/^[a-f0-9]{32}$/.test(p.requestId)||!probes.has(p.action+'/'+p.probe.verb)||
      !/^[a-f0-9]{64}$/.test(p.probe.payloadHash)||probeStep(p)!==p.stepId||
      hash(evidence(this.current))!==hash(p))return;
   const m=evidence(jobs.safe(this.dir,'claim-'+p.requestId+'.json'));
   if(m.type!=='claim'||m.requestId!==p.requestId||m.operationId!==p.operationId||
      m.stepId!==p.stepId||m.workerStartedAt!==p.workerStartedAt||
      !Number.isSafeInteger(m.hostMs)||m.hostMs<0)return;
   const completed=m.state==='completed'&&m.result&&typeof m.result==='object'&&!Array.isArray(m.result)&&m.code===undefined;
   const failed=m.state==='failed'&&typeof m.code==='string'&&m.code.trim()&&m.result===undefined;
   if(!completed&&!failed)return;
   const name=p.requestId+'.json';
   let file=jobs.safe(this.runtime,name);
   if(p.projectPath){
    if(!this.jobOptions)return;
    const {box,home}=this.jobOptions,root=jobs.job(p.projectPath,this.jobOptions);
    if(!jobs.registered(root,home,box))return;
    file=jobs.runtime(root,'pr','UXP',name);
   }
   // Preserve the old worker's evidence before retiring the pointer. No
   // operation receipt, save, replay, or successful caller result is inferred.
   const receipt={...p,state:m.state,hostMs:m.hostMs,recoveredProbe:true,
    ...(completed?{result:m.result}:{code:m.code})};
   if(!fs.existsSync(file)){
    fs.mkdirSync(path.dirname(file),{recursive:true});
    const fd=fs.openSync(file,'wx',0o600);
    try{fs.writeFileSync(fd,JSON.stringify(receipt));fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
   }
   if(hash(evidence(file))!==hash(receipt)||hash(evidence(this.current))!==hash(p))return;
   fs.unlinkSync(this.current);
   this.pending=null;
  }catch{ /* Incomplete files, changed storage or conflicting evidence stay blocked. */ }
 }
 clear(){clearTimeout(this.waiter?.timer);this.waiter=null;}
 fail(code){if(this.waiter){this.waiter.reject(Error(code));this.clear();}}
 send(body){
  if(!this.ready())throw Error('UXP_PANEL_NOT_CONNECTED');
  const data=JSON.stringify({role:'server',protocol:3,serverSessionId:this.session,workerStartedAt:this.worker.startedAt,...body});
  if(Buffer.byteLength(data)>maxPayload)throw Error('UXP_MESSAGE_TOO_LARGE');
  this.active.send(data);
 }
 query(){
  const p=this.pending;
  if(p&&this.ready()&&p.workerStartedAt===this.worker.startedAt)
   this.send({type:'query-claim',requestId:p.requestId,operationId:p.operationId,stepId:p.stepId});
 }
 heartbeat(){return this.active?.readyState===1?this.worker:null;}
 ready(){return !!this.heartbeat();}
 async call(action,payload){
  if(!allowed.has(action))throw Error('UNKNOWN_UXP_ACTION');
  if(!this.ready())throw Error('UXP_PANEL_NOT_CONNECTED');
  if(action==='encoder'&&!require('../../shared/build-matrix.cjs').workerAtLeast(this.worker.workerVersion,'0.5.7'))throw Error('UXP_ENCODER_0_5_7_REQUIRED');
  if(this.pending||fs.existsSync(this.current))throw Error('UXP_OPERATION_STILL_RUNNING');
  if(fs.existsSync(path.join(this.dir,'request.json')))throw Error('UXP_PENDING_OPERATION_REQUIRES_REVIEW');
  const id=random(16),operationId=payload.operationId||payload.request?.operationId||id;
  const claim={requestId:id,operationId,action,workerStartedAt:this.worker.startedAt,sentAt:Date.now(),state:'running'};
  const projectPath=payload.target?.projectPath||payload.projectPath||payload.request?.target?.projectPath||payload.request?.projectPath;
  if(this.jobOptions&&projectPath){
   jobs.job(projectPath,{...this.jobOptions,create:true});
   claim.projectPath=projectPath;
  }
  const verb=action==='linked-razor'?(payload.preview===true?'preview':null):payload.action;
  if(typeof verb==='string'&&probes.has(action+'/'+verb)){
   claim.probe={verb,payloadHash:hash(payload)};
   claim.stepId=probeStep(claim);
  }else claim.stepId=hash({action,payload,operationId});
  let body=payload;
  if(action==='frames'){
   const {outputRoot,frames,...other}=payload;
   body={...other,frames:frames.map(({seconds})=>({seconds}))};
  }
  if(Buffer.byteLength(JSON.stringify(body))+2048>maxPayload)throw Error('UXP_MESSAGE_TOO_LARGE');
  atomic(this.current,claim);
  this.pending=claim;
  const result=await new Promise((resolve,reject)=>{
   this.waiter={resolve,reject,timer:setTimeout(()=>{
    try{this.query();}catch(ignore){}this.fail('UXP_OPERATION_STILL_RUNNING');
   },this.timeout)};
   try{const {projectPath:local,probe,...message}=claim;this.send({...message,type:'dispatch',payload:body});}
   catch(e){this.fail('UXP_RESULT_UNCERTAIN');}
  });
  if(action!=='frames')return result;
  if(!Array.isArray(result?.frames)||result.frames.length!==payload.frames.length||
    result.frames.some((f,i)=>f.seconds!==payload.frames[i].seconds))throw Error('UXP_FRAME_RECEIPT_MISMATCH');
  return {...result,frames:payload.frames,privateFrames:payload.frames.map((_,i)=>path.join(this.dir,id+'-'+i+'.png'))};
 }
 inspect(p){
  if(p.requestId!==undefined&&!/^[0-9a-f]{32}$/.test(p.requestId))throw Error('INVALID_REQUEST_ID');
  if(this.pending)this.query();
  const current=this.pending;
  const name=p.requestId+'.json';
  const recovered=p.requestId&&current?.requestId!==p.requestId?read(this.jobOptions&&jobs.byName('pr',['UXP',name],this.jobOptions)||path.join(this.runtime,name)):null;
  return {status:'success',pending:current,receipt:recovered,workerChanged:!!current&&current.workerStartedAt!==this.worker?.startedAt};
 }
 stop(){
  clearInterval(this.timer);
  this.fail('UXP_RESULT_UNCERTAIN');
  if(!this.wss)return;
  this.server.off('upgrade',this.upgrade);
  for(const ws of this.wss.clients)ws.terminate();
  this.wss.close();
  if(this.endpoint&&read(this.endpoint)?.serverSessionId===this.session)fs.unlinkSync(this.endpoint);
 }
}
module.exports={SocketTransport};
