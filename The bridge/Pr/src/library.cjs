'use strict';
const fs=require('fs'),path=require('path'),{snapshot}=require('./persistence.cjs'),{hash,read,atomic}=require('./store.cjs');
const {probeFile}=require('./media.cjs'),{sha}=require('../../Me/delivery.cjs'),policy=require('../../shared/policy.cjs');
const reads=['index','inspect','list-offline','list-media','proxy-status','preview-relink','preview-proxy'];
const sessionOps=['open-library','focus-project'];
const mediaOps=['list-offline','list-media','proxy-status','preview-relink','preview-proxy','relink','attach-proxy'];
const changes=['import-sequences','duplicate-sequence','extract-range','create-preset','save-as','update-settings','relink','attach-proxy'];
const guid=v=>typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(v);
const same=(a,b)=>typeof a==='string'&&typeof b==='string'&&path.resolve(a).toLowerCase()===path.resolve(b).toLowerCase();
function assert(t,c){if(!t)throw Error(c)}
function valid(p){
 assert(p&&[...reads,...sessionOps,...changes].includes(p.action),'INVALID_LIBRARY_ACTION');
 assert(typeof p.projectPath==='string'&&path.isAbsolute(p.projectPath)&&/\.prproj$/i.test(p.projectPath),'PROJECT_TARGET_REQUIRED');
 if(!reads.includes(p.action)){
  assert(typeof p.operationId==='string'&&p.operationId.trim()&&p.operationId.length<=200,'INVALID_OPERATION_ID');
  assert(typeof p.expectedRevision==='string'&&/^[a-f0-9]{64}$/.test(p.expectedRevision),'EXPECTED_PROJECT_REVISION_REQUIRED');
 }
 if(p.projectGuid)assert(guid(p.projectGuid),'INVALID_DOCUMENT_GUID');
 if(p.action==='focus-project')assert(guid(p.otherGuid)&&guid(p.otherSequenceId)&&typeof p.sourcePath==='string','DESTINATION_ID_REQUIRED');
 if(['open-library','focus-project','import-sequences'].includes(p.action)){
  assert(typeof p.sourcePath==='string'&&path.isAbsolute(p.sourcePath)&&/\.prproj$/i.test(p.sourcePath)&&!same(p.sourcePath,p.projectPath),'INDEPENDENT_SOURCE_REQUIRED');
 }
 if(p.action==='import-sequences'){
  assert(Array.isArray(p.sequenceIds)&&p.sequenceIds.length>0&&p.sequenceIds.length<=100&&p.sequenceIds.every(guid)&&
   new Set(p.sequenceIds.map(i=>i.toLowerCase())).size===p.sequenceIds.length,'UNIQUE_SEQUENCE_IDS_REQUIRED');
  if(p.sourceGuid)assert(guid(p.sourceGuid),'INVALID_DOCUMENT_GUID');
 }
 if(['inspect','duplicate-sequence','extract-range','update-settings'].includes(p.action))assert(guid(p.sequenceId),'SEQUENCE_TARGET_REQUIRED');
 if(p.action==='create-preset')assert(typeof p.presetPath==='string'&&path.isAbsolute(p.presetPath)&&/\.sqpreset$/i.test(p.presetPath)&&
  typeof p.name==='string'&&p.name.trim()&&p.name.length<=120,'PRESET_AND_NAME_REQUIRED');
 if(p.action==='save-as')assert(typeof p.outputPath==='string'&&path.isAbsolute(p.outputPath)&&/\.prproj$/i.test(p.outputPath)&&!same(p.outputPath,p.projectPath),'NEW_PROJECT_REQUIRED');
 if(p.action==='extract-range')assert([p.inTicks,p.outTicks].every(v=>typeof v==='string'&&/^\d{1,18}$/.test(v))&&BigInt(p.inTicks)<BigInt(p.outTicks),'INVALID_SOURCE_MARKS');
 if(p.action==='update-settings'){
  const s=p.settings;
  const size=x=>Number.isInteger(x)&&x%2===0&&x>=16&&x<=16384;
  assert(s&&Object.keys(s).length&&Object.keys(s).every(k=>['width','height','fps','audioRate','pixelAspect','zeroTicks','maximumBitDepth','maxRenderQuality','compositeInLinearColor','editingMode','previewCodec','previewFileFormat','previewWidth','previewHeight','videoFieldType','audioDisplayFormat','videoDisplayFormat'].includes(k))&&
   ['maximumBitDepth','maxRenderQuality','compositeInLinearColor'].every(k=>!(k in s)||typeof s[k]==='boolean')&&
   ['editingMode','previewCodec','previewFileFormat'].every(k=>!(k in s)||typeof s[k]==='string'&&s[k].trim()&&s[k].length<=200)&&
   ['videoFieldType','audioDisplayFormat','videoDisplayFormat'].every(k=>!(k in s)||Number.isInteger(s[k])&&s[k]>=0&&s[k]<100000)&&
   (!(('previewWidth' in s)||('previewHeight' in s))||size(s.previewWidth)&&size(s.previewHeight))&&
   (!(('width' in s)||('height' in s))||size(s.width)&&size(s.height))&&(!('fps' in s)||Number.isFinite(s.fps)&&s.fps>=1&&s.fps<=120)&&
   (!('audioRate' in s)||[32000,44100,48000,96000].includes(s.audioRate))&&
   (!('pixelAspect' in s)||typeof s.pixelAspect==='string'&&/^\d{1,6}(?:[.:/]\d{1,8})?$/.test(s.pixelAspect))&&
   (!('zeroTicks' in s)||typeof s.zeroTicks==='string'&&/^\d{1,18}$/.test(s.zeroTicks)),'INVALID_SEQUENCE_SETTINGS');
 }
 if(mediaOps.includes(p.action)&&!p.action.startsWith('list-'))assert(guid(p.itemGuid),'ITEM_GUID_REQUIRED');
 if(p.limit!==undefined)assert(Number.isInteger(p.limit)&&p.limit>0&&p.limit<=200,'INVALID_PAGE');
 if(p.offset!==undefined)assert(Number.isInteger(p.offset)&&p.offset>=0,'INVALID_PAGE');
 return p;
}
function describe(data){
 const audio=data.streams.filter(s=>s.codec_type==='audio').map(s=>[s.channels,Number(s.sample_rate),s.channel_layout||'']);
 const video=data.streams.filter(s=>s.codec_type==='video'&&!s.disposition?.attached_pic);
 assert(video.length===1&&Number(data.format?.duration)>0,'VIDEO_PROPERTIES_REQUIRED');
 const v=video[0],fps=String(v.avg_frame_rate||'0/0').split('/').map(Number);
 const rate=fps[0]/fps[1];
 assert(Number.isFinite(rate)&&rate>0&&v.width>0&&v.height>0,'INVALID_SOURCE_TIMING');
 return {width:v.width,height:v.height,pixelAspect:v.sample_aspect_ratio||'1:1',rate,audio,duration:Number(data.format.duration),
  color:[v.color_space||null,v.color_transfer||null,v.color_primaries||null,v.color_range||null]};
}
function compare(a,b,proxy){
 const diff=[];
 if(a.width*b.height!==a.height*b.width||a.pixelAspect!==b.pixelAspect)diff.push('aspect');
 if(!proxy&&(a.width!==b.width||a.height!==b.height))diff.push('dimensions');
 if(Math.abs(a.rate-b.rate)>.00001)diff.push('rate');
 if(Math.abs(a.duration-b.duration)>Math.min(.5/a.rate,.5/b.rate)+.000001)diff.push('duration');
 if(hash(a.audio)!==hash(b.audio))diff.push('audio');
 if(!proxy&&hash(a.color)!==hash(b.color))diff.push('color');
 return diff;
}
async function prep(root,uxp,p,base){
 const guard=await uxp.call('references',{...base,itemGuid:p.itemGuid,action:'proxy-status'});
 const proxy=['preview-proxy','attach-proxy'].includes(p.action);
 assert(!guard.external&&(proxy?guard.canProxy&&!guard.hasProxy&&!guard.offline:guard.canRelink),'REFERENCE_CHANGE_UNAVAILABLE');
 const candidate=policy.allowed(p.sourcePath,'read');
 assert(!same(guard.mediaPath,candidate)&&!same(guard.proxyPath,candidate),'MEDIA_PATH_ALREADY_USED');
 const stamp=async file=>({sha256:await sha(file),size:fs.statSync(file).size,properties:describe(await probeFile(root,file))});
 const replacement=await stamp(candidate);
 let source;
 if(guard.offline&&!fs.existsSync(guard.mediaPath)){
  assert(typeof p.expectedSha256==='string'&&replacement.sha256===p.expectedSha256,'OFFLINE_MASTER_HASH_REQUIRED');
  source={...replacement,fromKnownHash:true};
 }else source=await stamp(policy.allowed(guard.mediaPath,'read'));
 const differences=compare(source.properties,replacement.properties,proxy);
 const identical=source.sha256===replacement.sha256;
 if(!proxy&&!identical&&p.allowContentChange!==true)differences.push('content');
 const body={guard,proxy,source,replacement,candidate,differences};
 return {...body,identical,previewRevision:hash(body),eligible:!differences.length};
}
async function execute(store,host,uxp,p){
 let unlock,record,file;
 try{
  valid(p);
  const readOnly=reads.includes(p.action),writing=changes.includes(p.action);
  if(store.useJobPaths){
   policy.allowed(p.projectPath,writing?'edit':'read');
   if(p.sourcePath)policy.allowed(p.sourcePath,'read');
   if(p.outputPath)policy.allowed(p.outputPath,'edit',true);
   if(p.presetPath)policy.authorize({scope:'local'}, {},{presetPath:p.presetPath});
  }
  unlock=store.lock();
  const key={projectPath:p.projectPath,sequenceId:'project-panel'};
  if(!readOnly){
   file=store.journal(key,p.operationId);
   const old=read(file);
   if(old){
    assert(old.fingerprint===hash(p)&&old.kind==='project-library','OPERATION_CONFLICT');
    assert(old.status==='complete','RECOVERY_REQUIRED');
    return {status:'success',...old.result,replayed:true,historicalReceipt:true};
   }
  }
  const tree=async(projectPath=p.projectPath)=>{const t=await host('projectTree',{projectPath,documentId:projectPath===p.projectPath?p.documentId:undefined});assert(t?.ok,t?.code||'TREE_UNAVAILABLE');return t};
  const current=await tree(),revision=hash(current.items);
  if(p.expectedRevision)assert(revision===p.expectedRevision,'PROJECT_TREE_CHANGED');
  const base={projectPath:p.projectPath,projectGuid:p.projectGuid,operationId:p.operationId};
  const call=data=>uxp.call(mediaOps.includes(p.action)?'references':'library',data);
  const sourceBefore=['open-library','focus-project','import-sequences'].includes(p.action)?snapshot(p.sourcePath):null;
  const payload={...p};
  if(p.action==='focus-project')payload.otherPath=p.sourcePath;
  if(p.action==='save-as')assert(!fs.existsSync(p.outputPath),'PROJECT_ALREADY_EXISTS');
  if(p.action==='create-preset')assert(fs.statSync(p.presetPath).isFile()&&!current.items.some(v=>v.type==='sequence'&&v.name===p.name),'SEQUENCE_NAME_EXISTS');
  if(p.action.startsWith('preview-')||['relink','attach-proxy'].includes(p.action)){
   const trial=await prep(store.root,uxp,p,base);
   if(readOnly)return {status:'success',revision,...trial};
   assert(trial.eligible,'MEDIA_COMPATIBILITY_MISMATCH');
   assert(p.previewRevision===trial.previewRevision,'MEDIA_PREVIEW_CHANGED');
   payload.guard=trial.guard;
  }
  if(readOnly)return {status:'success',revision,...await call(payload)};
  assert(current.project.dirty!==true,'SAVE_PROJECT_BEFORE_LIBRARY_CHANGE');
  const before=snapshot(p.projectPath),latest=await tree();
  assert(current.project.documentId===latest.project.documentId&&hash(latest.items)===revision,'PROJECT_TREE_CHANGED');
  const checkpoint=writing&&store.checkpoint?store.checkpoint(p.projectPath,p.operationId,current):null;
  record={kind:'project-library',operationId:p.operationId,request:p,target:key,fingerprint:hash(p),status:'applying',
   checkpointId:checkpoint?.checkpointId,before,stage:'dispatching'};
  atomic(file,record);
  const native=await call(payload);
  record.native=native;record.stage='appliedInMemory';atomic(file,record);
  if(sourceBefore)assert(snapshot(p.sourcePath).sha256===sourceBefore.sha256,'ASSET_PROJECT_CHANGED');
  const dest=p.action==='save-as'?p.outputPath:p.projectPath;
  let result={...native,checkpointId:record.checkpointId,operationId:p.operationId,verified:true,sourceUnchanged:sourceBefore?true:undefined};
  if(writing){
   const applied=await tree(dest);
   if(p.action==='save-as'){
    assert(before.sha256===snapshot(p.projectPath).sha256,'ORIGINAL_CHANGED');
    result={...result,projectPath:dest,sourceUnchanged:true,documentId:applied.project.documentId};
   }else{
    const saved=await host('projectLifecycle',{action:'save',projectPath:dest,documentId:current.project.documentId,operationId:p.operationId});
    assert(saved?.ok&&saved.saveEvidence,saved?.code||'SAVE_UNVERIFIED');
    record.saveEvidence=saved.saveEvidence;
   }
   const state=await tree(dest);
   assert(state.project.dirty!==true&&hash(applied.items)===hash(state.items),'PROJECT_CHANGED_AFTER_SAVE');
   result.revision=hash(state.items);result.savedRevision=snapshot(dest).sha256;result.saved=true;
   assert(before.sha256!==result.savedRevision||p.action==='save-as','SAVE_UNVERIFIED');
   if(native.created)for(const row of native.created)assert(state.items.some(i=>i.type==='sequence'&&String(i.sequenceId).replace(/[{}]/g,'').toLowerCase()===row.sequenceId),'CREATED_SEQUENCE_MISSING');
   if(sourceBefore)assert(snapshot(p.sourcePath).sha256===sourceBefore.sha256,'ASSET_PROJECT_CHANGED');
  }
  record.result=result;record.status=record.stage='complete';atomic(file,record);
  return {status:'success',...result};
 }catch(e){
  if(record){record.code=e.code||e.message;try{atomic(file,record)}catch{}}
  return {status:record?'uncertain':'error',code:e.code||e.message,stage:record?.stage,checkpointId:record?.checkpointId};
 }finally{unlock?.()}
}
module.exports={execute,valid,describe,compare,changes,reads,sessionOps};
