'use strict';
const {target}=require('./editing.cjs'),{hash,atomic,read}=require('./store.cjs');
const tick=value=>typeof value==='string'&&/^(0|[1-9][0-9]{0,18})$/.test(value)&&BigInt(value)<=9223372036854775807n;
const seconds=value=>{if(!tick(value))throw Error('INVALID_TICKS');return Number(BigInt(value))/254016000000;};
const color=v=>Number.isInteger(v)&&v>=0&&v<=7;
function filters(p){
 const filter={};
 if(p.guid!==undefined){
  if(typeof p.guid!=='string'||!p.guid.trim()||p.guid.length>160)throw Error('INVALID_MARKER_GUID');
  filter.guid=p.guid;
 }
 if(p.colorIndex!==undefined){
  if(!color(p.colorIndex))throw Error('INVALID_MARKER_COLOR');
  filter.colorIndex=p.colorIndex;
 }
 if(p.fromTicks!==undefined||p.toTicks!==undefined){
  if(!tick(p.fromTicks)||!tick(p.toTicks)||BigInt(p.fromTicks)>=BigInt(p.toTicks))throw Error('INVALID_MARKER_INTERVAL');
  Object.assign(filter,{fromTicks:p.fromTicks,toTicks:p.toTicks});
 }
 return filter;
}
function matches(m,f){
 return (!f.guid||m.guid===f.guid)&&(f.colorIndex==null||f.colorIndex===m.colorIndex)&&
  (!f.fromTicks||BigInt(m.startTicks)>=BigInt(f.fromTicks)&&BigInt(m.startTicks)<BigInt(f.toTicks));
}
function normalizeValues(input,prior,add=false){
 if(!input||typeof input!=='object'||Array.isArray(input))throw Error('INVALID_MARKER_VALUES');
 const v={...input};
 if(Object.keys(v).some(k=>!['name','comments','colorIndex','startTicks','endTicks','durationTicks','markerType','url','frameTarget'].includes(k))||
    add&&('name' in v||'startTicks' in v||'endTicks' in v))throw Error('INVALID_MARKER_VALUES');
 if(v.name!==undefined&&(typeof v.name!=='string'||!v.name.trim()||v.name.length>160||/[\x00-\x1f]/.test(v.name)))throw Error('INVALID_MARKER_NAME');
 if(v.comments!==undefined&&(typeof v.comments!=='string'||v.comments.length>4096||v.comments.includes('\0')))throw Error('INVALID_MARKER_COMMENTS');
 if(v.colorIndex!==undefined&&!color(v.colorIndex))throw Error('INVALID_MARKER_COLOR');
 for(const k of ['startTicks','endTicks','durationTicks'])if(v[k]!==undefined&&!tick(v[k]))throw Error('INVALID_MARKER_INTERVAL');
 const start=v.startTicks??prior.startTicks;
 if(v.durationTicks!==undefined&&v.endTicks!==undefined)throw Error('INVALID_MARKER_INTERVAL');
 if(v.durationTicks!==undefined||v.startTicks!==undefined&&v.endTicks===undefined){
  const duration=v.durationTicks!==undefined?BigInt(v.durationTicks):BigInt(prior.endTicks)-BigInt(prior.startTicks);
  v.endTicks=String(BigInt(start)+duration);delete v.durationTicks;
 }
 if(v.endTicks!==undefined&&(!tick(v.endTicks)||BigInt(v.endTicks)<BigInt(start)))throw Error('INVALID_MARKER_INTERVAL');
 if(v.markerType!==undefined&&!['Comment','Chapter','Segmentation','WebLink'].includes(v.markerType))throw Error('INVALID_MARKER_TYPE');
 if('url' in v||'frameTarget' in v||v.markerType==='WebLink'){
  if((v.markerType||prior.markerType)!=='WebLink')throw Error('WEBLINK_TYPE_REQUIRED');
  v.markerType='WebLink';v.url=v.url??prior.url;v.frameTarget=v.frameTarget??prior.frameTarget??'';
  if(typeof v.url!=='string'||v.url.length>2048||!/^https?:\/\/[^\s\u0000-\u001f]+$/i.test(v.url)||typeof v.frameTarget!=='string'||v.frameTarget.length>160||/[\0-\x1f]/.test(v.frameTarget))throw Error('INVALID_MARKER_URL');
  try{new URL(v.url)}catch{throw Error('INVALID_MARKER_URL')}
 }
 return v;
}
const markerPatch=v=>({...v,...(v.startTicks?{startSeconds:seconds(v.startTicks)}:{}),...(v.endTicks?{endSeconds:seconds(v.endTicks)}:{})});
function mapOccurrence(c,sourceTicks){
 if(!c||c.speed!==1||c.reversed!==false||![c.startTicks,c.endTicks,c.inPointTicks,c.outPointTicks,sourceTicks].every(tick))throw Error('STRAIGHT_OCCURRENCE_REQUIRED');
 const t=BigInt(sourceTicks),a=BigInt(c.inPointTicks),b=BigInt(c.outPointTicks);
 if(t<a||t>=b||b-a!==BigInt(c.endTicks)-BigInt(c.startTicks))throw Error('MARKER_OUTSIDE_OCCURRENCE');
 return String(BigInt(c.startTicks)+(t-a));
}
async function checkpoint(store,host,p){
 if(!store.checkpoint)return null;
 const tree=await host('projectTree',{projectPath:p.target.projectPath,documentId:p.target.documentId});
 if(!tree?.ok||tree.project?.dirty===true)throw Error(tree?.code||'SAVE_PROJECT_BEFORE_MARKER_EDIT');
 return store.checkpoint(p.target.projectPath,p.operationId,tree);
}
function markerOwner(p){
 if((p.scope??'sequence')==='sequence'){
  if(p.sourceItemId!==undefined)throw Error('SOURCE_SCOPE_REQUIRED');
  return {};
 }
 if(p.scope!=='source'||typeof p.sourceItemId!=='string'||!p.sourceItemId.trim()||p.sourceItemId.length>180||
    /[\x00-\x1f]/.test(p.sourceItemId)||p.nodeId!==undefined)throw Error('INVALID_SOURCE_MARKER_SCOPE');
 return {scope:'source',sourceItemId:p.sourceItemId};
}
async function change(store,host,p){
 const owner=markerOwner(p);
 target(p);
 const preview=p.action==='preview-change',mode=p.mode,filter=filters(p);let values=p.values||{};
 if(!['update','remove','clear'].includes(mode)||preview===false&&p.action!=='change')throw Error('INVALID_MARKER_OPERATION');
 if(mode==='clear'?!filter.fromTicks||filter.guid:!filter.guid||filter.fromTicks||filter.colorIndex!=null)throw Error('MARKER_SCOPE_REQUIRED');
 if(mode==='update'){
  if(!Object.keys(values).length)throw Error('INVALID_MARKER_VALUES');
 }else if(p.values!==undefined)throw Error('INVALID_MARKER_VALUES');
 if(!preview&&(!/^[a-f0-9]{64}$/.test(p.previewRevision)||typeof p.operationId!=='string'||p.operationId.length>200||!p.operationId))throw Error('MARKER_PREVIEW_REQUIRED');
 let release;
 try{
  release=store.lock();
  const listing=await host('sequenceMarkers',{target:p.target,...owner,limit:2001});
  if(!listing?.ok)throw Error(listing?.code||'MARKER_READ_FAILED');
  if(listing.total>2000||listing.total!==listing.items.length||Buffer.byteLength(JSON.stringify(listing.items))>750000)throw Error('MARKER_INVENTORY_TOO_LARGE');
  const rows=listing.items;
  if(rows.some(x=>!x.guid||x.guid==='undefined'||!tick(x.startTicks)||!tick(x.endTicks))||new Set(rows.map(x=>x.guid)).size!==rows.length)throw Error('MARKER_IDENTITY_UNAVAILABLE');
  const file=preview?null:store.journal(p.target,p.operationId),prior=file?read(file):null;
  if(prior){
   if(prior.kind!=='marker-change'||prior.fingerprint!==hash(p))throw Error('OPERATION_CONFLICT');
   if(prior.status!=='complete')throw Error('RECOVERY_REQUIRED');
   if(hash(rows)!==prior.after)throw Error('MARKER_COLLECTION_CHANGED');
   return {status:'success',verified:true,replayed:true,saved:true,count:prior.count,after:prior.after};
  }
  const selected=rows.filter(m=>matches(m,filter));
  if(!selected.length||mode!=='clear'&&selected.length!==1)throw Error('MARKER_NOT_FOUND');
  if(mode==='update')values=normalizeValues(values,selected[0]);
  if(values.name&&rows.some(v=>v.name===values.name&&v.guid!==filter.guid))throw Error('MARKER_NAME_EXISTS');
  if(values.colorIndex!=null&&selected[0].colorIndex===null)throw Error('MARKER_COLOR_UNAVAILABLE');
  const previewRevision=hash({target:p.target,...owner,identity:listing.identity||null,mode,filter,values,rows});
  const expected=mode==='update'?rows.map(v=>v.guid===filter.guid?{...v,...values}:v):rows.filter(v=>!matches(v,filter));
  if(mode==='update'){
    const edited=expected.find(v=>v.guid===filter.guid);
    if(edited.markerType!=='WebLink'){delete edited.url;delete edited.frameTarget;}
    if(values.startTicks)expected.sort((a,b)=>Number(BigInt(a.startTicks)-BigInt(b.startTicks)));
   }
   const count=selected.length,after=hash(expected);
  if(preview)return {status:'success',mode,previewRevision,count,items:selected.slice(0,12),truncated:count>12,after};
  if(previewRevision!==p.previewRevision)throw Error('MARKER_COLLECTION_CHANGED');
  const record={kind:'marker-change',fingerprint:hash(p),request:p,status:'applying',before:rows,count,after};
  const patch=markerPatch(values);
  const cp=await checkpoint(store,host,p);record.checkpointId=cp?.checkpointId;
  atomic(file,record);
  const result=await host('sequenceMarkerChange',{target:p.target,...owner,identity:listing.identity,mode,guids:selected.map(v=>v.guid),values:patch,expected:rows,count});
  if(!result?.ok||hash(result.items)!==after)throw Error(result?.code||'MARKER_CHANGE_UNVERIFIED');
  record.stage='appliedInMemory';atomic(file,record);
  const saved=await host('save',{target:p.target});
  if(!saved?.ok)throw Error(saved?.code||'SAVE_FAILED');
  const check=await host('sequenceMarkers',{target:p.target,...owner,limit:2001});
  if(!check?.ok||hash(check.identity||null)!==hash(listing.identity||null)||hash(check.items)!==after)throw Error('MARKER_SAVE_READBACK_MISMATCH');
  Object.assign(record,{stage:'savedVerified',status:'complete',saveEvidence:saved.saveEvidence});
  atomic(file,record);
  return {status:'success',count,verified:true,saved:true,after,operationId:p.operationId};
 }finally{release?.()}
}
function validate(p){
 target(p);
 if(!['findOne','add','list'].includes(p.action))throw Error('INVALID_MARKER_SCOPE');
 if(p.action!=='list'&&(typeof p.name!=='string'||!p.name.trim()||p.name.length>160||/[\x00-\x1f]/.test(p.name)))throw Error('INVALID_MARKER_NAME');
 if(p.action==='add'&&(!tick(p.startTicks)||typeof p.operationId!=='string'||!p.operationId||p.operationId.length>200))throw Error('INVALID_MARKER_REQUEST');
 for(const [k,def,min,max] of [['offset',0,0,1000000],['limit',50,1,200]]){
  const value=p[k]??def;
  if(!Number.isSafeInteger(value)||value<min||value>max)throw Error('INVALID_PAGE');
 }
}
async function execute(store,host,p){
 let release,file;
 try{
  if(p.action==='preview-change'||p.action==='change')return await change(store,host,p);
  validate(p);const owner=markerOwner(p);release=store.lock();
  const list=async()=>{
   const result=await host('sequenceMarkers',{target:p.target,...owner,name:p.name,...(p.action==='list'?filters(p):{}),limit:p.limit||50,offset:p.offset||0});
   if(!result?.ok)throw Error(result?.code||'MARKER_READ_FAILED');
   return result;
  };
  const found=await list();
  if(p.action==='list')return {status:'success',...found};
  if(found.total>1)throw Error('MARKER_NAME_AMBIGUOUS');
  if(p.action==='findOne'){
   if(!found.total)throw Error('MARKER_NOT_FOUND');
   return {status:'success',...found.items[0]};
  }
  file=store.journal(p.target,p.operationId);
  const previous=read(file),fingerprint=hash(p);
  if(previous){
   if(previous.fingerprint!==fingerprint)throw Error('OPERATION_CONFLICT');
   if(previous.status!=='complete')throw Error('RECOVERY_REQUIRED');
   if(hash(found.identity||null)!==hash(previous.identity||null)||found.items[0]?.guid!==previous.marker.guid||found.items[0]?.startTicks!==previous.marker.startTicks||hash(found.items[0])!==hash(previous.marker))throw Error('MARKER_CHANGED');
   return {status:'success',...previous.marker,replayed:true,verified:true,saved:true,saveEvidence:previous.saveEvidence};
  }
  if(found.total)throw Error('MARKER_NAME_EXISTS');
  let startTicks=p.startTicks,occurrence;
   if(p.nodeId!==undefined){
    if(typeof p.nodeId!=='string'||!p.nodeId)throw Error('INVALID_CLIP_SELECTOR');
    const probe=await host('editProbe',{target:p.target,nodeId:p.nodeId});
    if(!probe?.ok)throw Error(probe?.code||'CLIP_UNVERIFIED');
    occurrence={...probe.clip,speed:probe.marks.speed,reversed:!!probe.marks.reversed};
    startTicks=mapOccurrence(occurrence,p.startTicks);
   }
   const values=normalizeValues(p.values??{},{startTicks,endTicks:startTicks},true);
   if(occurrence&&values.endTicks&&BigInt(values.endTicks)>BigInt(occurrence.endTicks))throw Error('MARKER_OUTSIDE_OCCURRENCE');
   const cp=await checkpoint(store,host,p);
   const journal={kind:'sequence-marker',identity:found.identity||null,request:p,fingerprint,status:'applying',checkpointId:cp?.checkpointId};
  atomic(file,journal);
  const result=await host('sequenceMarkerAdd',{target:p.target,...owner,identity:found.identity,name:p.name,seconds:seconds(startTicks),startTicks,values:markerPatch(values),occurrence});
  if(!result?.ok)throw Error(result?.code||'MARKER_ADD_FAILED');
  const after=await list(),marker=after.items[0];
  if(hash(after.identity||null)!==hash(found.identity||null)||after.total!==1||marker.startTicks!==startTicks||!marker.guid||Object.keys(values).some(k=>marker[k]!==values[k]))throw Error('MARKER_UNVERIFIED');
  Object.assign(journal,{stage:'appliedInMemory',marker});atomic(file,journal);
  const saved=await host('save',{target:p.target});
  if(!saved?.ok)throw Error(saved?.code||'SAVE_FAILED');
  const savedList=await list();
   if(hash(savedList.identity||null)!==hash(found.identity||null)||hash(savedList.items[0]||null)!==hash(marker))throw Error('MARKER_SAVE_READBACK_MISMATCH');
   Object.assign(journal,{stage:'savedVerified',status:'complete',saveEvidence:saved.saveEvidence});atomic(file,journal);
  return {status:'success',...marker,saved:true,verified:true,operationId:p.operationId,saveEvidence:saved.saveEvidence};
 }catch(e){
  return {status:'error',code:e.message,...(file?{recoveryJournal:file}:{})};
 }finally{release?.()}
}
module.exports={execute,seconds,tick,normalizeValues,mapOccurrence,markerOwner};
