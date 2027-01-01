'use strict';

const {target}=require('./editing.cjs');
const {atomic,read,hash}=require('./store.cjs');

function validIds(ids,min,max){
 return Array.isArray(ids)&&ids.length>=min&&ids.length<=max&&
  ids.every(id=>typeof id==='string'&&id.length>0&&id.length<=200)&&new Set(ids).size===ids.length;
}

function validate(p){
 target(p);
 if(['preview-placement-links','repair-placement-links'].includes(p.action))return p;
 if(!['inspect','preview-remove','remove','preview-replace-video','refresh-dynamic-link'].includes(p.action))throw Error('INVALID_TIMELINE_ITEM_ACTION');
 if(p.action==='refresh-dynamic-link'){
  if(!validIds([p.nodeId],1,1)||typeof p.sourcePath!=='string'||!/\.aep$/i.test(p.sourcePath))throw Error('INVALID_DYNAMIC_LINK_ITEM');
  return p;
 }
 if(p.action==='preview-replace-video'){
  if(!validIds([p.replacementNodeId],1,1))throw Error('INVALID_NODE_IDS');
  return p;
 }
 if(!validIds(p.nodeIds,1,100))throw Error('INVALID_NODE_IDS');
 if(p.action==='inspect'){
  if(p.sourceOnly!==undefined&&typeof p.sourceOnly!=='boolean')throw Error('INVALID_SOURCE_ONLY');
  return p;
 }
 if(p.mode!=='leave-gap')throw Error('TIMELINE_REMOVE_REQUIRES_LEAVE_GAP');
 if(p.action==='preview-remove')return p;
 if(typeof p.operationId!=='string'||!p.operationId||p.operationId.length>200)throw Error('INVALID_OPERATION');
 if(typeof p.previewRevision!=='string'||!/^[0-9a-f]{64}$/.test(p.previewRevision))throw Error('REMOVE_PREVIEW_REQUIRED');
 if(p.preservePeerIds!==undefined&&!validIds(p.preservePeerIds,0,2000))throw Error('INVALID_PRESERVED_PEER_IDS');
 return p;
}

async function execute(store,host,p){
 let release,file;
 try{
  validate(p);
  release=store.lock();
  if(['preview-placement-links','repair-placement-links'].includes(p.action))return await repairLinks(store,host,p);
  if(p.action==='refresh-dynamic-link'){
   const result=await host('refreshDynamicLink',p);
   if(!result.ok)throw Error(result.code);
   return {status:'success',nodeId:p.nodeId,refreshRequested:true};
  }
  if(p.action==='preview-replace-video'){
   const prepared=await host('replacementSource',p);
   if(!prepared.ok)throw Error(prepared.code);
   const props=prepared.source.components?.find(c=>c.matchName==='AE.ADBE Opacity')?.properties;
   const external=props?{opacity:props[0].value,blend:props[1].value}:null;
   return {status:'success',previewRevision:hash(prepared),timelineRevision:hash(prepared.baseline),source:prepared.source.info,
    controlRevision:hash({components:prepared.source.components,peers:prepared.peers,picture:prepared.picture}),external,
    ...(prepared.picture?{picture:prepared.picture}:{}),
    linkedAudio:prepared.peers.map(peer=>peer.info)};
  }
  if(p.action==='inspect'){
   const result=await host('timelineItemsInspect',p);
   if(!result.ok)throw Error(result.code);
   if(p.sourceOnly)for(const item of result.items){
    if(item.type!=='video')continue;
    if(!Number.isFinite(item.speed)||typeof item.reversed!=='boolean'||!Array.isArray(item.components)){
     // Some CEP builds only return the basic item on the first read. Recover metadata
     // from the guarded replacement preview, including its independent timeline revision.
     const checked=await host('replacementSource',{target:p.target,replacementNodeId:item.nodeId,carryPicture:true});
     if(!checked?.ok)throw Error(checked?.code||'SOURCE_METADATA_UNAVAILABLE');
     const d=checked.source;
     if(!d||hash(checked.baseline)!==hash(result.baseline)||hash(d.info)!==hash(item))throw Error('SOURCE_CHANGED_DURING_READ');
     if(!Number.isFinite(d.speed)||![false,true,0,1].includes(d.reversed)||!Array.isArray(d.components))throw Error('SOURCE_METADATA_UNAVAILABLE');
     item.speed=d.speed;item.reversed=!!d.reversed;item.components=d.components.map(t=>t.matchName);
    }
   }
   return {status:'success',revision:hash(result.baseline),items:result.items};
  }
  if(p.action==='preview-remove'){
   const prepared=await host('timelineItemsPrepare',p);
   if(!prepared.ok)throw Error(prepared.code);
   return {status:'success',mode:p.mode,previewRevision:hash(prepared),items:prepared.items,preservePeerIds:prepared.peerIds,linkedPeers:prepared.peers};
  }
  const fingerprint=hash(p);
  file=store.journal(p.target,p.operationId);
  const old=read(file);
  if(old){
   if(old.kind!=='timeline-item-remove'||old.fingerprint!==fingerprint)throw Error('OPERATION_CONFLICT');
   if(old.status!=='complete')throw Error('RECOVERY_REQUIRED');
   const result=await host('timelineItemsVerify',{target:p.target,nodeIds:p.nodeIds,peerIds:old.peerIds});
   if(!result.ok)throw Error(result.code);
   return {status:'success',verified:true,replayed:true,operationId:p.operationId,removedCount:result.removedCount,preservedCount:result.preservedCount};
  }
  const prepared=await host('timelineItemsPrepare',p);
  if(!prepared.ok)throw Error(prepared.code);
  if(hash(prepared)!==p.previewRevision)throw Error('STALE_REMOVE_PREVIEW');
  if(hash((p.preservePeerIds||[]).slice().sort())!==hash(prepared.peerIds))throw Error('PRESERVED_PEER_IDS_MUST_MATCH_PREVIEW');
  const journal={kind:'timeline-item-remove',status:'applying',fingerprint,request:p,prepared,peerIds:prepared.peerIds};
  atomic(file,journal);
  const result=await host('timelineItemsApply',{target:p.target,nodeIds:p.nodeIds,prepared});
  if(!result.ok)throw Error(result.code);
  const saved=await host('save',{target:p.target});
  if(!saved.ok)throw Error('SAVE_FAILED');
  journal.saveEvidence=saved.saveEvidence||null;
  journal.status='complete';
  atomic(file,journal);
  return {status:'success',operationId:p.operationId,verified:true,replayed:false,removedCount:result.removedCount,preservedCount:result.preservedCount,
   ...store.report(p.target,p.operationId,{kind:journal.kind,request:p,removed:prepared.items,preserved:prepared.peers})};
 }catch(e){
  const code=e.code||e.message;
  return {status:'error',code,issuePath:store.error(code,e.message,{operationId:p&&p.operationId,journalPath:file})};
 }finally{
  if(release)release();
 }
}

