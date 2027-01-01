'use strict';
// Developer/owner initiated only. Never close from a lost connection or a guessed PID.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const io=require('./transport.cjs'), jobs=require('./workspace.cjs'), policy=require('./policy.cjs');
const {journal,active}=require('./journal.cjs'),{atomic}=require('../Pr/src/store.cjs');
function requireState(ok,reason){if(!ok)throw Error(reason)}
const checkError=e=>/^[A-Z0-9_]+$/.test(e?.message||'')?e.message:'RETIRE_STATE_UNVERIFIED';
// A missing installation is harmless only if the independent process sample
// agrees. Do not skip a running process with unknown identity or a new PID.
function sampledHost(rows,app,pids){
 const matches=rows.filter(r=>r.app===app);
 requireState(Array.isArray(pids)&&pids.every(n=>Number.isSafeInteger(n)&&n>0)&&
  matches.every(r=>r.processCheck===true&&!r.unidentified&&Array.isArray(r.sessions)),'UNVERIFIED_DISCOVERY');
 const ids=new Set(matches.flatMap(r=>r.sessions.map(p=>p.pid)));
 requireState(ids.size===pids.length&&new Set(pids).size===pids.length&&pids.every(n=>ids.has(n)),'UNVERIFIED_DISCOVERY');
 return matches.length>0;
}
function checkFolder(folder,depth=0){
 if(!fs.existsSync(folder))return;
 requireState(depth<=5&&fs.realpathSync.native(folder).toLowerCase()===path.resolve(folder).toLowerCase(),'UNVERIFIED_OPERATION_PATH');
 for(const item of fs.readdirSync(folder,{withFileTypes:true})){
  const file=path.join(folder,item.name);
  requireState(!item.isSymbolicLink(),'UNVERIFIED_OPERATION_PATH');
  if(item.isDirectory()){checkFolder(file,depth+1);continue}
  if(item.name.endsWith('.resume.lock'))throw Error('OPERATION_IN_PROGRESS');
  if(!item.name.endsWith('.json'))continue;
  requireState(item.isFile(),'UNVERIFIED_OPERATION_PATH');
  const j=JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,''));
  if(j.kind==='media-encoder-export'){
   requireState(['complete','failed','canceled'].includes(j.status),'AME_OPERATION_UNRESOLVED');
  }else if(j.kind==='local-hevc'){
   requireState(['complete','failed','canceled'].includes(j.status),'OPERATION_IN_PROGRESS');
  }else if(j.kind==='render'||j.action==='render'){
   requireState(['complete','failed','canceled'].includes(j.status),'RENDER_IN_PROGRESS');
  }else if(active.includes(j.status)||['running','submitted','submitting','queued','rendering','verifying','ready','in-progress'].includes(j.status)){
   throw Error('OPERATION_IN_PROGRESS');
  }
 }
}
// A restored job can have valid local journals and no user-level locator.
// Resolve only each open document's own root with the standard grant checks.
// Never create a marker, repair the index or walk unrelated workspaces here.
function retirementRoots(views){
 const roots=jobs.roots();
 for(const {documents} of Object.values(views)){
  for(const {projectPath} of documents){
   const file=policy.allowed(projectPath,'edit');
   try{
    const root=jobs.job(file,{requireGrant:true});
    requireState(jobs.equal(policy.allowed(root,'edit'),root),'RETIRE_JOB_UNVERIFIED');
    const runtime=jobs.safe(root,'SK Runtime');
    if(!fs.lstatSync(runtime,{throwIfNoEntry:false}))continue;
    const marker=jobs.safe(root,'SK Runtime','.sk-job.json'),info=fs.lstatSync(marker);
    requireState(info.isFile()&&info.nlink===1&&info.size<=65536&&
     JSON.parse(fs.readFileSync(marker,'utf8').replace(/^\uFEFF/,'')).format==='sk-job-v1','RETIRE_JOB_UNVERIFIED');
    if(!roots.some(dir=>jobs.equal(dir,root)))roots.push(root);
   }catch{throw Error('RETIRE_JOB_UNVERIFIED')}
  }
 }
 return roots;
}

