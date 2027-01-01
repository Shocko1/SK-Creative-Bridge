'use strict';
const {target}=require('./editing.cjs'),{read,hash,atomic}=require('./store.cjs');
const duck=require('./duck-audio.cjs');
const readOnly=['preview-duck','capabilities','captions','transcript','discover-transitions','inspect-speed','inspect-transitions','inspect-keys'];
const writes=['duck-audio','slip-video','set-keys','add-transition','remove-transition','update-transition'];
const reject=(v,c)=>{if(!v)throw Error(c)};
function tick(v){
 reject(typeof v==='string'&&/^(?:0|[1-9]\d{0,17})$/.test(v),'INVALID_TICKS');return BigInt(v);
}
function validate(p){
 target(p);reject(readOnly.includes(p.action)||writes.includes(p.action),'INVALID_EDITOR_ACTION');
 if(p.limit!==undefined)reject(Number.isInteger(p.limit)&&p.limit>0&&p.limit<=200,'INVALID_PAGE');
 if(p.offset!==undefined)reject(Number.isInteger(p.offset)&&p.offset>=0,'INVALID_PAGE');
 if(['capabilities','captions','discover-transitions'].includes(p.action))return;
 reject(typeof p.nodeId==='string'&&p.nodeId.length&&p.nodeId.length<=160,'NODE_REQUIRED');
 if(p.action.endsWith('-keys')){
  reject([p.componentIndex,p.propertyIndex].every(n=>Number.isInteger(n)&&n>=0&&n<8192)&&
   [p.expectedMatchName,p.propertyName].every(n=>typeof n==='string'&&n.length>0),'PROPERTY_IDENTITY_REQUIRED');
 }
 if(readOnly.includes(p.action))return;
 reject(typeof p.operationId==='string'&&p.operationId.length>0&&p.operationId.length<=200&&/^[a-f0-9]{64}$/.test(p.previewRevision),'PREVIEW_REQUIRED');
 if(p.action==='slip-video')reject(Number.isInteger(p.frames)&&Math.abs(p.frames)>0&&Math.abs(p.frames)<=1000000,'INVALID_SLIP_FRAMES');
 if(p.action==='set-keys'){
  reject(Array.isArray(p.keys)&&p.keys.length<=2000&&(p.keys.length||p.range),'INVALID_KEYFRAMES');
  const lo=p.range?tick(p.range.startTicks):0n,hi=p.range?tick(p.range.endTicks):10n**18n;
  reject(lo<hi,'INVALID_KEY_RANGE');let last=-1n;
  for(const k of p.keys){const t=tick(k.ticks);reject(t>=lo&&t<hi&&t>last&&Number.isFinite(k.value),'INVALID_KEYFRAME');last=t}
 }
 if(p.action.endsWith('-transition')){
  reject(['start','end'].includes(p.edge)&&tick(p.cutTicks)>=0n,'CUT_REQUIRED');
  if(p.action!=='remove-transition')reject(typeof p.matchName==='string'&&p.matchName.length>0&&typeof p.singleSided==='boolean'&&
   [0,0.5,1].includes(p.alignment)&&tick(p.durationTicks)>0n,'INVALID_VIDEO_TRANSITION');
 }
}
function slip(info,p){
 const c=info.clip,frame=tick(info.timebase),delta=BigInt(p.frames)*frame;
 reject(c.type==='video'&&!c.disabled&&!info.locked&&!info.transition&&info.marks.speed===1&&!info.marks.reversed,'SLIP_REQUIRES_UNLOCKED_STRAIGHT_VIDEO');
 reject(info.peers.every(peer=>peer.info.type==='audio'),'LINKED_VIDEO_UNSUPPORTED');
 const start=tick(c.inPointTicks)+delta,end=tick(c.outPointTicks)+delta;
 reject(start>=0n&&end<=tick(info.sourceLimit)&&end-start===tick(c.endTicks)-tick(c.startTicks),'INSUFFICIENT_SOURCE_HANDLES');
 return {inTicks:String(start),outTicks:String(end),forward:delta>0n,returnTicks:String(-delta)};
}
// Premiere 27 may enumerate a transition as null in UXP. Pair the slot
// with the independently read timeline edge or fail closed on disagreement.
function geometry(uxp,info){
 const native=info.transitionItems;
 reject(Array.isArray(uxp)&&Array.isArray(native)&&native.length===uxp.length,'TRANSITION_INVENTORY_UNVERIFIED');
 const claimed=new Set();
 const observed=native.map(row=>{
  const a=tick(row.startTicks),b=tick(row.endTicks);
  reject(a<b&&!!(row.name||row.matchName),'TRANSITION_UNREADABLE');
  const same=uxp.filter(r=>r&&r.startTicks===row.startTicks&&r.endTicks===row.endTicks);
  reject(same.length<2&&!claimed.has(a),'TRANSITION_IDENTITY_AMBIGUOUS');claimed.add(a);
  const item=same[0];
  if(item?.matchName&&row.matchName)reject(row.matchName===item.matchName,'TRANSITION_NAME_CHANGED');
  return {...row,matchName:item?.matchName||row.matchName||null,name:row.name||item?.name||null};
 });
 for(const item of uxp)if(item)reject(observed.some(t=>t.startTicks===item.startTicks&&t.endTicks===item.endTicks),'TRANSITION_INVENTORY_UNVERIFIED');
 return observed;
}
function verifyTransition(before,after,p){
 const cut=tick(p.cutTicks),edge=r=>tick(r.startTicks)<=cut&&tick(r.endTicks)>=cut;
 const hits=after.filter(edge);
 reject(hits.length===(p.action==='remove-transition'?0:1),'TRANSITION_EDGE_UNVERIFIED');
 reject(hash(before.filter(t=>!edge(t)))===hash(after.filter(t=>!edge(t))),'OTHER_TRANSITIONS_CHANGED');
 if(!hits.length)return;
 const t=hits[0],a=tick(t.startTicks),b=tick(t.endTicks);
 reject(b-a===tick(p.durationTicks)&&(p.singleSided||(a+b===cut*2n)),'TRANSITION_GEOMETRY_UNVERIFIED');
 if(t.matchName)reject(t.matchName===p.matchName,'TRANSITION_CONTENT_UNVERIFIED');
}
function verifyStored(file,row,matchName,expectedSha){
 const bytes=require('fs').readFileSync(file);
 reject(require('crypto').createHash('sha256').update(bytes).digest('hex')===expectedSha,'TRANSITION_FILE_CHANGED');
 const text=(bytes[0]===31?require('zlib').gunzipSync(bytes,{maxOutputLength:512*1024*1024}):bytes).toString('utf8');
 const found=[];
 for(const [chunk] of text.matchAll(/<VideoTransitionTrackItem\b[^>]*>[\s\S]*?<\/VideoTransitionTrackItem>/g)){
  const read=tag=>chunk.match(new RegExp('<'+tag+'>([^<]+)</'+tag+'>'))?.[1];
  if(read('Start')===row.startTicks&&read('End')===row.endTicks)found.push(read('MatchName'));
 }
 reject(found.length>0&&found.every(x=>x===matchName),'TRANSITION_FILE_IDENTITY_UNVERIFIED');
}
function checkTransition(info,p,receipt){
 const c=info.clip,start=p.edge==='start',neighbor=start?info.previous:info.next,cut=start?c.startTicks:c.endTicks;
 reject(c.type==='video'&&cut===p.cutTicks&&!c.disabled&&!info.locked,'CUT_CHANGED');
 const hits=receipt.items.filter(t=>tick(t.startTicks)<=tick(cut)&&tick(t.endTicks)>=tick(cut));
 reject(hits.length===(p.action==='add-transition'?0:1),'TRANSITION_IDENTITY_CHANGED');
 if(p.action==='remove-transition')return;
 const amount=tick(p.durationTicks);
 reject(amount%tick(info.timebase)===0n&&amount<=tick(c.endTicks)-tick(c.startTicks),'INVALID_TRANSITION_DURATION');
 if(p.singleSided)return;
 reject(neighbor&&neighbor.nodeId===p.neighborNodeId&&!neighbor.disabled&&(start?neighbor.endTicks:neighbor.startTicks)===cut,'NEIGHBOR_CHANGED');
 reject(p.alignment===.5&&amount%(2n*tick(info.timebase))===0n,'CENTER_REQUIRES_EVEN_FRAMES');
 const incoming=start?c:neighbor,outgoing=start?neighbor:c;
 const limit=start?info.neighborSourceLimit:info.sourceLimit;
 reject(tick(incoming.inPointTicks)>=amount/2n&&tick(limit)-tick(outgoing.outPointTicks)>=amount/2n,'INSUFFICIENT_TRANSITION_HANDLES');
}
function verifyTimeline(before,after,p,request){
 const comparable=(source)=>JSON.parse(source.baseline).filter(c=>c.nodeId!==p.nodeId);
 reject(hash(comparable(before))===hash(comparable(after))&&hash(before.peers)===hash(after.peers)&&hash(before.links)===hash(after.links),
  'OTHER_ITEMS_OR_LINKS_CHANGED');
 const a=before.clip,b=after.clip;
 for(const k of ['type','track','nodeId','startTicks','endTicks','sourcePath','disabled'])reject(a[k]===b[k],'CLIP_IDENTITY_CHANGED');
 if(p.action==='slip-video'){
  reject(b.inPointTicks===request.inTicks&&b.outPointTicks===request.outTicks&&hash(before.marks.components)===hash(after.marks.components),'SLIP_UNVERIFIED');
 }else reject(a.inPointTicks===b.inPointTicks&&a.outPointTicks===b.outPointTicks,'SOURCE_RANGE_CHANGED');
}
async function execute(store,host,uxp,p){
 let release,file,j;
 try{
  validate(p);release=store.lock();
  const write=writes.includes(p.action);
  if(write){
   file=store.journal(p.target,p.operationId);
   const old=read(file);
   if(old){reject(old.kind==='precision-edit'&&old.fingerprint===hash(p),'OPERATION_CONFLICT');reject(old.status==='complete','RECOVERY_REQUIRED');
    return {status:'success',...old.result,historicalReceipt:true,replayed:true}}
  }
  const probe=async nodeId=>{const a=await host('editProbe',{target:p.target,nodeId,inspectSpeed:p.action==='inspect-speed'});reject(a?.ok,a?.code||'CLIP_UNVERIFIED');return a};
  if(['capabilities','captions','discover-transitions'].includes(p.action))return {status:'success',...await uxp.call('editor',p)};
  const info=await probe(p.nodeId),c=info.clip;
  const audio=['preview-duck','duck-audio'].includes(p.action);
  const action=audio?'inspect-keys':write?(p.action==='slip-video'?'inspect-speed':p.action==='set-keys'?'inspect-keys':'inspect-transitions'):p.action;
  const selector={type:c.type,track:c.track,index:info.index,expected:c};
  const properties={target:p.target,action,clip:selector};
  if(audio)Object.assign(properties,duck.control(info));
  else for(const k of ['componentIndex','propertyIndex','propertyName','expectedMatchName','query','limit','offset'])if(p[k]!=null)properties[k]=p[k];
  const viewed=await uxp.call('editor',properties);
  if(p.action==='inspect-speed'&&info.speedProbe)viewed.nativeProbe=info.speedProbe;
  const raw=viewed.items;
  const isTransition=action==='inspect-transitions';
  if(isTransition)viewed.items=geometry(raw,info);
  const envelope=audio?duck.make(info,p,viewed):null;
  const revisionFor=i=>hash({info:i,properties,viewed,...(audio?{envelope:envelope.revision}:{})});
  const previewRevision=revisionFor(info);
  if(audio&&!write)return {status:'success',previewRevision,...envelope.summary,
   component:envelope.identity,linkedNodeIds:info.links,keys:envelope.keys,ranges:envelope.ranges};
  if(!write)return {status:'success',previewRevision,linkedNodeIds:info.links,revision:hash(info.baseline),sourceLimit:info.sourceLimit,locked:info.locked,...viewed};
  reject(previewRevision===p.previewRevision,'EDIT_PREVIEW_CHANGED');
  reject(!info.locked,'TRACK_LOCKED');
  const request={...p,clip:selector};
  if(p.action==='slip-video')Object.assign(request,slip(info,p),{guard:viewed.clip});
  else if(audio||p.action==='set-keys'){
   reject(viewed.supported,'KEYS_UNSUPPORTED');
   request.guard={varying:viewed.varying,keys:viewed.keys,sample:viewed.sample};
  }else{
   const candidate=!p.singleSided&&p.edge==='start'&&info.previous&&p.action!=='remove-transition'?
    {...info,neighborSourceLimit:(await probe(info.previous.nodeId)).sourceLimit}:info;
   checkTransition(candidate,p,viewed);request.guard={items:raw,clip:viewed.clip};
  }
  const tree=await host('projectTree',{projectPath:p.target.projectPath});
  reject(tree.ok&&tree.project.dirty!==true,'SAVE_PROJECT_BEFORE_EDIT');
  const checkpoint=store.checkpoint?.(p.target.projectPath,p.operationId,tree);
  const again=await probe(p.nodeId);
  reject(revisionFor(again)===previewRevision,'EDIT_PREVIEW_CHANGED');
  j={kind:'precision-edit',fingerprint:hash(p),operationId:p.operationId,request:p,checkpointId:checkpoint?.checkpointId,status:'applying',stage:'dispatching'};
  atomic(file,j);
  let applied;
  if(audio){
   let guard=request.guard;
   j.planned=envelope.keys;j.completedParts=0;atomic(file,j);
   for(const keys of envelope.parts){
    if(j.completedParts){
     const checked=await probe(p.nodeId);
     verifyTimeline(info,checked,p,request);
     reject(!checked.locked&&!checked.transition&&checked.marks.speed===1&&!checked.marks.reversed,'EDIT_PREVIEW_CHANGED');
    }
    const result=await uxp.call('editor',{...properties,action:'set-keys',operationId:p.operationId,
      part:j.completedParts,keys,guard});
    duck.verify(guard,result,keys);
    guard={varying:result.varying,keys:result.keys,sample:result.sample};
    j.completedParts++;j.keyRevision=hash(result.keys);atomic(file,j);
   }
   applied={...envelope.summary,changed:envelope.keys.length,adapter:'UXP.Volume.Level'};
  }else if(p.action==='slip-video'){
   const native=await host('slipPicture',{target:p.target,nodeId:p.nodeId,expected:c,inTicks:request.inTicks,outTicks:request.outTicks,forward:request.forward});
   if(!native?.ok){
    j.diagnostics=native?.diagnostics;atomic(file,j);throw Error(native?.code||'SLIP_UNVERIFIED');
   }
   const after=await uxp.call('editor',{...properties,clip:{...selector,expected:native.readback}});
   reject(after.clip.inTicks===request.inTicks&&after.clip.outTicks===request.outTicks&&after.clip.startTicks===c.startTicks&&
    after.clip.endTicks===c.endTicks,'SLIP_CROSS_CHECK_FAILED');
   applied={adapter:'native-source-in-out',before:viewed.clip,clip:after.clip};
  }else applied=await uxp.call('editor',request);
  j.stage='appliedInMemory';j.applied=applied;atomic(file,j);
  const changed=await probe(p.nodeId);
  if(isTransition){
   applied.before=viewed.items;
   j.edgeReadback=changed.transitionItems;atomic(file,j);
   applied.items=geometry(applied.items,changed);
   verifyTransition(viewed.items,applied.items,p);
  }
  verifyTimeline(info,changed,p,request);
  const saved=await host('save',{target:p.target});reject(saved.ok,saved.code||'SAVE_FAILED');
  const confirmed=await probe(p.nodeId);
  verifyTimeline(info,confirmed,p,request);
  if(audio)duck.verify(viewed,await uxp.call('editor',properties),envelope.keys);
  if(isTransition){
   reject(hash(confirmed.transitionItems)===hash(changed.transitionItems),'TRANSITIONS_CHANGED_ON_SAVE');
   const hit=applied.items.find(t=>tick(t.startTicks)<=tick(p.cutTicks)&&tick(t.endTicks)>=tick(p.cutTicks));
   if(hit){
    if(!hit.matchName)verifyStored(p.target.projectPath,hit,p.matchName,saved.saveEvidence?.after?.sha256);
    applied.verifiedMatchName=p.matchName;
   }
  }
  j.status=j.stage='complete';j.saveEvidence=saved.saveEvidence;
  j.result={...applied,operationId:p.operationId,saved:true,verified:true,checkpointId:j.checkpointId};atomic(file,j);
  return {status:'success',...j.result};
 }catch(e){return {status:j?'uncertain':'error',code:e.code||e.message,stage:j?.stage,checkpointId:j?.checkpointId};}
 finally{release?.()}
}
module.exports={execute,slip,checkTransition,verifyTimeline,validate,geometry,verifyTransition,verifyStored};
