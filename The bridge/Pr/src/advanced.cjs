'use strict';
const fs=require('fs'),path=require('path');
const {hash,atomic,read}=require('./store.cjs'),{target}=require('./editing.cjs');
const {plan,verify}=require('./compound-plan.cjs');
const speed=require('./clip-speed.cjs');
const {transcriptWords}=require('../uxp/advanced.js');
const policy=require('../../shared/policy.cjs');
const commands={
 roll:'nodeIds frames',slide:'nodeIds frames','ripple-trim':'nodeId edge frames','close-gaps':'startTicks endTicks',
 link:'nodeIds',unlink:'nodeIds',nest:'nodeIds name','multicam-angles':'nodeIds name','switch-angle':'nodeIds nodeId',clip:'nodeId name? enabled?',
 speed:'nodeId rate reversed maintainAudioPitch? useQE?',label:'nodeId label','track-name':'type track name','reorder-effects':'nodeId order','bypass-effect':'nodeId componentIndex bypass',
 'apply-chain':'nodeId allowDifferentGeometry? allowMissingControls?',transcript:'nodeId locale? replaceTranscript?',
 text:'nodeId componentIndex propertyIndex text? fontName? fontSize? bold? italic? allCaps? smallCaps? collapseStyles?'
};
const native=new Set(['roll','slide','ripple-trim','close-gaps','link','unlink','nest','multicam-angles','switch-angle','clip']);
const message=(ok,code)=>{if(!ok)throw Error(code)};
const name=v=>typeof v==='string'&&v.length<=200&&v.trim()&&!/[\x00-\x1f]/.test(v);
const index=v=>Number.isSafeInteger(v)&&v>=0&&v<9000;
function valid(e){
 message(e&&Object.hasOwn(commands,e.mode),'INVALID_ADVANCED_EDIT');
 const fields=commands[e.mode].split(' ');
 message(fields.every(k=>k.endsWith('?')||e[k]!=null)&&Object.keys(e).every(k=>k==='mode'||fields.includes(k)||fields.includes(k+'?')),'INVALID_EDIT_FIELDS');
 for(const k of ['nodeId','name','fontName','locale'])if(k in e)message(name(e[k]),'INVALID_'+k);
 for(const k of ['enabled','allowDifferentGeometry','allowMissingControls','replaceTranscript','bypass','reversed','maintainAudioPitch','useQE','collapseStyles','bold','italic','allCaps','smallCaps'])if(k in e)message(typeof e[k]==='boolean','INVALID_'+k);
 for(const k of ['componentIndex','propertyIndex','track'])if(k in e)message(index(e[k]),'INVALID_'+k);
 if('nodeIds' in e)message(Array.isArray(e.nodeIds)&&e.nodeIds.length&&e.nodeIds.length<=200&&e.nodeIds.every(name),'INVALID_CLIP_GROUP');
 if(e.mode==='label')message(index(e.label)&&e.label<=15,'INVALID_LABEL');
 if(e.mode==='track-name')message(['video','audio'].includes(e.type),'INVALID_TRACK');
 if(e.mode==='reorder-effects')message(Array.isArray(e.order)&&e.order.length>=2&&e.order.length<=32&&e.order.every(index)&&new Set(e.order).size===e.order.length,'INVALID_EFFECT_ORDER');
 if(e.mode==='text'){
  message(['text','fontName','fontSize','bold','italic','allCaps','smallCaps'].some(k=>e[k]!==undefined),'TEXT_CHANGE_REQUIRED');
  message(!(e.allCaps===true&&e.smallCaps===true),'CAPS_EXCLUSIVE');
  if('text' in e)message(typeof e.text==='string'&&e.text.length<=16000&&!e.text.includes('\0'),'INVALID_TEXT');
  if('fontSize' in e)message(Number.isFinite(e.fontSize)&&e.fontSize>0&&e.fontSize<=10000,'INVALID_FONT_SIZE');
 }
 return e;
}
function validateRecipe(recipe){
 message(recipe&&recipe.format==='sk-effects-v1'&&['video','audio'].includes(recipe.type)&&recipe.geometry&&
   Array.isArray(recipe.effects)&&recipe.effects.length&&recipe.effects.length<=32,'INVALID_EFFECT_RECIPE');
 let controls=0;
 for(const v of recipe.effects){
  message(v&&name(v.name)&&name(v.matchName)&&v.intrinsic===false&&Array.isArray(v.parameters)&&
   !/^(?:AE\.)?(?:ADBE )?(?:Motion|Opacity|Time Remapping|Volume|Panner|Channel Volume)$|^Internal /i.test(v.matchName),'INTRINSIC_EFFECT_PROTECTED');
  for(const [i,r] of v.parameters.entries()){
   message(r&&i===r.index&&typeof r.name==='string','INVALID_EFFECT_CONTROL');
   controls++;
   if(r.unreadable===true)continue;
   if(r.animated){
    message(Array.isArray(r.keys)&&r.keys.length&&r.keys.length<=2000,'INVALID_KEY_COUNT');
    const seen=new Set();
    for(const k of r.keys){
     message(typeof k.offsetTicks==='string'&&/^-?\d{1,16}$/.test(k.offsetTicks)&&Number.isSafeInteger(Number(k.offsetTicks))&&
      !seen.has(Number(k.offsetTicks))&&Number.isInteger(k.interpolation)&&k.interpolation>=0&&k.interpolation<=100,'INVALID_EFFECT_KEY');
     seen.add(Number(k.offsetTicks));controls++;
    }
   }else message('value' in r,'EFFECT_VALUE_MISSING');
  }
 }
 message(controls<=4000,'EFFECT_ACTION_COUNT');
 return recipe;
}
function preflight(e,guard,clip,data){
 if(e.mode==='transcript'){
  message(guard.canImport,'TRANSCRIPT_IMPORT_UNAVAILABLE');
  message(!guard.hasTranscript||e.replaceTranscript===true,'TRANSCRIPT_REPLACEMENT_NOT_AUTHORIZED');
  message(!guard.hasTranscript||guard.canReplace!==false,'TRANSCRIPT_REPLACEMENT_PROOF_UNAVAILABLE');
  return {master:true,languagePack:guard.languagePack,existingWords:guard.words.length,incomingWords:transcriptWords(data).length};
 }
 if(e.mode==='text'){
  const flatten=guard.uniform===false&&e.collapseStyles===true&&typeof e.text==='string'&&['fontName','fontSize','bold','italic','smallCaps','allCaps'].every(k=>e[k]===undefined);
  message((guard.uniform===true||flatten)&&!guard.animated,'TEXT_STYLING_OR_VALUE_CHANGED');
  if(flatten)return {before:guard,requested:e,collapsesMixedStyles:true};
  message((!e.fontName||guard.fontNameEditable)&&(!e.fontSize||guard.fontSizeEditable)&&
    (['bold','italic','allCaps','smallCaps'].every(k=>e[k]===undefined)||guard.styleEditable),'TEXT_CONTROL_LOCKED');
 }
 if(e.mode==='apply-chain'){
  validateRecipe(data);
  message(clip.type===data.type,'EFFECT_TRACK_TYPE_MISMATCH');
  const differences=Object.keys(guard.geometry).filter(k=>guard.geometry[k]!==data.geometry[k]);
  const unreadable=data.effects.flatMap(v=>v.parameters.filter(r=>r.unreadable).map(r=>[v.name,r.name]));
  for(const v of data.effects)for(const r of v.parameters)if(r.animated&&!r.unreadable)
   for(const k of r.keys)message(BigInt(k.offsetTicks)>=0n&&BigInt(k.offsetTicks)<=BigInt(guard.geometry.durationTicks),'KEY_OUTSIDE_DESTINATION');
  return {differences,unreadable,eligible:(!differences.length||e.allowDifferentGeometry===true)&&(!unreadable.length||e.allowMissingControls===true),
    append:data.effects.map(v=>v.matchName)};
 }
 if(e.mode==='reorder-effects'){
  const first=Math.min(...e.order),last=first+e.order.length-1;
  message(e.order.every(i=>i>=first&&i<=last&&guard.effects[i]&&!guard.effects[i].intrinsic),'ONLY_CONTIGUOUS_NONINTRINSIC_EFFECTS_MAY_MOVE');
 }
 if(e.mode==='bypass-effect'){
  const fx=guard.effects[e.componentIndex];
  message(fx&&!fx.intrinsic&&fx.parameters.some(r=>/^bypass$/i.test(r.name)&&!r.animated&&[true,false,0,1].includes(r.value)),'BYPASS_NOT_EXPOSED');
 }
 return {before:guard,requested:e,master:e.mode==='label'};
}
async function execute(store,host,uxp,p){
 let unlock,record,file;
 try{
  target(p);const action=p.action,t=p.target,write=['apply','set-proxy','save-chain'].includes(action);
  message(write||['inspect','preview','proxy-status'].includes(action),'INVALID_ADVANCED_ACTION');
  if(p.fixtureTest!==undefined)return require('./qe-speed-fixture.cjs').execute(store,host,p);
  if(store.useJobPaths)policy.allowed(t.projectPath,write?'edit':'read');
  unlock=store.lock();
  const call=async(a,input={})=>{const out=await host(a,{target:t,...input});message(out?.ok,out?.code||'HOST_UNAVAILABLE');return out;};
  const begin=(cp,extra={})=>{
   record={kind:'pr-advanced',status:'applying',stage:'dispatching',request:p,operationId:p.operationId,fingerprint:hash(p),checkpointId:cp?.checkpointId,...extra};
   atomic(file,record);
  };
  const finish=result=>{
   record.result={...result,operationId:p.operationId,verified:true,checkpointId:record.checkpointId};
   record.status=record.stage='complete';atomic(file,record);return {status:'success',...record.result};
  };
  if(write){
   message(name(p.operationId),'OPERATION_ID_REQUIRED');
   file=store.journal(t,p.operationId);
   const prior=read(file);
   if(prior){
    message(prior.kind==='pr-advanced'&&prior.fingerprint===hash(p),'OPERATION_CONFLICT');
    message(prior.status==='complete','RECOVERY_REQUIRED');
    return {status:'success',...prior.result,replayed:true,historicalReceipt:true};
   }
  }
  if(action==='set-proxy'||action==='proxy-status'){
   const current=await call('advancedProxy',{action:'proxy-status'});
   if(!write)return {status:'success',...current};
   message(typeof p.enabled==='boolean'&&typeof p.expected==='boolean'&&p.expected===current.enabled,'PROXY_MODE_CHANGED');
   begin(null,{previous:current.enabled});
   return finish(await call('advancedProxy',{action,enabled:p.enabled,expected:p.expected}));
  }
  const state=()=>call('advancedRead'),mode=action==='inspect'?p.mode:action==='save-chain'?'effects':valid(p.edit).mode;
  if(action==='inspect'){
   message(['timeline','effects','text','transcript','multicam'].includes(mode),'INVALID_INSPECT_MODE');
   if(mode==='timeline')return {status:'success',...await state()};
   if(mode==='multicam')return {status:'success',...await call('advancedMulticam',{nodeId:p.nodeId})};
   if(mode==='text')message(index(p.componentIndex)&&index(p.propertyIndex),'TEXT_PARAMETER_REQUIRED');
  }
  const readOnly=['inspect','save-chain'].includes(action);
  // On 27.0 a successful UXP write can blank the template and break future reads.
  // Fail before preview, checkpoint or transaction. A single-run CEP edit is separate.
  if(!readOnly&&mode==='text'&&/^27\.0(?:\.|$)/.test(uxp.heartbeat?.()?.hostVersion||''))
    throw Error('MOGRT_UXP_27_0_UNSAFE_USE_TEMPLATE_CONTROL');
  const e=readOnly?{mode,nodeId:p.nodeId,componentIndex:p.componentIndex,propertyIndex:p.propertyIndex,locale:p.locale}:p.edit;
  const cep=native.has(mode),qe=mode==='speed'&&e.useQE===true;
  const stamp=source=>{
   const st=fs.statSync(source,{bigint:true});
   message(st.isFile()&&st.size>0n,'QE_SPEED_SOURCE_REQUIRED');
   return [st.dev,st.ino,st.size,st.mtimeNs].join(':');
  };
  let data;
  if(!readOnly&&['apply-chain','transcript'].includes(mode)){
   message(typeof p.sourcePath==='string'&&path.isAbsolute(p.sourcePath)&&/\.json$/i.test(p.sourcePath),'LOCAL_JSON_REQUIRED');
   const input=store.useJobPaths?policy.allowed(p.sourcePath,'read'):p.sourcePath;
   message(fs.statSync(input).isFile()&&fs.statSync(input).size<=360000,'SOURCE_JSON_SIZE_LIMIT');
   data=JSON.parse(fs.readFileSync(input,'utf8').replace(/^\uFEFF/,''));
  }else message(!p.sourcePath,'UNEXPECTED_SOURCE_PATH');
  const inspect=async()=>{
   if(mode==='speed'){
    const snap=await state(),work=speed.plan(snap,e),clips=[];
    for(const nodeId of work.nodeIds){
     const context=await call('advancedContext',{nodeId});
     message(!context.shared&&!context.locked&&context.clip?.expected?.sourcePath,'SPEED_SOURCE_REQUIRED');
     clips.push(context.clip);
    }
    if(qe){
     const video=speed.qePair(snap,work),source=clips[0].expected.sourcePath;
     message(name(t.documentId)&&clips.every(c=>c.expected.sourcePath===source),'QE_SPEED_SOURCE_REQUIRED');
     const request={mode:'qe-linked-speed',useQE:true,videoId:video.nodeId,source,nodeIds:work.nodeIds,
      rate:work.rate,durationTicks:work.durationTicks,reversed:work.reversed,maintainAudioPitch:false,rippleEdit:false};
     const payload={expected:snap,work:request};
     message(Buffer.byteLength(JSON.stringify(payload))<750000,'COMPOUND_TIMELINE_TOO_LARGE');
     const guard=await call('advancedApply',{...payload,write:false});
      const eligible=guard.ready===true&&require('../../shared/build-matrix.cjs').qeLinkedSpeedSupported(guard.build,uxp?.heartbeat?.()?.workerVersion,work,{projectPath:t.projectPath});
     let mediaStamp;
     if(eligible){
      if(store.useJobPaths)policy.allowed(source,'read');
      message(path.isAbsolute(source),'QE_SPEED_SOURCE_REQUIRED');
      mediaStamp=stamp(source);
      speed.qeMedia(await require('./media.cjs').probeFile(store.root,source),video,snap.timebase);
      message(stamp(source)===mediaStamp,'MEDIA_SOURCE_CHANGED');
     }
     return {snap,payload,guard,clips,mediaStamp,work:{...work,eligible,adapter:'qe-linked-speed',undocumented:true,
       build:guard.build,reason:eligible?null:guard.reason||(guard.ready?'QE_SPEED_BUILD_UNQUALIFIED':'QE_SIGNATURE_UNVERIFIED')}};
    }
    const payload={target:t,edit:e,clips,work};
    const guard=await uxp.call('advanced',payload);
    return {snap,payload,guard,work:{...work,eligible:!!guard.supported,capabilities:guard.capabilities,
     reason:guard.supported?null:guard.reason||'CLIP_SPEED_API_UNAVAILABLE'}};
   }
   if(cep){
    const snap=await state();message(!snap.shared,'SHARED_PROJECT_OWNERSHIP_REQUIRED');
    const captions=['ripple-trim','close-gaps','nest','multicam-angles'].includes(mode)?
      (await uxp.call('editor',{target:t,action:'captions',limit:1})).count:null;
    const work=plan({...snap,captions},e);
    message(Buffer.byteLength(JSON.stringify({snap,work}))<750000,'COMPOUND_TIMELINE_TOO_LARGE');
    return {snap,captions,work};
   }
   const version=uxp.heartbeat?.()?.workerVersion;
   if(version&&!require('../../shared/build-matrix.cjs').workerAtLeast(version,'0.5.6'))throw Error('ADVANCED_UXP_0_5_6_REQUIRED');
   const context=await call('advancedContext',{nodeId:e.nodeId,track:e.track,type:e.type});
   if(!readOnly)message(!context.locked&&!context.shared,'LOCKED_TRACK_OR_SHARED_PROJECT');
   const payload={target:t,edit:e,clip:context.clip};
   const guard=await uxp.call('advanced',payload);
   message(guard&&Buffer.byteLength(JSON.stringify(guard))<=480000,'ADVANCED_SNAPSHOT_LIMIT');
   return {context,payload,guard,work:readOnly?null:preflight(e,guard,context.clip,data)};
  };
  const before=await inspect();
  if(action==='inspect')return {status:'success',...before.guard};
  if(action==='save-chain'){
   const fx=before.guard.effects;
   message(Array.isArray(p.indices)&&p.indices.length&&p.indices.length<=32&&p.indices.every(i=>index(i)&&fx[i])&&new Set(p.indices).size===p.indices.length,'EFFECT_SELECTION_REQUIRED');
   message(path.isAbsolute(p.outputPath)&&/\.json$/i.test(p.outputPath)&&!fs.existsSync(p.outputPath),'NEW_JSON_PATH_REQUIRED');
   const outputPath=store.useJobPaths?policy.allowed(p.outputPath,'export',true):p.outputPath;
   const recipe=validateRecipe({format:'sk-effects-v1',type:before.context.clip.type,geometry:before.guard.geometry,
     effects:p.indices.map(i=>fx[i]),worker:uxp.heartbeat?.()?.workerVersion||null});
   const bytes=Buffer.from(JSON.stringify(recipe,null,2),'utf8');
   message(bytes.length<=360000,'EFFECT_RECIPE_SIZE');
   begin(null,{recipeRevision:hash(recipe)});
   fs.writeFileSync(outputPath,bytes,{flag:'wx'});
   message(hash(JSON.parse(fs.readFileSync(outputPath,'utf8')))===hash(recipe),'EFFECT_FILE_READBACK_FAILED');
   return finish({outputPath,saved:false,recipeRevision:hash(recipe),count:recipe.effects.length});
  }
  const previewRevision=hash({target:t,edit:e,before,data});
  if(action==='preview')return {status:'success',previewRevision,mode,plan:before.work,eligible:before.work?.eligible!==false};
  message(previewRevision===p.previewRevision&&before.work?.eligible!==false,'PREVIEW_REQUIRED_OR_CHANGED');
  const tree=await call('projectTree',{projectPath:t.projectPath});
  message(tree.project.dirty!==true,'SAVE_PROJECT_BEFORE_EDIT');
  if(qe)message(tree.project.documentId===t.documentId&&tree.project.activeSequenceId===t.sequenceId&&
   tree.project.projectCount===1,'QE_SPEED_PROJECT_CHANGED');
  const cp=store.checkpoint?.(t.projectPath,p.operationId,tree);
  message(hash(await inspect())===hash(before),'TARGET_CHANGED_DURING_CHECKPOINT');
  if(qe)message(cp?.checkpointId&&cp.disk?.sha256===require('./persistence.cjs').snapshot(t.projectPath).sha256,'QE_CHECKPOINT_UNVERIFIED');
  begin(cp,qe?{before:before.snap,probe:before.guard,work:before.work}:{});
  const result=qe?await call('advancedApply',{...before.payload,write:true}):
   cep?await call('advancedApply',{expected:before.snap,work:before.work}):
   await uxp.call('advanced',{...before.payload,write:true,data,guard:before.guard,operationId:p.operationId});
  record.stage='appliedInMemory';record.receipt=result;atomic(file,record);
  const recheck=async()=>{
   if(mode==='speed'){
    const after=await state();
    if(qe){
     const source=before.payload.work.source;
     result.readback=after.items.filter(row=>before.work.nodeIds.includes(row.nodeId));
     atomic(file,record);
     message(result.accepted===true,result.code||'QE_SET_SPEED_REJECTED');
     speed.verifyQE(before.snap,after,before.work);
     Object.assign(result,{adapter:before.work.adapter,build:before.guard.build,undocumented:true,
      rate:result.readback[0].speed,reversed:result.readback[0].reversed,maintainAudioPitchRequested:false});
     message(stamp(source)===before.mediaStamp,'MEDIA_SOURCE_CHANGED');
     for(const nodeId of before.work.nodeIds){
      const context=await call('advancedContext',{nodeId});
      message(context.clip?.expected?.sourcePath===source,'QE_SPEED_SOURCE_CHANGED');
     }
    }else speed.verify(before.snap,after,before.work);
    return hash(after);
   }
   if(cep){const after=await state();verify(before.snap,after,before.work,result);return hash(after);}
   const confirmed=await uxp.call('advanced',before.payload);
   message(hash(confirmed)===hash(result),'ADVANCED_RESULT_CHANGED');
   const now=await call('advancedContext',{nodeId:e.nodeId,track:e.track,type:e.type});
   message(hash(now.clip||null)===hash(before.context.clip||null),'TARGET_CLIP_CHANGED');
   return hash(confirmed);
  };
  const revision=await recheck();
  const saved=await call('save',{operationId:p.operationId});
  if(qe)message(saved.saveEvidence?.documentId===t.documentId&&saved.saveEvidence?.after?.sha256&&
   saved.saveEvidence.after.sha256!==cp.disk.sha256,'QE_SAVE_UNVERIFIED');
  message(!store.useJobPaths||saved.saveEvidence,'SAVE_UNVERIFIED');
  record.saveEvidence=saved.saveEvidence;record.stage='saved';atomic(file,record);
  message(await recheck()===revision,'ADVANCED_SAVE_READBACK_FAILED');
  return finish({saved:true,mode,revision,changed:before.work.changes?.length||1,...result});
 }catch(err){
  const code=err.code||err.message;
  if(record?.work?.adapter==='qe-linked-speed'){
   // The host may have changed one or both clips before the failure. Keep
   // the original checkpoint and never replay an unverified write.
   record.status='uncertain';record.code=code;record.reconciliationRequired=true;
   try{atomic(file,record);}catch{ /* The pre-dispatch journal already blocks replay. */ }
   return {status:'uncertain',code,stage:record.stage,checkpointId:record.checkpointId,reconciliationRequired:true};
  }
  return {status:record?'uncertain':'error',code,stage:record?.stage,checkpointId:record?.checkpointId};
 }
 finally{unlock?.();}
}
module.exports={valid,execute,validateRecipe,preflight};