// Both placement writers retain the request. Only the older writer called it
// pending. Check the rest of the verified receipt before accepting either form.
function verifiedPlacement(row,folder){
 const s=row.snapshot,r=s?.request,p=row.pending??row.completedPlacementRequest,id=r?.operationId;
 if(row.stage!=='timeline_saved_verified'||row.pinned!==false||!p||('pending' in row&&'completedPlacementRequest' in row)||
    !s||'groups' in s||typeof id!=='string'||!id.trim()||[...id].length>160||/[\x00-\x1f]/.test(id)||
    !r.target?.projectPath||!r.target.sequenceId||!r.aepPath||!row.imported?.id||!row.placement?.nodeId||
    !row.afterEffects?.compId||!row.afterEffects.projectPath||!jobs.equal(row.afterEffects.projectPath,r.aepPath)||
    !s.timelineRevision||!row.premiere?.revision||row.premiere.revision===s.timelineRevision||
    ![row.premiere.prFile,row.aepFile].every(x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x)))return false;
 // Match Python fingerprint(operationId), including escaped UTF-16 code units.
 const encoded=JSON.stringify(id).replace(/[\x7f-\uffff]/g,c=>'\\u'+c.charCodeAt(0).toString(16).padStart(4,'0'));
 if(crypto.createHash('sha256').update(encoded).digest('hex')!==folder)return false;
 const expected={target:r.target,kind:'project-item',itemId:row.imported.id,revision:s.timelineRevision,
  operationId:id+'-place',start:s.selectionStart,duration:s.selectionDuration,videoTrack:s.videoTrack};
 if(s.replacement)Object.assign(expected,{replacementNodeId:s.replacement.source?.nodeId,
  carryPicture:!!s.replacement.picture,replacementPreviewRevision:s.replacement.previewRevision});
 if(s.handles)Object.assign(expected,{in:s.handles.start,dynamicLinkWorkArea:s.handles});
 return require('node:util').isDeepStrictEqual(p,expected);
}
// Dynamic Link has a separate journal. It records stage, not status. The marker
// is a persistent file even after a clean exit. The Python caller checks and
// holds the same kernel byte-range lock as dynamic-link.py during dispatch.
function transferLocks(views,roots=retirementRoots(views),box=jobs.toolbox){
 const projects=Object.values(views).flatMap(v=>v.documents.map(d=>d.projectPath));
 const dirs=roots.map(root=>jobs.runtime(root,'dl'));
 dirs.push(jobs.safe(box,'The bridge','Me','runtime','transfers'));
 const locks=[];
 for(const folder of dirs){
  if(!fs.lstatSync(folder,{throwIfNoEntry:false}))continue;
  for(const item of fs.readdirSync(folder,{withFileTypes:true})){
   requireState(!item.isSymbolicLink(),'UNVERIFIED_TRANSFER_PATH');
   if(!item.isDirectory())continue;
   requireState(/^[a-f0-9]{64}$/.test(item.name),'UNVERIFIED_TRANSFER_PATH');
   const file=jobs.safe(folder,item.name,'receipt.json'),lock=jobs.safe(folder,item.name,'receipt.lock');
   const info=fs.lstatSync(file,{throwIfNoEntry:false}),owner=fs.lstatSync(lock,{throwIfNoEntry:false});
   if(owner){
    requireState(owner.isFile()&&owner.nlink===1,'UNVERIFIED_TRANSFER_PATH');
    locks.push(lock);
   }
   // A worker acquires the lock before creating its first receipt. A crashed
   // worker may leave just the unlocked marker without having made any edit.
   if(!info)continue;
   requireState(info.isFile()&&info.nlink===1,'UNVERIFIED_TRANSFER_PATH');
   const row=JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,''));
   if(row.stage==='groups_verified'&&!row.pinned&&!row.pending)continue;
   if(owner&&verifiedPlacement(row,item.name))continue;
   const req=row.snapshot?.request, files=[req?.target?.projectPath,req?.aepPath];
   // Historical unfinished work stays recoverable and only blocks the two
   // affected projects. An unreadable identity cannot be safely disambiguated.
   requireState(owner&&typeof row.stage==='string'&&row.stage&&
    files.every(p=>typeof p==='string'&&path.isAbsolute(p)&&!projects.some(open=>jobs.equal(open,p))),
    'DYNAMIC_LINK_UNRESOLVED');
  }
 }
 return locks.sort();
}
// A historical launch receipt remains uncertain for audit. A dead launcher and
// a dead host, with an empty launch target, cannot own any current render.
function endedLaunch(row,live,absent=pid=>{
 try{process.kill(pid,0);return false}catch(e){return e.code==='ESRCH'}
}){
 const c=row.current,host=row.lastReceipt;
 const name=/^(pr|ae|me)\.host\.launch$/.exec(c?.action||'')?.[1];
 return !!(name&&row.status==='uncertain'&&row.phase==='apply'&&row.count===0&&row.stepCount===1&&
   c.id===row.operationId&&c.target&&Object.keys(c.target).length===0&&row.apps?.length===1&&row.apps[0]===name&&
   host?.hooksReleased===true&&row.code==='HOST_READINESS_UNVERIFIED'&&host.connected===false&&
   Number.isSafeInteger(row.ownerPid)&&row.ownerPid>0&&Number.isSafeInteger(host.pid)&&host.pid>0&&
   live?.[name]?.pid!==host.pid&&absent(row.ownerPid)&&absent(host.pid));
}
function dependencyCheck(live={},roots=jobs.roots()){
 const registry=journal();
 const check=registry.list({action:'audit-applying',limit:64});
 requireState(check.status==='success'&&check.nextOffset===null,'OPERATION_IN_PROGRESS');
 for(const item of check.items){
  let ended=false;
  try{if(item.operationId&&item.status==='uncertain')ended=endedLaunch(registry.get({id:item.operationId,phase:item.phase}),live)}catch{}
  requireState(ended,'OPERATION_IN_PROGRESS');
 }
 for(const root of roots){
  for(const app of ['me','pr','ae'])checkFolder(jobs.runtime(root,app,'operations'));
  checkFolder(jobs.runtime(root,'shared'));
  checkFolder(jobs.runtime(root,'me','local-hevc'));
 }
 for(const app of ['Me','Pr','Ae'])checkFolder(path.join(jobs.toolbox,'The bridge',app,'runtime','operations'));
}
function validateEditor(app,live,st,s,save,authorize=policy.allowed){
 const owner=s?.owner;
 requireState(owner&&owner.pid===live.pid&&owner.startedAtMs===live.startedAtMs&&owner.build===live.build&&
  s.id&&st.sessionId===s.id&&st.editorPid===live.pid&&st.editorStartedAtMs===live.startedAtMs&&st.editorBuild===live.build,
  'EDITOR_IDENTITY_MISMATCH');
 requireState(st.connected===true&&!st.operation&&!['busy','requiresReview','hostUnavailable'].includes(st.readiness),'EDITOR_NOT_READY');
 const result={id:s.id,app,documents:[],documentInstance:st.documentInstance,revision:st.revision};
 if(app==='pr'){
  const docs=st.openProjects;
  requireState(Array.isArray(docs),'PROJECT_COUNT_UNVERIFIED');
  requireState(st.production===false&&docs.length<=1,'MULTIPLE_OPEN_PROJECTS_OR_PRODUCTION_ACTIVE');
  if(docs.length===0){
   requireState(st.workspace==='empty'&&st.readiness==='NO_PROJECT'&&st.projectPath===null&&st.dirty!==true,'HOME_NOT_VERIFIED');
   return result;
  }
  requireState(save,'CLOSE_OPEN_PROJECTS_BEFORE_RETIRE');
  requireState(['activeSequence','projectWithoutSequence'].includes(st.workspace)&&st.projectPath&&st.documentId,'PR_UNSAVED_OR_NO_ACTIVE_DOCUMENT');
  for(const d of docs){
   requireState(d.documentId&&d.projectPath,'UNTITLED_PROJECT');
   result.documents.push({projectPath:authorize(d.projectPath,'edit'),documentId:d.documentId});
  }
  requireState(new Set(docs.map(d=>d.documentId)).size===docs.length&&
   docs.some(d=>d.documentId===st.documentId&&jobs.equal(d.projectPath,st.projectPath)),'PROJECT_IDENTITY_UNKNOWN');
  result.active=st.documentId;
 }else{
  requireState(st.documentInstance&&st.revision!=null,'PROJECT_IDENTITY_UNKNOWN');
  requireState(st.renderQueueState!=='busy','AE_RENDER_QUEUE_BUSY');
  requireState(st.renderQueueState==='idle'&&Number.isSafeInteger(st.renderQueueItems)&&st.renderQueueItems>=0,
   'AE_RENDER_QUEUE_UNKNOWN');
  if(!st.projectPath){
   requireState(st.readiness==='emptyProject'&&st.items===0&&st.renderQueueItems===0&&st.dirty===false,'EMPTY_AE_PROJECT_REQUIRED');
  }else{
   requireState(save&&st.readiness==='projectOpen','CLOSE_OPEN_PROJECTS_BEFORE_RETIRE');
   result.documents.push({projectPath:authorize(st.projectPath,'edit'),documentInstance:st.documentInstance,revision:st.revision});
  }
 }
 return result;
}
async function editor(app,live,save){
 const s=io.session(app);
 const st=await io.state(app);
 if(app==='pr'){
  const h=await io.request(app,'/health',undefined,s.id,4000);
  requireState(h.status==='success'&&h.uxpReady===true&&!h.uxpBusy&&!h.dispatch?.busy&&!h.dispatch?.fault&&!h.dispatch?.hostIssue,'HOST_BUSY');
 }
 return validateEditor(app,live,st,s,save);
}
async function retireEditor(view,operationId){
 const {app,id}=view,s=io.session(app);
 requireState(s.id===id&&s.owner&&!view.documents.length,'STALE_SESSION');
 const confirm=crypto.randomBytes(24).toString('hex'),issued=Date.now();
 const proof=app==='pr'?{pid:s.pid,ownerPid:s.owner.pid,startedAt:s.owner.startedAtMs,build:s.owner.build,session:s.id,confirm,issued}:
   {adapter:s.pid,session:s.sessionId,confirm,issued,pid:s.owner.pid,startedAt:s.owner.startedAtMs};
 const file=path.join(io.user,app==='pr'?'Pr':'Ae','retire-empty-test.json');
 atomic(file,proof);
 try{
  const r=await io.request(app,app==='pr'?'/test-project':'/retire-empty-test',
    app==='pr'?{action:'retire-empty',confirm}:{confirm},id,12000);
  if(r?.status!=='pending'||r.action!=='retire-empty')return {status:'pending',code:'CLOSE_RESPONSE_UNVERIFIED',operationId};
  return {status:'pending',ticketAccepted:true,operationId};
 }catch(e){
  if(e.message==='TRANSPORT_LOST_AFTER_SEND')return {status:'pending',code:e.message,operationId};
  throw e;
 }finally{
  try{if(fs.readFileSync(file,'utf8')===JSON.stringify(proof))fs.unlinkSync(file)}catch{}
 }
}
async function saveClose(view,operationId='retire-'+crypto.randomUUID()){
 const doc=view.app==='ae'?view.documents[0]:view.documents.find(d=>d.documentId===view.active);
 requireState(doc,'SAVE_TARGET_CHANGED');
 const target={sessionId:view.id,projectPath:doc.projectPath};
 if(view.app==='pr')target.documentId=doc.documentId;
 else {target.expectedRevision=doc.revision;target.documentInstance=doc.documentInstance}
 // Native close already verifies the save via persistence/receipts before closing.
 let result;
 try{
  result=await require('./bridge-client.cjs').invoke('execute',{
   action:view.app+'.project.close',operationId,phase:'apply',target,input:{}
  });
 }catch(e){return {status:'pending',code:checkError(e),operationId}}
 if(result?.status!=='success'){
  const code=result?.code||'SAVE_CLOSE_UNVERIFIED';
  // A native guard can reject closure after saving. Keep that operation
  // available for reconciliation even if its host returned an error.
  const refused=['STALE_SESSION','HOST_UNREACHABLE'].includes(code);
  return {status:refused&&result?.status==='error'?'blocked':'pending',code,operationId};
 }
 return {status:'success',operationId};
}
module.exports={sampledHost,endedLaunch,validateEditor,dependencyCheck,checkFolder,transferLocks,retireEditor,saveClose,editor};

