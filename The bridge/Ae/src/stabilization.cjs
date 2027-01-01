'use strict';
const {createHash}=require('node:crypto');
const {signature}=require('./receipts.cjs');
function fingerprint(data,file){
 const {target,controls}=data;
 // An intentionally hidden warning or an overlay can make a busy frame look usable.
 const hidden=controls.some(c=>/^ADBE SubspaceStabilizer-(?:0026|0280)$/.test(c.id)&&c.value!==0&&c.value!==false);
 if(hidden||!file?.sha256||data.effectIndex==null||!target.enabled||!target.warpEnabled||!target.effectsActive||
   target.otherEffects.length||target.maskCount||target.remapped||target.proxy||target.parentId||
   controls.some(c=>c.keys||c.expression)||target.transform?.some(c=>c[2]||c[3]))return null;
 // Avoid localized labels. Include disabled states, crop, bounds, dimensions, frame rates and every readable control.
 const facts={target,effectIndex:data.effectIndex,source:file.sha256,settings:controls.map(c=>[c.id,c.value,c.unavailable])};
 return createHash('sha256').update(JSON.stringify(facts)).digest('hex');
}

const ensure=(value,why)=>{if(!value)throw Error(why)};
const jobs=require('../../shared/workspace.cjs');
const receipts=require('./receipts.cjs');
const digest=obj=>createHash('sha256').update(JSON.stringify(obj)).digest('hex');
function cue(s){
 if(!s?.effectIndex)return 'missing';
 const labels=s.controls.map(x=>String(x.label||'').trim());
 if(labels.some(x=>/\banalysis failed\b|\bstabili[sz]ation failed\b|\bunable to (?:stabili[sz]e|analy[sz]e)\b|\bno frames to analy[sz]e\b/i.test(x)))return 'reported-failure';
 if(labels.some(x=>/\banaly[sz]ing\b|\bstabili[sz]ing\b|\b\d+\s*of\s*\d+\s*frames\b/i.test(x)))return 'reported-busy';
 return 'no-terminal-signal';
}
function snapshot(s,file){
 const {warpEnabled,...media}=s.target;
 ensure(file?.sha256&&s.layerCount===1&&media.enabled&&media.effectsActive&&!media.otherEffects.length&&
   !media.maskCount&&!media.remapped&&!media.proxy&&!media.parentId&&!media.threeD&&!media.transform?.some(c=>c[2]||c[3]),
   'ISOLATED_WARP_TARGET_REQUIRED');
 const state=s.effectIndex==null?'missing':fingerprint(s,file);
 ensure(state,'UNSUPPORTED_WARP_TARGET');
 return {media:digest({media,file:file.sha256}),effect:state,cue:cue(s)};
}
async function capture(server,input){
 const request={projectPath:input.projectPath,compId:input.compId,layerId:input.stabilizationLayerId};
 const {stabilization:s}=await server.host.command('stabilizationStatus',request);
 ensure(s?.target.path&&s.target.compId===request.compId&&s.target.layerId===request.layerId,'STABILIZATION_TARGET_CHANGED');
 return snapshot(s,await signature(s.target.path));
}
async function certify(server,s,p,file){
 const ids=p.settings.receipts,times=p.settings.times;
 const target={projectPath:p.projectPath,sequenceId:'AE-COMP-'+p.compId};
 const load=(id,kind)=>{
  const row=server.storage.read(server.store.journal(target,id,false));
  ensure(row?.operationId===id&&row.kind===kind&&row.status==='complete'&&row.stage==='complete'&&
    row.target.sequenceId===target.sequenceId&&jobs.equal(row.target.projectPath,target.projectPath)&&row.after?.documentInstance&&
    row.before.documentInstance===row.after.documentInstance,'STABILIZATION_RECEIPT_REQUIRED');
  return row;
 };
 const before=load(ids.before,'preview'),started=load(ids.started,'stabilizeLayer'),after=load(ids.after,'preview'),restored=load(ids.restored,'preview');
 const current=await server.state(),stamp=snapshot(s,file),initial=before.after.documentInstance;
 ensure(stamp.effect!=='missing'&&started.result?.effectAdded===true&&started.result.stabilization?.target?.layerId===p.layerId&&
  started.result.stabilization.target.compId===p.compId&&started.after.documentInstance===initial&&after.after.documentInstance===initial&&
  restored.after.documentInstance!==initial&&restored.after.documentInstance===current.documentInstance&&
  current.revision===restored.after.revision&&jobs.equal(current.projectPath,target.projectPath),'STABILIZATION_INSTANCE_CHANGED');
 const rows=[before,started,after,restored];
 ensure(rows.every((v,i)=>!i||Date.parse(rows[i-1].updatedAt)<=Date.parse(v.startedAt)),'STABILIZATION_RECEIPT_ORDER');
 const images=new Set(),manifest=createHash('sha256');
 for(const [group,row] of [before,after,restored].entries()){
   const warp=row.result.warp,frames=row.result.frames;
   ensure(warp?.media===stamp.media&&warp.effect===(group===0?'missing':stamp.effect)&&
    row.changeVerified===true&&
    row.persistence==='artifactVerified'&&frames?.length===times.length&&row.artifacts?.length===times.length,
    'STABILIZATION_BATCH_NOT_VERIFIED');
   for(const [i,a] of row.artifacts.entries()){
    const match=frames[i];
    ensure(Math.abs(match.at-times[i])<1e-6&&jobs.equal(a.file,match.outputPath)&&
       (group===2||jobs.equal(a.file,p.sources[group*times.length+i]))&&!images.has(a.file.toLowerCase()),'STABILIZATION_SAMPLE_MISMATCH');
    images.add(a.file.toLowerCase());
    if(group<2)manifest.update(Buffer.from(a.sha256,'hex'));
    if(group===2)ensure(a.sha256===after.artifacts[i].sha256,'STABILIZATION_REOPEN_MISMATCH');
   }
   await receipts.verify(server,row);
 }
 if(s.outputEvidence.usable)ensure(s.outputEvidence.inputSha256===manifest.digest('hex'),'STABILIZATION_EVIDENCE_CHANGED');
 const state=await server.state();
 ensure(state.documentInstance===current.documentInstance&&state.revision===current.revision,'STABILIZATION_CHECK_CHANGED');
 const v=s.outputEvidence,blocked=[after.result.warp.cue,restored.result.warp.cue,stamp.cue].find(x=>['reported-busy','reported-failure'].includes(x));
 const stable=v.usable&&!v.baselineMeasurable&&v.after.jitterRmsPx<=.6&&v.after.localError95Px<=(p.settings.maxErrorPx??1.5)&&
  v.after.maxZoom<=(p.settings.maxZoom??1.15)&&v.panErrorPx<=4;
 const changedFrames=after.artifacts.filter((a,i)=>a.sha256!==before.artifacts[i].sha256).length;
 const verdict=blocked?blocked:v.reason==='WARP_PROGRESS_BANNER'?'analyzing':v.reason==='WARP_WARNING_BANNER'?'warning':!v.usable?'insufficient-evidence':v.improved&&changedFrames?'stabilized':stable?'steady':'quality-rejected';
 return {verdict,renderedResultVerified:verdict==='stabilized'||verdict==='steady',reopened:true,identicalFrames:times.length,
  changedFrames,nativeCompletionVerified:false,
  started:true,internalStatus:stamp.cue,operationIds:ids};
}
async function observation(data,p,server){
 if(data.stabilization){
  data.stabilization.nativeSignal=cue(data.stabilization);
  data.stabilization.outputVerified=false;
 }
 if(!p.verifySource&&!p.expectedFingerprint)return data;
 const s=data.stabilization;
 const file=s.target.path?await signature(s.target.path):null;
 s.fingerprint=fingerprint(s,file);
 if(p.expectedFingerprint&&s.fingerprint!==p.expectedFingerprint){
   s.state='invalidated';s.analysisVerified=false;
 }else if(p.settings){
   s.outputEvidence={...await evidence(s,p),sourceObservation:s.fingerprint};
   // Native completion and rendered quality are independent facts.
   if(s.nativeSignal==='reported-failure'||s.nativeSignal==='reported-busy')s.state=s.nativeSignal;
   else if(s.outputEvidence.reason==='WARP_PROGRESS_BANNER')s.state='analyzing';
   else if(s.outputEvidence.reason==='WARP_WARNING_BANNER')s.state='warning';
   else if(!s.outputEvidence.usable)s.state='insufficient-evidence';
   else if(s.outputEvidence.improved)s.state='measured-improvement';
   s.analysisVerified=false;
   if(p.settings.receipts){
    const check=s.completion=await certify(server,s,p,file);
    s.outputVerified=check.renderedResultVerified;
    s.state=check.verdict;
   }
 }
 return data;
}
function evidence(s,p){
 const {inPoint,outPoint,width,height}=s.target,times=p.settings.times;
 if(!s.fingerprint||times[0]<inPoint-.0001||times.at(-1)>=outPoint||
   times.at(-1)-times[0]<(outPoint-inPoint)*.75)throw Error('INCOMPLETE_STABILIZATION_COVERAGE');
 return measure({...p.settings,width,height,sources:p.sources});
}
async function banners(frames,width,height){
 const result=await measure({mode:'banners',width,height,sources:frames.map(v=>v.outputPath)});
 if(!Array.isArray(result.banners))throw Error('BANNER_INSPECTION_UNAVAILABLE');
 return result.banners;
}
function measure(payload){
 const path=require('node:path'),fs=require('node:fs'),{execFile}=require('node:child_process');
 const base=path.join(__dirname,'..'),python=path.join(base,'env','Scripts','python.exe');
 if(!fs.existsSync(python))throw Error('CAMERA_ENV_NOT_INSTALLED');
 return new Promise((resolve,reject)=>{
  const child=execFile(python,['-I','-B','-X','utf8',path.join(base,'measure_warp.py')],
    {windowsHide:true,maxBuffer:1024*1024,timeout:120000},(err,out)=>{
     if(err)return reject(Error('STABILIZATION_MEASUREMENT_FAILED'));
     try{const result=JSON.parse(out);
       if(payload.mode==='banners')return resolve(result);
       if(result.samples!==payload.times.length||typeof result.usable!=='boolean')throw Error();
       resolve(result);}catch{reject(Error('INVALID_STABILIZATION_EVIDENCE'));}
    });
  child.stdin.on('error',()=>reject(Error('STABILIZATION_MEASUREMENT_FAILED')));
  child.stdin.end(JSON.stringify(payload));
 });
}
module.exports={fingerprint,observation,evidence,capture,snapshot,certify,cue,banners};
