'use strict';
const {atomic,read,hash}=require('./store.cjs'),{target}=require('./editing.cjs');
function validate(p){if(!p||!['catalog','inspect','parameters','add','remove','set'].includes(p.action))throw Error('INVALID_EFFECT_ACTION');if(p.action==='catalog'){if(!['video','audio'].includes(p.mediaType)||typeof p.query!=='string'||!p.query||p.query.length>200)throw Error('FILTER_REQUIRED');for(const k of ['offset','limit'])if(p[k]!==undefined&&(!Number.isInteger(p[k])||p[k]<0||(k==='limit'&&(p[k]<1||p[k]>100))))throw Error('INVALID_PAGE');return p;}target(p);if(!p.clip||!['video','audio'].includes(p.clip.type)||!Number.isInteger(p.clip.track)||p.clip.track<0||!Number.isInteger(p.clip.index)||p.clip.index<0||!p.clip.expected||typeof p.clip.expected.sourcePath!=='string'||!['start','end','inPoint','outPoint'].every(k=>Number.isFinite(p.clip.expected[k])))throw Error('INVALID_CLIP_SELECTOR');if(['add','remove','set'].includes(p.action)&&(typeof p.operationId!=='string'||!p.operationId||p.operationId.length>200))throw Error('INVALID_OPERATION');return p;}
async function execute(store,transport,p,host){let release,file;try{validate(p);if(!transport.ready())throw Error('UXP_PANEL_NOT_CONNECTED');release=store.lock();if(['catalog','inspect','parameters'].includes(p.action))return {status:'success',...await transport.call('effects',p)};file=store.journal(p.target,p.operationId);const fingerprint=hash(p),old=read(file);let receipt,replayed=false,saveEvidence=old?.saveEvidence;if(old){if(old.kind!=='effects'||old.fingerprint!==fingerprint)throw Error('OPERATION_CONFLICT');if(old.status!=='complete')throw Error('RECOVERY_REQUIRED');await transport.call('verify-effects',{request:p,receipt:old.receipt});receipt=old.receipt;replayed=true;}else{const journal={kind:'effects',status:'applying',fingerprint,request:p};const deferred=!!host&&['0.5.9','0.5.10'].includes(transport.heartbeat?.()?.workerVersion);
 if(host&&store.useJobPaths){
  const tree=await host('projectTree',{projectPath:p.target.projectPath,documentId:p.target.documentId});
  if(!tree?.ok||tree.project?.dirty===true)throw Error('SAVE_PROJECT_BEFORE_EFFECT_EDIT');
  journal.checkpointId=store.checkpoint?.(p.target.projectPath,p.operationId,tree)?.checkpointId;
 }
 atomic(file,journal);receipt=await transport.call('effects',{...p,deferHostSave:deferred});journal.receipt=receipt;
 if(host){
  journal.stage=deferred?'appliedInMemory':'workerSaved';atomic(file,journal);
  const save=await host('save',{target:p.target,operationId:p.operationId,noChange:!deferred});
  if(!save?.ok||store.useJobPaths&&!save.saveEvidence)throw Error(save?.code||'EFFECT_SAVE_UNVERIFIED');
  saveEvidence=journal.saveEvidence=save.saveEvidence||null;journal.stage='saved';atomic(file,journal);
  const check=await transport.call('verify-effects',{request:p,receipt});
  if(!check?.verified)throw Error('EFFECT_SAVE_READBACK_MISMATCH');
  journal.stage='savedVerified';
 }
 journal.status='complete';atomic(file,journal);}return {status:'success',operationId:p.operationId,verified:true,replayed,saved:!!saveEvidence,saveEvidence,...receipt,...store.report(p.target,p.operationId,{kind:'effects',request:p,receipt,replayed})};}catch(e){return {status:'error',code:e.message,issuePath:store.error(e.message,e.message,{operationId:p&&p.operationId,journalPath:file})};}finally{if(release)release();}}
module.exports={validate,execute};
