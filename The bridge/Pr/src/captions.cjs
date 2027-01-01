'use strict';
const fs=require('fs'),path=require('path'),{target}=require('./editing.cjs'),{hash,atomic,read}=require('./store.cjs');
const {verify,digest}=require('./caption-review.cjs');
function checkFiles(p){
 if(!p.reviewPath||typeof p.reviewPath!=='string')throw Error('CAPTION_USER_APPROVAL_REQUIRED');
 const bytes=fs.readFileSync(p.sourcePath);
 if(bytes.length>1024*1024||!bytes.toString('utf8').includes('-->'))throw Error('INVALID_SRT');
 const contentHash=digest(bytes),reviewHash=digest(fs.readFileSync(p.reviewPath));
 const review=verify(p.sourcePath,p.reviewPath,{target:p.target,revision:p.revision});
 return {contentHash,reviewHash,review};
}
async function execute(store,host,p){
 let release,file;
 try{
  target(p);
  if(!p.operationId||typeof p.operationId!=='string'||typeof p.revision!=='string'||
    !path.isAbsolute(p.sourcePath)||path.extname(p.sourcePath).toLowerCase()!=='.srt')throw Error('INVALID_CAPTIONS');
  const checked=checkFiles(p);
  release=store.lock();
  file=store.journal(p.target,p.operationId);
  const fingerprint=hash({request:p,...checked}),old=read(file);
  if(old){
   if(old.fingerprint!==fingerprint)throw Error('OPERATION_CONFLICT');
   throw Error('CAPTION_ALREADY_DISPATCHED_REVIEW_REQUIRED');
  }
  const t=await host('timeline',{target:p.target});
  if(!t.ok||hash(t.baseline)!==p.revision)throw Error('STALE_TIMELINE');
  if(hash(checkFiles(p))!==hash(checked))throw Error('CAPTION_REVIEW_CHANGED');
  const claim={kind:'captions',status:'applying',fingerprint,request:p,contentHash:checked.contentHash,reviewHash:checked.reviewHash,review:checked.review};
  if(store.useJobPaths){
   const tree=await host('projectTree',{projectPath:p.target.projectPath,documentId:p.target.documentId});
   if(!tree?.ok||tree.project?.dirty===true)throw Error('SAVE_PROJECT_BEFORE_CAPTIONS');
   claim.checkpointId=store.checkpoint?.(p.target.projectPath,p.operationId,tree)?.checkpointId;
  }
  atomic(file,claim);
  const r=await host('captionImport',p);
  if(!r.ok)throw Error(r.code);
  claim.stage='appliedInMemory';claim.result=r;atomic(file,claim);
  const saved=await host('save',{target:p.target,operationId:p.operationId});
  if(!saved?.ok||store.useJobPaths&&!saved.saveEvidence)throw Error(saved?.code||'CAPTION_SAVE_UNVERIFIED');
  claim.saveEvidence=saved.saveEvidence||null;
  claim.stage='saved';atomic(file,claim);
  const after=await host('timeline',{target:p.target});
  if(!after?.ok||hash(after.baseline)!==p.revision)throw Error('CAPTION_MEDIA_CHANGED');
  atomic(file,{...claim,status:'complete',stage:'savedVerified'});
  let report;
  try{report=store.report(p.target,p.operationId,{kind:'captions',result:r,review:checked.review});}
  catch(e){report={warning:'CAPTION_REPORT_UNAVAILABLE'};}
  return {status:'success',operationId:p.operationId,...r,saved:true,verified:true,saveEvidence:claim.saveEvidence,review:checked.review,...report};
 }catch(e){
  return {status:'error',code:e.message,details:e.details,issuePath:store.error(e.message,e.message,{journalPath:file})};
 }finally{if(release)release();}
}
module.exports={execute};