// A separate, explicit command can finish the link step only. No insertion or import
// is reachable from this path. Guard against intervening edits and changed projects.
async function repairLinks(store,host,p){
 const apply=p.action==='repair-placement-links',op=p.originalOperationId;
 if(!validIds([op,p.documentId],2,2)||![p.projectSha256,p.aepSha256,p.treeRevision].every(s=>typeof s==='string'&&/^[0-9a-f]{64}$/.test(s)))
  throw Error('REPAIR_EVIDENCE_REQUIRED');
 const file=store.journal(p.target,op),rec=read(file);
 const q=rec?.request,r=rec?.prepared?.replacement;
 if(!rec||rec.kind!=='place-project-item'||q?.operationId!==op||rec.fingerprint!==hash(q)||
    hash(q.target)!==hash(p.target)||!r||hash(r)!==q.replacementPreviewRevision||hash(r.baseline)!==q.revision||
    !r.peers?.length||r.source.info.nodeId!==q.replacementNodeId)throw Error('REPAIR_RECEIPT_MISMATCH');
 if(rec.status==='complete'){
  const check=await host('projectItemPlaceVerify',{target:q.target,itemId:q.itemId,item:rec.item,replacement:r});
  if(!check?.ok)throw Error(check?.code||'REPAIR_RECEIPT_MISMATCH');
  return {status:'success',replayed:true,verified:true,item:check.item};
 }
 if(rec.status!=='applying'||rec.saveEvidence)throw Error('REPAIR_NOT_APPLICABLE');
 const key={...q.target,documentId:p.documentId};
 const check=async()=>{
  const tree=await host('projectTree',key);
  if(!tree?.ok||tree.project.documentId!==key.documentId||tree.project.activeSequenceId!==key.sequenceId||
     hash(tree.items)!==p.treeRevision||require('./persistence.cjs').snapshot(key.projectPath).sha256!==p.projectSha256)
   throw Error('REPAIR_PROJECT_CHANGED');
  const item=tree.items.find(i=>i.id===q.itemId);
  if(!item?.mediaPath||!require('path').isAbsolute(item.mediaPath)||!/\.aep$/i.test(item.mediaPath)||
     await require('../../Me/delivery.cjs').sha(item.mediaPath)!==p.aepSha256)throw Error('REPAIR_AEP_CHANGED');
  return item.mediaPath;
 };
 const aepPath=await check();
 const data={target:key,replacement:r,aepPath,itemId:q.itemId,start:q.in||0,duration:q.duration};
 const live=await host('repairLinks',data);
 if(!live?.ok)throw Error(live?.code||'REPAIR_PREVIEW_FAILED');
 const source=live.signature,previewRevision=hash({target:key,disk:p.projectSha256,aep:p.aepSha256,source,operationId:op});
 const summary={status:'success',previewRevision,canUnlink:live.canUnlink,pictureId:source.item.nodeId,
  peerIds:source.peers.map(i=>i.info.nodeId),currentLinks:[source.detail,...source.peers].map(i=>i.links)};
 if(!apply)return summary;
 if(previewRevision!==p.previewRevision)throw Error('REPAIR_REVIEW_STALE');
 if(rec.repairStage==='dispatching')throw Error('INSPECT_PREVIOUS_LINK_REPAIR');
 await check();
 rec.repairStage='dispatching';rec.repairPreview=previewRevision;atomic(file,rec);
 const done=await host('repairLinks',{...data,apply:true,guard:source});
 if(!done?.ok){rec.repairStage='reviewRequired';atomic(file,rec);throw Error(done?.code||'LINK_REPAIR_UNCERTAIN')}
 rec.item=done.item;rec.repairStage='linked';atomic(file,rec);
 const verify=async()=>{
  const v=await host('projectItemPlaceVerify',{target:key,itemId:q.itemId,item:done.item,replacement:r});
  if(!v?.ok)throw Error(v?.code||'REPAIR_POSTCONDITION_FAILED');
 };
 await verify();await check();
 const saved=await host('save',{target:key,captureRevision:true});
 if(!saved.ok||!saved.saveEvidence||saved.saveEvidence.before?.sha256!==p.projectSha256)throw Error('SAVE_FAILED');
 rec.saveEvidence=saved.saveEvidence;rec.repairStage='saved';atomic(file,rec);
 await verify();
 rec.status='complete';rec.repairStage='verified';atomic(file,rec);
 return {...summary,item:rec.item,verified:true};
}
async function placeProjectItem(store,host,p){
 let release,file;
 try{
  target(p);
  if(typeof p.itemId!=='string'||!p.itemId||p.itemId.length>200||typeof p.operationId!=='string'||!p.operationId||p.operationId.length>200||
   typeof p.revision!=='string'||!/^[0-9a-f]{64}$/.test(p.revision)||p.audioTrack!==undefined||
   !Number.isFinite(p.start)||p.start<0||!Number.isFinite(p.duration)||p.duration<=0||
   (p.in!==undefined&&(!Number.isFinite(p.in)||p.in<0))||!Number.isInteger(p.videoTrack)||p.videoTrack<0||p.videoTrack>63)throw Error('INVALID_PROJECT_ITEM_PLACE_REQUEST');
  release=store.lock();
  const fingerprint=hash(p);
  file=store.journal(p.target,p.operationId);
  const old=read(file);
  if(old){
   if(old.kind!=='place-project-item'||old.fingerprint!==fingerprint)throw Error('OPERATION_CONFLICT');
   if(old.status!=='complete')throw Error('RECOVERY_REQUIRED');
   const result=await host('projectItemPlaceVerify',{target:p.target,itemId:p.itemId,item:old.item,replacement:old.prepared?.replacement});
   if(!result.ok)throw Error(result.code);
   return {status:'success',operationId:p.operationId,item:result.item,verified:true,replayed:true};
  }
  if((p.replacementNodeId!==undefined||p.replacementPreviewRevision!==undefined)&&
   (!validIds([p.replacementNodeId],1,1)||typeof p.replacementPreviewRevision!=='string'||!/^[0-9a-f]{64}$/.test(p.replacementPreviewRevision)))throw Error('REPLACEMENT_PREVIEW_REQUIRED');
  if(p.replacementNodeId&&p.in){
   const work=p.dynamicLinkWorkArea;
   if(!work||work.start!==p.in||work.duration!==p.duration||!Number.isFinite(work.compDuration)||work.compDuration+.000001<p.in+p.duration)throw Error('UNVERIFIED_REPLACEMENT_HANDLES');
  }
  const prepared=await host('projectItemPlacePrepare',p);
  if(!prepared.ok)throw Error(prepared.code);
  if(hash(prepared.baseline)!==p.revision)throw Error('STALE_TIMELINE');
  if(p.replacementNodeId&&(!prepared.replacement||hash(prepared.replacement)!==p.replacementPreviewRevision))throw Error('STALE_REPLACEMENT_PREVIEW');
  const journal={kind:'place-project-item',status:'applying',fingerprint,request:p,prepared};
  atomic(file,journal);
  const result=await host('projectItemPlaceApply',{...p,prepared});
  if(!result.ok)throw Error(result.code);
  journal.item=result.item;
  atomic(file,journal);
  const saved=await host('save',{target:p.target});
  if(!saved.ok)throw Error('SAVE_FAILED');
  journal.saveEvidence=saved.saveEvidence||null;
  journal.status='complete';
  atomic(file,journal);
  return {status:'success',operationId:p.operationId,item:result.item,verified:true,replayed:false,
   ...store.report(p.target,p.operationId,{kind:journal.kind,request:p,item:result.item,sourceName:prepared.sourceName})};
 }catch(e){
  const code=e.code||e.message;
  return {status:'error',code,issuePath:store.error(code,e.message,{operationId:p&&p.operationId,journalPath:file})};
 }finally{
  if(release)release();
 }
}

module.exports={execute,validate,placeProjectItem};