async function inspectRetirement(request){
 if(request.live.me)dependencyCheck(request.live);
 const {live,save,paths,manual}=request, views={};
 if(live.me){
  if(!live.pr)throw Error('AME_LIVE_STATUS_REQUIRES_PREMIERE');
  let response;
  try{
   const s=io.session('pr');
   requireState(s.owner.pid===live.pr.pid&&s.owner.startedAtMs===live.pr.startedAtMs&&s.owner.build===live.pr.build,'EDITOR_IDENTITY_MISMATCH');
   response=await io.request('pr','/media-encoder',{action:'encoder-status'},s.id,8000);
  }catch{throw Error('AME_LIVE_STATUS_UNAVAILABLE')}
  requireState(response?.status==='success'&&response.ok===true&&response.sessionId,'AME_LIVE_STATUS_UNAVAILABLE');
  requireState(typeof response.batchRunning==='boolean'&&Number.isSafeInteger(response.activeSkJobs),'AME_LIVE_STATUS_UNAVAILABLE');
  requireState(response.batchStatus==='stopped'&&response.batchRunning===false&&response.activeSkJobs===0,'AME_ENCODING_IN_PROGRESS');
  // An idle batch can contain a waiting row from another submitter or a watch
  // folder. Neither the persisted XML nor a job-specific callback proves absence.
  throw Error('AME_QUEUE_COMPLETENESS_UNPROVEN');
 }
 for(const app of ['ae','pr']){
  if(!live[app])continue;
  const view=views[app]=await editor(app,live[app],save);
  for(const doc of view.documents){
   requireState(manual||paths.some(file=>jobs.equal(policy.allowed(file,'edit'),doc.projectPath)),'RETIRE_PROJECT_NOT_AUTHORIZED');
  }
 }
 const roots=retirementRoots(views);
 dependencyCheck(live,roots);
 return {views,locks:transferLocks(views,roots)};
}
async function preflight(request){
 return (await inspectRetirement(request)).views;
}
async function main(req){
 const {views,locks}=await inspectRetirement(req);
 if(req.action==='inspect')return {status:'success',views,locks};
 const view=views[req.app];
 requireState(view&&JSON.stringify(views)===JSON.stringify(req.expected),'RETIRE_SESSION_CHANGED');
 requireState(/^retire-[a-f0-9]{32}$/.test(req.operationId),'INVALID_RETIREMENT_OPERATION');
 requireState(JSON.stringify(locks)===JSON.stringify(req.locks),'DYNAMIC_LINK_CHANGED');
 if(req.action==='save-close'&&req.save&&view.documents.length===1)return saveClose(view,req.operationId);
 if(req.action==='retire'&&!view.documents.length)return retireEditor(view,req.operationId);
 throw Error('INVALID_RETIREMENT_REQUEST');
}
if(require.main===module){
 const input=fs.readFileSync(0,'utf8');
 Promise.resolve().then(()=>main(JSON.parse(input))).catch(e=>({status:'blocked',code:checkError(e)}))
  .then(v=>console.log(JSON.stringify(v))).finally(()=>io.close());
}
module.exports.preflight=preflight;
module.exports.main=main;
