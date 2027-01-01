(function(){'use strict';
 const diagnostic=window.PR_BRIDGE_DIAGNOSTIC||(()=>{});
 diagnostic('panelScript');
 const path=require('path'),fs=require('fs'),cs=new CSInterface(),dir=window.PR_BRIDGE_ROOT||cs.getSystemPath(SystemPath.EXTENSION);
 const panelId='local.editwithai.premiere.bridge.panel', startupId='local.editwithai.premiere.bridge.startup';
 const extensionId=cs.getExtensionID(), background=extensionId===startupId;
 const {appVersion}=cs.getHostEnvironment();
 const root=path.resolve(dir,'..','..'),status=document.getElementById('status');
 const locked=()=>fs.existsSync(path.join(dir,'runtime','mutation.lock'));
 const sleep=milliseconds=>new Promise(resolve=>setTimeout(resolve,milliseconds));
 const {request}=require(path.join(dir,'client.cjs'));
 function invalidate(names){for(const name of names){const file=path.join(dir,'src',name);delete require.cache[file];}}
 function installPanel(stop){
  invalidate(['api-ui.cjs','api-store.cjs','refresh.cjs']);
  require(path.join(dir,'src','api-ui.cjs')).install(document,root,require(path.join(dir,'src','api-store.cjs')));
  require(path.join(dir,'src','refresh.cjs')).installRefresh(document,{locked,stop,reload:()=>window.location.reload()});
 }
 async function health(){
  const reply=await request('/health').catch(()=>null);
  return reply&&reply.status==='success'?reply:null;
 }
 async function startPanel(){
  diagnostic('visiblePanel');
  installPanel(async()=>{
   const ready=await health();
   if(!ready||ready.appVersion!==appVersion)throw Error('SK connection for this Premiere version is not ready');
   const reply=await request('/refresh',{});
   if(!reply||reply.status!=='success')throw Error(reply?.message||reply?.code||'Bridge refresh failed');
  });
  const deadline=Date.now()+30000;
  let requested=false;
  while(Date.now()<deadline){
   const ready=await health();
   if(ready){
    if(ready.appVersion===appVersion&&ready.dispatch?.hostIssue){
     status.textContent='Waiting for Premiere scripting — no edits sent';
     diagnostic('waitingForHost',ready.dispatch.hostIssue);await sleep(500);continue;
    }
    status.textContent=ready.appVersion===appVersion?'Ready — local authenticated connection':'Another Premiere version owns the local SK connection';
    diagnostic(ready.appVersion===appVersion?'ready':'otherHost');
    return;
   }
   if(!requested){cs.requestOpenExtension(startupId,'');requested=true;}
   await sleep(500);
  }
  diagnostic('visiblePanelTimeout');
  status.textContent='SK startup did not connect. Restart Premiere to reload the installed extension.';
 }
 if(extensionId===panelId&&window.PR_BRIDGE_STARTUP){
  startPanel().catch(error=>{diagnostic('visiblePanelError',error.message);status.textContent='Error: '+error.message;});
  return;
 }
 for(const name of ['workspace.cjs','build-matrix.cjs','compatibility-matrix.json','qualification.cjs'])delete require.cache[path.join(root,'The bridge','shared',name)];
 invalidate(['advanced.cjs','compound-plan.cjs','qualification.cjs','library.cjs','precision.cjs','source-time.cjs','retire-test.cjs','timeline-page.cjs','dispatch.cjs','markers.cjs','socket.cjs','history.cjs','persistence.cjs','server.cjs','captions.cjs','caption-review.cjs','engine.cjs','batch-proof.cjs','store.cjs','media.cjs','editing.cjs','placement.cjs','geometry.cjs','preview.cjs','effects.cjs','uxp-transport.cjs','tracks.cjs','pending.cjs','frames.cjs','navigation.cjs','automation.cjs','capabilities.cjs','create-sequence.cjs','timeline-items.cjs','clone-video.cjs','ripple.cjs','audio-transition.cjs','project.cjs','export.cjs',"timeline-razor.cjs"]);
 const {Server}=require(path.join(dir,'src','server.cjs'));
 const hostFiles=['base.jsx','advanced.jsx','bridge.jsx','keyframes.jsx','editing.jsx','geometry.jsx','preview.jsx','tracks.jsx','automation.jsx','project.jsx','timeline-items.jsx','clone-video.jsx','ripple.jsx','audio-transition.jsx','effect-presets.jsx',"timeline-razor.jsx","interval-index.jsx"].map(name=>path.join(dir,'host',name));
 const mediaEncoderHost=path.join(root,'The bridge','Me','premiere.jsx');
 if(fs.existsSync(mediaEncoderHost)){hostFiles.push(mediaEncoderHost);for(const name of ['bridge.cjs','delivery.cjs','presets.cjs','transfer.cjs','media.cjs','direct.cjs','direct-format.cjs','dedicated.cjs'])delete require.cache[path.join(root,'The bridge','Me',name)];}
 const loadStatements=hostFiles.map(file=>'current='+JSON.stringify(path.basename(file))+';$.evalFile('+JSON.stringify(file)+');').join('');
 const buildTable=path.join(root,'The bridge','shared','compatibility-matrix.json');
 const buildPolicy=require(path.join(root,'The bridge','shared','build-matrix.cjs'));
 function razorGate(){
  const matrix=buildPolicy.loadMatrix();
  const native=matrix.premiere.nativeLinkedRazor.verifiedBuilds.filter(v=>buildPolicy.fullBuild(v)===v);
  return 'PrBridgeProject.booleanSaveBuilds='+JSON.stringify(buildPolicy.premiereRules('booleanSave',matrix))+';'+
   'PrBridgeTimelineRazor.nativeBuilds='+JSON.stringify(native)+';';
 }
 const hostLoader=()=>'var current="";try{'+loadStatements+razorGate()+'"loaded";}catch(e){"Load failed: "+current+" line "+e.line+": "+e.message;}';
 function fileStamp(){return hostFiles.map(file=>fs.statSync(file).mtimeMs).join(':')+':'+(fs.existsSync(buildTable)?fs.statSync(buildTable).mtimeMs:0);}
 function callHost(script){return new Promise(resolve=>cs.evalScript(script,resolve));}
 async function loadHost(retry){
  diagnostic('loadingHost');
  for(const file of hostFiles)if(!fs.existsSync(file))throw Error('Host script not found: '+path.basename(file));
  const deadline=Date.now()+(retry?60000:0);
  do{
   const result=await callHost(hostLoader());
   if(result==='loaded')return fileStamp();
   if(result&&result!=='EvalScript error.')throw Error(result);
   if(!retry)break;
   await sleep(500);
  }while(Date.now()<deadline);
  throw Error('Premiere did not initialize the host scripts');
 }
 async function dispatch(action,p){
  if(action==='timeline')p=Object.assign({},p,{skWire:'timeline-v1'});
  const project=p?.target?.projectPath||p?.projectPath;
  const ticket=typeof project==='string'&&project.endsWith('Qualification.prproj')?
   require(path.join(dir,'src','qualification.cjs')).receipt(window.localBridge,project):null;
  const dispatch='PrBridgeHost.dispatch('+JSON.stringify(action)+','+JSON.stringify(JSON.stringify(p))+')';
  // Only this dispatch may use its qualified build. A caller cannot inject a permit.
  const bridge=window.localBridge,build=bridge?.session?.owner?.build;
  let setup=ticket?'PrBridgeProject.testScope='+JSON.stringify(ticket)+';':'';
  if(action==='timelineRazorPrepare'||action==='timelineRazorCompare'||action==='timelineRazorQe'){
   const allowed=buildPolicy.razorSupported(build);
   setup+='PrBridgeTimelineRazor.verifiedBuilds='+JSON.stringify(allowed?[build]:[])+';';
  }
  if((action==='advancedApply'&&p?.work?.mode==='qe-linked-speed')||action==='advancedFixtureSpeed'){
   const work=action==='advancedFixtureSpeed'?{rate:p.profile==='qe-reverse'?1:2,reversed:p.profile==='qe-reverse'}:p.work;
   const allowed=buildPolicy.qeLinkedSpeedSupported(build,bridge?.uxp?.heartbeat()?.workerVersion,work,{projectPath:project});
   setup+='PrBridgeAdvanced.verifiedSpeedRules='+JSON.stringify(allowed?[build]:[])+';';
  }
  const reply=await callHost(setup?'(function(){'+setup+'try{return '+dispatch+';}finally{PrBridgeProject.testScope=null;PrBridgeAdvanced.verifiedSpeedRules=[];PrBridgeTimelineRazor.verifiedBuilds=[];}}())':dispatch);
  if(reply==='EvalScript error.')throw Error(reply);
  if(typeof reply!=='string'||!reply.trim())throw Error('EMPTY_HOST_REPLY_'+action.toUpperCase());
  if(action==='timeline'&&reply&&reply.startsWith('SK-PAGE-1\n'))return require(path.join(dir,'src','timeline-page.cjs')).parse(reply,p.skPage!==true);
  try{return JSON.parse(reply)}catch{throw Error('INVALID_HOST_REPLY_'+action.toUpperCase())}
 }
 async function start(){
  if(!fs.existsSync(path.join(root,'Tools')))throw Error('Expected installation: <Edit with AI>/The bridge/Pr');
  // A delayed callback while Home is being rebuilt must not disable diagnostics.
  // Keep exactly one loader. A late acknowledgement can make this session usable.
  let loadedStamp=null,hostIssue='PREMIERE_SCRIPTING_PENDING',live=false;
  function announce(){
   if(!live)return;
   diagnostic(hostIssue?'waitingForHost':'ready',hostIssue||undefined);
   status.textContent=hostIssue?'Waiting for Premiere scripting — no edits sent':'Ready — local authenticated connection';
  }
  function beginLoad(retry){
   hostIssue='PREMIERE_SCRIPTING_PENDING';
   const loading=loadHost(retry).then(stamp=>{
    loadedStamp=stamp;hostIssue=null;announce();
   },err=>{
    hostIssue='PREMIERE_SCRIPTING_FAILED';diagnostic('hostLoadError',err.message);announce();
   });
   let timer;
   const wait=new Promise(resolve=>{timer=setTimeout(()=>{
    if(hostIssue==='PREMIERE_SCRIPTING_PENDING')hostIssue='PREMIERE_SCRIPTING_TIMEOUT';
    announce();resolve();
   },10000)});
   return Promise.race([loading,wait]).finally(()=>clearTimeout(timer));
  }
  await beginLoad(true);
  diagnostic('checkingConnection');
  if(await health())throw Error('A Premiere SK connection is already active');
  let hostQueue=Promise.resolve();
  const dispatcher=require(path.join(dir,'src','dispatch.cjs')).dispatcher(dispatch);
  const host=(action,p)=>{
   const job=hostQueue.then(async()=>{
    if(!hostIssue&&fileStamp()!==loadedStamp)await beginLoad(false);
    if(hostIssue)throw Object.assign(Error(hostIssue),{code:hostIssue});
    return dispatcher.run(action,p);
   });
   hostQueue=job.catch(()=>{});
   return job;
  };
  window.localBridge=new Server(root,host,{appVersion,dispatchHealth:()=>({...dispatcher.health(),hostIssue}),userSession:true,validateOwner:true,onReload:()=>window.location.reload()});
  diagnostic('startingServer');
  await window.localBridge.start();
  live=true;announce();
  if(!background){
   installPanel(()=>window.localBridge.stop());
  }
 }
 start().catch(e=>{diagnostic('startupError',e.message);document.getElementById('status').textContent='Error: '+e.message;});
 window.addEventListener('beforeunload',()=>{if(window.localBridge)window.localBridge.stop().catch(()=>{});});
})();
