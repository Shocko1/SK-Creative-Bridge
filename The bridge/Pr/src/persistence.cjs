'use strict';
const {createHash}=require('crypto'),fs=require('fs'),path=require('path'),zlib=require('zlib');
const {hash}=require('./store.cjs');

function snapshot(filename,allowMissing=false){
 if(allowMissing&&!fs.existsSync(filename))return null;
 const st=fs.statSync(filename);
 if(!st.isFile()||!st.size||st.size>512*1024*1024)throw Error('PROJECT_DISK_UNVERIFIED');
 const bytes=fs.readFileSync(filename);
 const xml=bytes[0]===31&&bytes[1]===139?zlib.gunzipSync(bytes,{maxOutputLength:512*1024*1024}):bytes;
 if(!/<PremiereData(?:\s|>)/.test(xml.subarray(0,4096).toString('utf8'))||
    !/<\/PremiereData>\s*$/.test(xml.subarray(-1024).toString('utf8')))throw Error('PROJECT_FORMAT_UNVERIFIED');
 return {size:st.size,mtimeMs:st.mtimeMs,sha256:createHash('sha256').update(bytes).digest('hex'),
  revision:createHash('sha256').update(xml).digest('hex')};
}
function same(a,b){return typeof a==='string'&&typeof b==='string'&&path.resolve(a).toLowerCase()===path.resolve(b).toLowerCase();}
const normalizedId=value=>String(value||'').replace(/[{}]/g,'').toLowerCase();
// Capture a project-specific proof only when requested for a cross-app handoff.
// Routine saves and status calls do not walk the timeline or wake UXP.
function guard(host,uxp){
 let proof=null,tracked=null;
 const marker=async(projectPath,documentId)=>{
  const row=await uxp.call('library',{action:'saved-boundary',projectPath,projectGuid:normalizedId(documentId)});
  if(!row?.instance||!Number.isSafeInteger(row.epoch)||!row.sequenceId||!row.documentId||
    normalizedId(row.documentId)!==normalizedId(documentId))throw Error('SAVE_REVISION_UNAVAILABLE');
  return row;
 };
 // Premiere dispatches queued DIRTY notifications after placing a linked clip.
 // Drain them BEFORE the one requested save. Never bless a newer epoch after a save.
 const settleBeforeCommit=async(projectPath,documentId)=>{
  let last=await marker(projectPath,documentId);
  for(let i=0;i<4;i++){
   await new Promise(resolve=>setTimeout(resolve,420));
   const current=await marker(projectPath,documentId);
   if(current.instance!==last.instance||current.sequenceId!==last.sequenceId)throw Error('SAVE_TARGET_CHANGED');
   if(current.epoch===last.epoch)return;
   last=current;
  }
  throw Error('PROJECT_STILL_CHANGING');
 };
 const capture=async(projectPath,documentId,tree,disk,initial)=>{
  const first=initial||await marker(projectPath,documentId);
  if(!tree?.ok||!same(tree.project?.projectPath,projectPath)||tree.project?.dirty===true||
    tree.project.documentId!==documentId||normalizedId(tree.project.activeSequenceId)!==normalizedId(first.sequenceId))
   throw Error('SAVE_TARGET_CHANGED');
  const live=await host('timeline',{target:{projectPath,sequenceId:tree.project.activeSequenceId},skPage:true,limit:1});
  if(!live?.ok||typeof live.baseline!=='string')throw Error('SAVE_TIMELINE_UNAVAILABLE');
  const stamp=await marker(projectPath,documentId);
  if(hash(stamp)!==hash(first))throw Error('PROJECT_CHANGED_DURING_PROOF');
  return {documentId,projectPath,stamp,tree:hash(tree.items),disk:disk.sha256,timeline:hash(live.baseline)};
 };
 const verify=async()=>{
  const state=await host('state',{});
  const pr=state?.project,existing=proof;
  if(!pr||pr.dirty!==null)return state;
  pr.savedRevisionVerified=false;
  if(!existing||!same(pr.path,existing.projectPath)||pr.documentId!==existing.documentId||
    normalizedId(state.activeSequence?.sequenceID)!==normalizedId(existing.stamp.sequenceId))return state;
  try{
   const markerNow=await marker(pr.path,pr.documentId);
   if(hash(markerNow)!==hash(existing.stamp))throw Error('PROJECT_SESSION_CHANGED');
   const tree=await host('projectTree',{projectPath:pr.path,documentId:pr.documentId});
   const live=await capture(pr.path,pr.documentId,tree,snapshot(pr.path),markerNow);
   if(proof!==existing||hash(live)!==hash(existing))throw Error('PROJECT_CHANGED_SINCE_SAVE');
   pr.savedRevisionVerified=true;
   pr.savedFileSha256=live.disk;
  }catch(e){
   pr.savedRevisionIssue=e.code||e.message;
  }
  return state;
 };
 return async (action,p)=>{
  if(action==='verifiedState')return verify();
  const life=action==='projectLifecycle';
  if(action!=='save'&&!(life&&['save','create','close'].includes(p.action)))return host(action,p);
  const target=life?p:p.target,projectPath=target.projectPath,create=life&&p.action==='create';
  let before,after;
  try{
   const state=create?null:await host('projectTree',target);
   if(!create&&(!state?.ok||!same(state.project?.projectPath,projectPath)||!state.project?.documentId))
    return {ok:false,code:state?.code||'PROJECT_TARGET_MISMATCH'};
   before=snapshot(projectPath,create);
   if(create&&before)return {ok:false,code:'PROJECT_ALREADY_EXISTS'};
   const documentId=state?.project.documentId||target.documentId;
   const requested=(life?p.action==='save':action==='save')&&p.captureRevision===true;
   if(requested)tracked={projectPath,documentId};
   const watching=uxp&&tracked&&same(projectPath,tracked.projectPath)&&tracked.documentId===documentId&&(!life||p.action==='save');
   proof=null;
   if(life&&p.action==='close')tracked=null;
   if(watching)try{await settleBeforeCommit(projectPath,documentId)}catch(e){
    if(requested||['SAVE_TARGET_CHANGED','PROJECT_STILL_CHANGING'].includes(e.message))return {ok:false,code:e.code||e.message}
   }
   const result=await host(action,life?{...p,documentId,action:create?'create':'save'}:{...p,target:{...target,documentId}});
   if(!result?.ok)return result;
   let initial=null;
   if(watching)try{initial=await marker(projectPath,documentId)}catch{}
   after=snapshot(projectPath);
   const verify=await host('projectTree',{projectPath,documentId:result.documentId});
   if((result.saveResult!==0&&!(result.saveResult===true&&result.booleanRoute===true))||!same(result.projectPath,projectPath)||!result.documentId||
      !verify?.ok||!same(verify.project?.projectPath,projectPath)||verify.project.documentId!==result.documentId||
      (documentId&&result.documentId!==documentId)||result.dirty===true||verify.project.dirty===true||
      (state&&hash(state.items)!==hash(verify.items))||
      (before?.revision===after.revision&&(state?.project.dirty===true||(!life||p.operationId)&&!p.noChange))){
    const reason={returnCode:result.saveResult,path:same(result.projectPath,projectPath),doc:!!result.documentId,verify:!!verify?.ok,dirty:result.dirty,verifyDirty:verify.project?.dirty,treeMatch:!state||hash(state.items)===hash(verify.items),diskChanged:before?.revision!==after.revision};
    return {ok:false,code:'SAVE_UNVERIFIED',diagnostics:reason};
   }
   const evidence={before,after,hostReturn:result.saveResult,beforeDirty:state?.project.dirty??null,dirty:verify.project.dirty??null,
    treeRevision:hash(verify.items),documentId:result.documentId,reopened:false};
   if(watching&&initial){
    try{proof=await capture(projectPath,result.documentId,verify,after,initial);evidence.revisionCaptured=true}
    catch(e){evidence.revisionIssue=e.code||e.message}
   }
   if(life&&p.action==='close'){
    const last=verify.project.projectCount===1&&uxp?.canCloseLast?.(projectPath);
    evidence.projectsBeforeClose=verify.project.projectCount;
    evidence.closeAdapter=last?'UXP.Project.close':'CEP.closeDocument';
    let closed;
    if(last){
     try{
      closed=await uxp.call('library',{action:'close-saved',projectPath,projectGuid:normalizedId(result.documentId)});
      if(!closed?.ok||!closed.closed||normalizedId(closed.documentId)!==normalizedId(result.documentId)||
         closed.after?.home!==true||closed.after.unsavedDocument!==false||closed.after.projectPath!==null)
        throw Error('CLOSE_READBACK_REQUIRED');
     }catch(e){
      // Never send a second close. A lost reply is not evidence that the document is open.
      return {ok:false,code:'HOST_REPLY_UNCERTAIN',diagnostics:{reason:e.code||e.message,saveEvidence:evidence}};
     }
    }else closed=await host('projectCloseSaved',{projectPath,documentId:result.documentId});
    if(!closed?.ok||!closed.closed)return closed;
    result.closed=true;
    evidence.afterClose=snapshot(projectPath);
    if(evidence.afterClose.sha256!==after.sha256){
     return {ok:false,closed:true,code:'PROJECT_CHANGED_DURING_CLOSE',saveEvidence:evidence};
    }
   }
   return {...result,saveEvidence:evidence};
  }catch(e){return {ok:false,code:'SAVE_UNVERIFIED',diagnostics:{before,after,reason:e.code||e.message}};}
 };
}
module.exports={snapshot,guard};
