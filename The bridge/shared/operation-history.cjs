'use strict';
// No native undo-stack entry is assumed to be ours. Restore either saved version
// of exactly one acknowledged SK operation into a new sibling project.
const fs=require('fs'),path=require('path');
const {hash,read}=require('../Pr/src/store.cjs');
const jobs=require('./workspace.cjs'),policy=require('./policy.cjs');
const supported=new Set(['undo','redo','checkpoint-restore']);
function eligible(d) {
 return ['pr','ae'].includes(d.app)&&d.access==='edit'&&
  !['history','host','export','queue','render'].includes(d.topic)&&
  !['create','open','close','save-as','focus-project','open-library','create-preset','save-chain','set-proxy','probeRenderTemplates','activate'].includes(d.verb);
}
function checkPlan(defs,target){
 if(!target.projectPath||!target.sessionId||!defs.some(eligible)||new Set(defs.map(d=>d.app)).size!==1||
   defs.some(d=>d.access!=='read'&&!eligible(d)))throw Error('HISTORY_REQUIRES_SAVED_PROJECT_EDITS');
 // An AE property write usually remains in memory. Require the save explicitly.
 if(defs[0].app==='ae'&&defs.findLast(d=>d.access==='edit')?.action!=='ae.project.save')
  throw Error('HISTORY_REQUIRES_FINAL_AE_SAVE');
}
async function signature(file,app){
 if(!fs.lstatSync(file).isFile())throw Error('CHECKPOINT_CHANGED');
 return app==='pr'?require('../Pr/src/persistence.cjs').snapshot(file):require('../Ae/src/history.cjs').signature(file);
}
function checkpointPaths(app,project,id) {
 const ext=app==='pr'?'.prproj':'.aep';
 if(path.extname(project).toLowerCase()!==ext||!(app==='pr'?/^\d{13}-[a-f0-9]{16}$/:/^\d{13}-ae-[a-f0-9]{16}$/).test(id))
  throw Error('INVALID_CHECKPOINT_ID');
 const root=jobs.job(project,{requireGrant:true});
 return {src:jobs.safe(root,'SK Checkpoints',id+ext),meta:jobs.safe(root,'SK Checkpoints',id+'.meta.json'),ext};
}
async function inspect(h,key) {
 const ref=h[key];
 if(!ref?.checkpointId)throw Error('HISTORY_CHECKPOINT_MISSING');
 const paths=checkpointPaths(h.app,h.projectPath,ref.checkpointId);
 const meta=read(paths.meta);
 if(!meta||meta.checkpointId!==ref.checkpointId||meta.operationId!==ref.id||
    !jobs.equal(h.projectPath,meta.projectPath)||meta.dirty===true||!meta.disk?.sha256||
    ref.sha256&&meta.disk.sha256!==ref.sha256||meta.disk.sha256!==(await signature(paths.src,h.app)).sha256)
   throw Error('CHECKPOINT_CHANGED');
 return {...paths,sha256:meta.disk.sha256};
}
async function capture(io,row,target,app,key){
 const project=policy.allowed(target.projectPath,'edit');
 const h=row.history??={app,projectPath:project};
 if(h.app!==app||!jobs.equal(h.projectPath,project))throw Error('HISTORY_TARGET_CHANGED');
 if(h[key]){await inspect(h,key);return;}
 const live=await io.state(app);
 if(!live?.connected||live.sessionId!==target.sessionId||!live.projectPath||!jobs.equal(project,live.projectPath)||
    target.documentId&&live.documentId!==target.documentId)throw Error('HISTORY_TARGET_CHANGED');
 if(live.dirty===true||app==='ae'&&live.dirty!==false)throw Error('SAVE_BEFORE_CHECKPOINT');
 if(app==='ae'&&target.expectedRevision!=null&&live.revision!==target.expectedRevision)throw Error('PROJECT_REVISION_MISMATCH');
 const id='history-'+hash([row.operationId,row.fingerprint,key]).slice(0,36);
 const payload={action:'create',projectPath:project,operationId:id};
 if(app==='pr'&&live.documentId)payload.documentId=live.documentId;
 if(app==='ae'&&live.revision!=null)payload.expectedRevision=live.revision;
 const receipt=await io.request(app,'/history',payload,target.sessionId);
 if(receipt?.status!=='success'||!receipt.checkpointId)throw Error(receipt?.code||'HISTORY_CAPTURE_FAILED');
 const ref={id,checkpointId:receipt.checkpointId};
 const {sha256}=await inspect({...h,[key]:ref},key);
 if((await signature(project,app)).sha256!==sha256)throw Error('PROJECT_DISK_CHANGED');
 if(key==='after'){
  const last=row.steps.findLast(s=>s.savedRevision);
  if(last&&last.savedRevision!==sha256)throw Error('PROJECT_DISK_CHANGED');
 }
 h[key]={...ref,sha256};
}
function status(row){
 const h=row.history;
 if(!h)return undefined;
 return {before:h.before?.checkpointId,after:h.after?.checkpointId,code:h.code,
  nativeUndo:false,nativeBlockReason:'UNDO_STACK_OWNERSHIP_UNVERIFIED',
  mode:'separate-file',changed:!!(h.before&&h.after&&h.before.sha256!==h.after.sha256)};
}
async function restore(row,p) {
 const h=row.history;
 if(!p.projectPath||!h?.before||row.phase!=='apply'||!supported.has(p.action)||p.id!==row.operationId||
    !jobs.equal(h.projectPath,p.projectPath)||!['pr','ae'].includes(h.app))throw Error('NO_CAPTURED_HISTORY');
 const project=policy.allowed(p.projectPath,'edit');
 const role=p.action==='redo'?'after':'before';
 const pair=status(row);
 if(p.action!=='checkpoint-restore'&&(row.status!=='success'||!row.progress?.edits||!pair.changed))throw Error('HISTORY_PAIR_UNVERIFIED');
 const selected=h[role];
 if(!selected||selected.id!=='history-'+hash([row.operationId,row.fingerprint,role]).slice(0,36))throw Error('HISTORY_WRONG_OWNER');
 const {src,sha256,ext}=await inspect(h,role);
 const current=(await signature(project,h.app)).sha256;
 const plan=hash([row.fingerprint,project,p.action,selected.checkpointId,sha256,current]);
 const out=jobs.safe(path.dirname(project),path.basename(project,ext)+'.sk-'+p.action+'-'+plan.slice(0,16)+ext);
 const response={status:'success',operationId:p.id,action:p.action,checkpointId:selected.checkpointId,plan,
  restoredPath:out,opened:false,originalChanged:false,nativeUndo:false,projectAdvanced:current!==h.after?.sha256,
  changes:row.progress,mode:'separate-file',nativeBlockReason:'UNDO_STACK_OWNERSHIP_UNVERIFIED',
  beforeSha256:h.before.sha256,afterSha256:h.after?.sha256,currentSha256:current,restoredSha256:sha256};
 if(!p.confirm)return {...response,preview:true,dispatched:false};
 if(p.confirm!==plan)throw Error('HISTORY_CONFIRMATION_CHANGED');
 if(!jobs.equal(policy.allowed(out,'edit',true),out))throw Error('UNSAFE_HISTORY_PATH');
 let replayed=false;
 try{fs.copyFileSync(src,out,fs.constants.COPYFILE_EXCL);}
 catch(e){if(e.code!=='EEXIST')throw e;replayed=true;}
 if((await signature(out,h.app)).sha256!==sha256||(await signature(src,h.app)).sha256!==sha256)
  throw Error('CHECKPOINT_COPY_UNVERIFIED');
 return {...response,verified:true,replayed};
}
module.exports={eligible,supported,checkPlan,capture,status,restore};
