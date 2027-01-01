'use strict';
const http=require('http'),crypto=require('crypto'),path=require('path'),fs=require('fs');
const {Store,atomic,read}=require('./store.cjs'),{Engine,validate}=require('./engine.cjs');
const wireAccess=require('../../shared/wire-access.cjs');
const editing=require('./editing.cjs'),{hash}=require('./store.cjs');
function fixturePath(store,file,create=false){
 if(typeof file!=='string'||!path.isAbsolute(file))throw Error('INVALID_TEST_PATH');
 const scratch=path.join(fs.realpathSync(store.root),'One time use things');
 if(!fs.lstatSync(scratch).isDirectory()||fs.realpathSync(scratch)!==scratch)throw Error('UNSAFE_TEST_ROOT');
 const actual=create?path.join(fs.realpathSync(path.dirname(file)),path.basename(file)):fs.realpathSync(file);
 if(!actual.startsWith(scratch+path.sep)||!create&&!fs.statSync(actual).isFile())throw Error('TEST_PATH_OUTSIDE_SCRATCH');
 return actual;
}
class Server{
 constructor(root,host,options={}){this.appVersion=options.appVersion||null;this.registrar=options.validateOwner?require('../../shared/editor-owner.cjs'):null;this.dispatchHealth=options.dispatchHealth;this.listenPort=options.userSession?56321:0;this.mode=options.transport||process.env.SK_UXP_TRANSPORT||'websocket-v3';
if(!['file-v2','websocket-v3'].includes(this.mode))throw Error('INVALID_TRANSPORT');
const Transport=this.mode==='file-v2'?require('./uxp-transport.cjs').UXPTransport:require('./socket.cjs').SocketTransport;
this.uxp=new Transport(root,{appVersion:this.appVersion,appData:options.appData,useJobPaths:!!options.userSession});
this.uxp.canCloseLast=projectPath=>{
 const build=this.session?.owner?.build;
 if(!build||this.mode!=='websocket-v3')return false;
 const worker=this.uxp.heartbeat()?.workerVersion;
 const bm=require('../../shared/build-matrix.cjs'),matrix=bm.loadMatrix();
 return !!bm.verifiedPair('uxpLastClose',build,worker,matrix)||
   (bm.eligible(build,matrix)&&bm.workerAtLeast(worker,'0.5.5')&&!!require('./qualification.cjs').receipt(this,projectPath));
};
// The Home comparison is opt-in and bound to a new scratch project.
this.uxp.compareHomeOpen=projectPath=>{
 const bm=require('../../shared/build-matrix.cjs');
 return this.mode==='websocket-v3'&&bm.matchesAny(this.session?.owner?.build,bm.premiereRules('uxpLastClose'))&&
   require('./qualification.cjs').receipt(this,projectPath)?.compareHome===true;
};
this.onReload=options.onReload;this.reloading=false;this.store=new Store(root,{useJobPaths:!!options.userSession});if(options.userSession){host=require("./persistence.cjs").guard(host,this.uxp);this.store.checkpoint=require("./history.cjs").checkpoint;}this.host=host;const probe=options.probe||require('./media.cjs').probeSources;this.probe=async p=>{const start=process.hrtime.bigint();const sourceInfo=await probe(root,p);return {sourceInfo,probeMs:Number(process.hrtime.bigint()-start)/1e6};};this.engine=new Engine(this.store,async(action,p)=>{if(action!=='preflight')return host(action,p);const measured=await this.probe(p);return {...await host(action,{...p,sourceInfo:measured.sourceInfo}),probeMs:measured.probeMs};});this.token=crypto.randomBytes(32).toString('hex');this.sessionFile=options.userSession?path.join(process.env.LOCALAPPDATA,'EditWithAI','Pr','session.json'):path.join(this.store.runtime,'session.json');}
 async start(){this.server=http.createServer((q,s)=>this.handle(q,s));this.server.requestTimeout=30000;this.server.headersTimeout=10000;this.server.keepAliveTimeout=4500;await require('./listen.cjs').bind(this.server, this.store.useJobPaths || this.listenPort===56321);this.session={host:'127.0.0.1',port:this.server.address().port,token:this.token,pid:process.pid,protocolVersion:1,appVersion:this.appVersion};this.sockets=new Set();this.server.on('connection',sock=>{this.sockets.add(sock);sock.on('close',()=>this.sockets.delete(sock));});
try{
 if(this.store.useJobPaths||this.registrar)wireAccess.protect(this.session,'pr');
 if(this.mode==='websocket-v3')this.uxp.attach(this.server);
 else if(this.uxp.privateDir)atomic(path.join(this.uxp.privateDir,'endpoint.json'),{transport:'file-v2',protocol:2});
 if(this.registrar){
  const registration=await this.registrar.link('pr','publish',this.session);
  this.session.owner=registration.owner;
 }else atomic(this.sessionFile,this.session);
}catch(e){await this.stop();throw e;}
const encoder=path.join(this.store.root,'The bridge','Me','bridge.cjs');
if(fs.existsSync(encoder))Promise.resolve().then(()=>require(encoder).resume?.(this.store,this.host)).catch(e=>{try{this.store.error('ENCODER_RESUME',e.message);}catch(ignore){}});return {port:this.session.port};}
 async stop(){this.reloading=true;if(this.closeRelease){const release=this.closeRelease;this.closeRelease=null;release();}this.uxp.stop?.();
if(this.server)await new Promise(ok=>{const timer=setTimeout(()=>{for(const socket of this.sockets)socket.destroy();},3000);this.server.close(()=>{clearTimeout(timer);ok();});this.server.closeIdleConnections?.();});if(this.registrar){
  if(this.session?.owner&&read(this.sessionFile)?.token===this.token)await this.registrar.link('pr','release',this.session);
 }else{const old=read(this.sessionFile);if(old&&old.token===this.token)fs.unlinkSync(this.sessionFile);}}
 async handle(q,s){let projectContext;
  const send=(code,v)=>{if(!s.destroyed){s.writeHead(code,{'Content-Type':'application/json','Cache-Control':'no-store','Connection':code===200&&!this.reloading&&q.headers['x-sk-connection']==='reuse'?'keep-alive':'close'});s.end(JSON.stringify(v));}};
  const scope=wireAccess.authenticate(this.session,this.token,q.headers);
  if(!scope){q.resume();return send(401,{status:'error',code:'UNAUTHORIZED'});}
  try{
   if(q.method==='GET'&&!wireAccess.permits(this.session,scope,q.url))return send(403,{status:'error',code:'SCOPE_DENIED'});
   if(this.reloading)return send(503,{status:'error',code:'BRIDGE_REFRESHING'});
   if(q.method==='GET'&&q.url==='/health'){const heartbeat=this.uxp.heartbeat();return send(200,{status:'success',appVersion:this.appVersion,dispatch:this.dispatchHealth?.(),uxpTransport:this.mode,handshake:this.uxp.lastHandshake,uxpBusy:!!this.uxp.pending,uxpReady:!!heartbeat,uxpVersion:heartbeat?.workerVersion||null,uxpStartedAt:heartbeat?.startedAt??null});}
   const pending=this.dispatchHealth?.()?.hostIssue;
   if(pending&&!(q.method==='POST'&&q.url==='/refresh')){
    q.resume();return send(503,{status:'error',code:pending,dispatched:false});
   }
   if(q.method==='GET'&&q.url==='/state?verifySaved=1'){
    let release;try{release=this.store.lock();return send(200,{status:'success',state:await this.host('verifiedState',{})});}
    finally{release?.()}
   }
   if(q.method==='GET'&&q.url==='/state')return send(200,{status:'success',state:await this.host('state',{})});
   if(q.method!=='POST'||!['/advanced','/precision','/transitions','/library','/markers','/history','/uxp-claim','/capabilities','/control','/project','/timeline-items','/audio-transition',"/media-encoder",'/export','/batch','/batch-resume','/inspect','/preflight','/timeline','/parameters','/edit','/place','/geometry','/preview','/effects','/sequence','/frames','/tracks','/tracks-fixture','/captions','/test-project','/close-test','/refresh'].includes(q.url)){q.resume();return send(404,{status:'error',code:'NOT_FOUND'});}
   let chunks=[],size=0;for await(const c of q){size+=c.length;if(size>1024*1024){send(413,{status:'error',code:'BODY_TOO_LARGE'});q.destroy();return;}chunks.push(c);}const text=Buffer.concat(chunks).toString('utf8');
   let p;try{p=JSON.parse(text);projectContext=p?.target||{projectPath:p?.projectPath};}catch(e){return send(400,{status:'error',code:'INVALID_JSON'});}
   if(!wireAccess.permits(this.session,scope,q.url,p))return send(403,{status:'error',code:'SCOPE_DENIED'});
   if(q.url==='/uxp-claim')return send(200,this.uxp.inspect?.(p)||{status:'error',code:'WEBSOCKET_REQUIRED'});
   if(q.url==='/precision'||q.url==='/transitions')return send(200,await require('./precision.cjs').execute(this.store,this.host,this.uxp,p));
   if(q.url==='/library')return send(200,await require('./library.cjs').execute(this.store,this.host,this.uxp,p));
   if(q.url==='/advanced')return send(200,await require('./advanced.cjs').execute(this.store,this.host,this.uxp,p));
   if(q.url==='/markers')return send(200,await require('./markers.cjs').execute(this.store,this.host,p));
   if(q.url==='/history')return send(200,await require('./history.cjs').execute(this.store,this.host,p));
   if(q.url==='/capabilities'&&p.catalog===true){
    const app=p.app==='me'?'me':'pr';let live;
    try{
     if(app==='me'){
      const r=await require('../../Me/bridge.cjs').execute(this.store,this.host,{action:'encoder-status'});
      live={...r,connected:r.status==='success'&&r.ok===true,readiness:r.batchStatus};
     }else{
      const state=await this.host('state',{}),beat=this.uxp.heartbeat();
      live={connected:state.status==='success'||['NO_PROJECT','NO_ACTIVE_SEQUENCE'].includes(state.code),
       editorBuild:this.session?.owner?.build||state.appVersion||this.appVersion,projectOpen:!!state.project?.path,uxpReady:!!beat,uxpVersion:beat?.workerVersion||null,
       sequenceId:state.activeSequence?.sequenceID||null,workspace:state.workspace,code:state.code};
     }
    }catch(e){live={connected:false,code:e.code||e.message};}
    return send(200,await require('../../shared/discovery-help.cjs').nativePage(p,app,live));
   }
   if(q.url==='/capabilities')return send(200,require('./capabilities.cjs').discover(p));
   if(q.url==='/timeline-items'&&['preview-linked-razor','linked-razor','resolve-linked-clips'].includes(p?.action))return send(200,await require('./timeline-razor.cjs').execute(this.store,this.host,this.uxp,p));
   if(q.url==='/media-encoder')return send(200,await require(path.join(this.store.root,'The bridge','Me','bridge.cjs')).execute(this.store,this.host,p));
   if(q.url==='/audio-transition')return send(200,await require('./audio-transition.cjs').execute(this.store,this.host,p));
   if(q.url==='/project')return send(200,await require('./project.cjs').execute(this.store,this.host,p,false,this.uxp));
   if(q.url==='/timeline-items'&&['preview-clone-video','clone-video'].includes(p?.action))return send(200,await require('./clone-video.cjs').execute(this.store,this.host,this.uxp,p));
   if(q.url==='/timeline-items'&&['preview-ripple-delete','ripple-delete'].includes(p?.action))return send(200,await require('./ripple.cjs').execute(this.store,this.host,this.uxp,p));
   if(q.url==='/timeline-items')return send(200,await require('./timeline-items.cjs').execute(this.store,this.host,p));
   if(q.url==='/export')return send(200,await require('./export.cjs').execute(this.store,this.host,p,undefined,this.uxp));
   if(q.url==='/control')return send(200,await require('./automation.cjs').execute(this.store,this.host,p));
   if(q.url==='/refresh'){if(typeof this.onReload!=='function')throw Error('REFRESH_UNAVAILABLE');const release=this.store.lock();this.reloading=true;release();send(200,{status:'success',refreshing:true});setTimeout(()=>this.stop().then(()=>this.onReload()).catch(()=>{this.reloading=false;}),100);return;}
   if(q.url==='/place')return send(200,await require('./placement.cjs').execute(this.store,this.host,p));
   if(q.url==='/geometry')return send(200,await require('./geometry.cjs').execute(this.store,this.host,p));
   if(q.url==='/preview')return send(200,await require('./preview.cjs').execute(this.store,this.host,p));
   if(q.url==='/captions')return send(200,await require('./captions.cjs').execute(this.store,this.host,p));
   if(q.url==='/tracks-fixture'){if(!p||p.testOnly!==true)throw Error('TEST_ONLY_REQUIRED');const projectPath=fixturePath(this.store,p.projectPath);if(path.extname(projectPath).toLowerCase()!=='.prproj')throw Error('NOT_A_TEST_PROJECT');const scratch=fs.realpathSync(path.join(this.store.root,'One time use things'));for(const k of (p.captionPath===undefined?['sourcePath']:['sourcePath','captionPath'])){if(typeof p[k]!=='string'||!fs.realpathSync(p[k]).startsWith(scratch+path.sep))throw Error('TEST_PATH_OUTSIDE_SCRATCH');}if(path.extname(p.sourcePath).toLowerCase()!=='.mp4'||(p.captionPath!==undefined&&path.extname(p.captionPath).toLowerCase()!=='.srt'))throw Error('INVALID_TEST_ASSET');let release;try{release=this.store.lock();return send(200,await this.host('tracksFixture',{projectPath,sourcePath:p.sourcePath,captionPath:p.captionPath,name:'SK Tracks Test '+Date.now()}));}finally{if(release)release();}}
   if(q.url==='/sequence'&&p?.action==='create-empty')return send(200,await require('./project.cjs').execute(this.store,this.host,p,true));
   if(q.url==='/sequence'&&p?.action==='create')return send(200,await require('./create-sequence.cjs').execute(this.store,this.host,p));
   if(q.url==='/sequence')return send(200,await require('./navigation.cjs').execute(this.store,this.uxp,p));
   if(q.url==='/frames')return send(200,await require('./frames.cjs').execute(this.store,this.uxp,p));
   if(q.url==='/tracks')return send(200,await require('./tracks.cjs').execute(this.store,this.host,p));
   if(q.url==='/effects'&&p?.action==='saved-preset-status'){const result=await this.host('effectPresetStatus',p);return send(200,result.ok===false?{status:'error',code:result.code}:result);}
   if(q.url==='/effects')return send(200,await require('./effects.cjs').execute(this.store,this.uxp,p,this.host));
   if(q.url==='/edit')return send(200,await editing.execute(this.store,this.host,p));
   if(q.url==='/close-test'){p.projectPath=fixturePath(this.store,p?.projectPath);const scratch=path.resolve(this.store.root,'One time use things');if(!p||typeof p.projectPath!=='string'||!path.resolve(p.projectPath).startsWith(scratch+path.sep)||path.extname(p.projectPath).toLowerCase()!=='.prproj')throw Error('NOT_A_TEST_PROJECT');const release=this.store.lock();let released=false;const unlock=()=>{if(!released){released=true;release();}};this.closeRelease=unlock;try{const result=await this.host('closeTest',p);return send(200,{status:result.ok?'success':'error',...result});}finally{unlock();if(this.closeRelease===unlock)this.closeRelease=null;}}
   if(q.url==='/test-project'&&p?.action==='retire-empty'){
    return send(200,await require('./retire-test.cjs').request(this,p));
   }
   if(q.url==='/test-project'){
    p.projectPath=fixturePath(this.store,p.projectPath,p.existingProject!==true);p.sourcePath=fixturePath(this.store,p.sourcePath);
    if(path.extname(p.projectPath).toLowerCase()!=='.prproj'||(p.existingProject!==true&&fs.existsSync(p.projectPath)))throw Error('TEST_PROJECT_ALREADY_EXISTS_OR_INVALID');
    let release;try{release=this.store.lock();const result=await this.host('setupTest',p);return send(200,{status:result.status==='success'?'success':'error',...result});}finally{if(release)release();}
   }
   if(q.url==='/timeline'||q.url==='/parameters'){
    editing.target(p);if(q.url==='/timeline'&&((p.start!==undefined&&(!Number.isFinite(p.start)||p.start<0))||(p.end!==undefined&&(!Number.isFinite(p.end)||p.end<=(p.start||0)))))throw Error('INVALID_TIMELINE_RANGE');
    if(q.url==='/timeline'&&((p.offset!==undefined&&(!Number.isInteger(p.offset)||p.offset<0))||(p.limit!==undefined&&(!Number.isInteger(p.limit)||p.limit<1||p.limit>200))))throw Error('INVALID_PAGE');if(q.url==='/parameters'&&['componentIndex','propertyIndex'].some(k=>p[k]!==undefined&&(!Number.isInteger(p[k])||p[k]<0)))throw Error('INVALID_PROPERTY_FILTER');if(q.url==='/parameters'&&(typeof p.nodeId!=='string'||!p.nodeId))throw Error('INVALID_NODE_ID');
    let release;try{release=this.store.lock();const result=await this.host(q.url.slice(1),q.url==='/timeline'?{...p,skPage:true}:p);if(!result.ok)return send(200,{status:'error',...result});if(result.items){const offset=p.offset||0,limit=p.limit||50;if(result.pagedByHost===true&&q.url==='/timeline'){delete result.pagedByHost;if(!Number.isSafeInteger(result.totalItems)||result.items.length!==Math.max(0,Math.min(result.totalItems-offset,limit)))throw Error('INVALID_TIMELINE_PAGE');}else{result.totalItems=result.items.length;result.items=result.items.slice(offset,offset+limit);}result.nextOffset=offset+limit<result.totalItems?offset+limit:null;}if(result.baseline){result.revision=hash(result.baseline);delete result.baseline;}return send(200,{status:'success',...result});}finally{if(release)release();}
   }
   if(q.url==='/batch-resume'){
    if(!p?.request||typeof p?.guard?.documentId!=='string'||!p.guard.documentId)return send(400,{status:'error',code:'RESUME_PROOF_REQUIRED'});
    return send(200,await this.engine.execute(p.request,p.guard));
   }
   if(q.url==='/batch')return send(200,await this.engine.execute(p));
   if(q.url==='/preflight'){validate(p);const {sourceInfo,probeMs}=await this.probe(p);let release;try{release=this.store.lock();const result=await this.host('preflight',{...p,sourceInfo});const report=this.store.report(p.target,p.operationId,{status:result.ok?'success':'error',kind:'preflight',request:p,result});return send(200,{status:result.ok?'success':'error',code:result.code,...this.store.identity(p.target),operationId:p.operationId,clipCount:p.clips.length,start:result.start,end:result.end,probeMs,...report});}finally{if(release)release();}}
   if(!p||!p.target||typeof p.target.projectPath!=='string'||typeof p.target.sequenceId!=='string'||typeof p.operationId!=='string')return send(400,{status:'error',code:'INVALID_TARGET'});
   const journal=read(this.store.journal(p.target,p.operationId));if(!journal)return send(404,{status:'error',code:'OPERATION_NOT_FOUND'});
   let release;try{release=this.store.lock();const result=await this.host('verify',{target:p.target,receipts:journal.receipts});const report=this.store.report(p.target,p.operationId,{status:result.ok?'success':'error',verification:result,journalStatus:journal.status});return send(200,{status:result.ok&&journal.status==='complete'?'success':'error',...this.store.identity(p.target),operationId:p.operationId,verified:!!result.ok,journalStatus:journal.status,...report});}finally{if(release)release();}
  }catch(e){let issuePath;try{issuePath=this.store.error(e.code||'SERVER_ERROR',e.message,{target:projectContext});}catch(ignore){}send(500,{status:'error',code:e.code||'SERVER_ERROR',message:e.message,issuePath});}
 }
}
module.exports={Server};
