'use strict';

const fs=require('fs'),path=require('path');
const {target}=require('./editing.cjs');
const {atomic,read,hash}=require('./store.cjs');
const {probeFile}=require('./media.cjs');

const active=new Set();
const delivery=require('../../Me/delivery.cjs');
const {fingerprint}=require('../../Me/presets.cjs');

function validate(p){
 target(p);
 if(!['start','status'].includes(p.action)||typeof p.operationId!=='string'||!p.operationId||p.operationId.length>200)throw Error('INVALID_EXPORT_REQUEST');
 if(p.action==='status')return;
 if(p.engine!==undefined&&!['cep','uxp'].includes(p.engine))throw Error('INVALID_EXPORT_ENGINE');
 if(p.engine==='uxp'&&p.range?.kind!=='full')throw Error('UXP_FULL_SEQUENCE_REQUIRED');
 if(typeof p.outputPath!=='string'||!path.isAbsolute(p.outputPath)||!path.extname(p.outputPath))throw Error('EXPORT_OUTPUT_PATH_REQUIRED');
 if(typeof p.presetPath!=='string'||!path.isAbsolute(p.presetPath)||path.extname(p.presetPath).toLowerCase()!=='.epr')throw Error('EXPORT_PRESET_REQUIRED');
 if(!p.range||!['full','in-out'].includes(p.range.kind))throw Error('INVALID_EXPORT_RANGE');
 if(p.range.kind==='in-out'&&(!Number.isFinite(p.range.start)||!Number.isFinite(p.range.end)||p.range.start<0||p.range.end<=p.range.start))throw Error('INVALID_EXPORT_RANGE');
 if(p.expect!==undefined){
  if(!p.expect||typeof p.expect!=='object'||Array.isArray(p.expect)||Object.keys(p.expect).some(key=>!['width','height','videoStreams','audioStreams','hasAlpha','fps','videoCodec','audioCodec','audioChannels','colorSpace','colorPrimaries','colorTransfer','colorRange'].includes(key)))throw Error('INVALID_EXPORT_EXPECTATIONS');
  for(const [key,value] of Object.entries(p.expect)){
   if(key.startsWith('color')){
    if(typeof value!=='string'||!/^[a-z0-9][a-z0-9_.-]{0,39}$/.test(value)||['unknown','unspecified','reserved','none'].includes(value)||
       key==='colorRange'&&!['pc','tv'].includes(value)||p.expect.videoStreams===0)throw Error('INVALID_EXPORT_EXPECTATIONS');
    continue;
   }
   if(key==='hasAlpha'&&typeof value==='boolean')continue;
   if(key==='fps'&&Number.isFinite(value)&&value>0)continue;
   if(key.endsWith('Codec')&&typeof value==='string'&&/^[\w.-]{1,64}$/.test(value))continue;
   if(['hasAlpha','fps'].includes(key)||key.endsWith('Codec'))throw Error('INVALID_EXPORT_EXPECTATIONS');
   const min=key.endsWith('Streams')?0:1;
   if(!Number.isInteger(value)||value<min)throw Error('INVALID_EXPORT_EXPECTATIONS');
  }
 }
}

function exists(file){
 try{fs.lstatSync(file);return true;}catch(e){if(e.code==='ENOENT')return false;throw e;}
}

function renderOutput(root,p){
 const parent=fs.realpathSync(path.dirname(p.outputPath)),toolbox=fs.realpathSync(root);
 const relative=path.relative(toolbox,parent);
 if(relative===''||(!path.isAbsolute(relative)&&relative!=='..'&&!relative.startsWith('..'+path.sep)))throw Error('EXPORT_OUTPUT_MUST_BE_OUTSIDE_TOOLBOX');
 if(!fs.statSync(p.presetPath).isFile())throw Error('PRESET_NOT_FILE');
 if(/[<>:"|?*\x00-\x1f]|[. ]$/.test(path.basename(p.outputPath)))throw Error('EXPORT_INVALID_FILENAME');
 return path.join(parent,path.basename(p.outputPath));
}

const {checkMedia}=delivery;
async function response(file,journal,replayed=false){
 const {operationId}=journal.request;
 if(journal.status==='complete'){
  if(!await delivery.intact(journal))return {status:'error',code:'EXPORT_OUTPUT_CHANGED',operationId};
  return {sha256:journal.sha256,presetSha256:journal.presetSha256,source:journal.source,warning:journal.warning,status:'success',phase:'complete',operationId,outputPath:journal.outputPath,verified:true,replayed,...journal.media,...journal.report,
   ...(journal.sidecarFolder?{sidecarFolder:journal.sidecarFolder}:{})};
 }
 if(journal.status==='failed')return {status:'error',phase:'failed',code:journal.code,details:journal.details,operationId,recoveryOutputPath:journal.renderPath};
 if(!active.has(file))return {status:'error',phase:'interrupted',code:'RECOVERY_REQUIRED',operationId,recoveryOutputPath:journal.renderPath};
 return {status:'pending',phase:journal.status,operationId,cancellable:false};
}
async function existing(store,file,journal,p,probe){
 if(journal.kind!=='production-export'||(p.action==='start'&&journal.fingerprint!==hash(p)))throw Error('OPERATION_CONFLICT');
 if(!active.has(file)&&['ready','verifying'].includes(journal.status)&&journal.rendered){
  active.add(file);
  try{await delivery.deliver(store,file,journal,probe);}finally{active.delete(file);}
 }
 return response(file,journal,p.action==='start');
}

async function run(store,host,file,journal,release,probe,uxp){
 const p=journal.request;
 try{
  journal.status='rendering';
  atomic(file,journal);
  fingerprint({...p,presetSha256:journal.presetSha256});
  const rendered=p.engine==='uxp'?await uxp.call('encoder',{target:p.target,presetPath:p.presetPath,outputPath:journal.renderPath}):await host('productionExport',{target:p.target,range:p.range,presetPath:p.presetPath,outputPath:journal.renderPath});
  if(!rendered.ok)throw Error(rendered.code||'EXPORT_FAILED');
  if(!Number.isFinite(rendered.duration)||rendered.duration<=0||!Number.isFinite(rendered.fps)||rendered.fps<=0||rendered.rangeRestored!==true)throw Error('INVALID_EXPORT_HOST_RECEIPT');
  journal.rendered=rendered;
  await delivery.deliver(store,file,journal,probe);
 }catch(e){
  if(e.recoverable)return;
  journal.details=e.details;
  delivery.release(store,journal);
  journal.status='failed';
  journal.code=e.code==='EEXIST'?'EXPORT_OUTPUT_EXISTS':(e.code||e.message);
  atomic(file,journal);
 }finally{
  active.delete(file);
  release();
 }
}

async function execute(store,host,p,probe=probeFile,uxp){
 let release;
 try{
  if(p.action==='measure-queue'){
   const proof=require('../../Me/queue-proof.cjs'),{closedEncoder}=require('../../shared/live-help.cjs');
   const group=p.target?.projectPath&&path.basename(path.dirname(p.target.projectPath));
   if(!/^pr-advanced-profiles-[a-zA-Z0-9]{6}$/.test(group)||p.testOnly!==true||
    p.target.projectPath!==path.join(store.root,'One time use things',group,'Fixture.prproj')||
    fs.realpathSync(p.target.projectPath)!==p.target.projectPath||p.operationId!==group+'-encoder-measurement'||
    path.basename(p.outputPath)!==group+'-uxp-queue.mp4'||p.range?.kind!=='full'||p.engine!=='uxp')throw Error('QUEUE_FIXTURE_REQUIRED');
   validate({...p,action:'start'});
   const file=store.journal(p.target,p.operationId);
   if(read(file))throw Error('REVIEW_EXISTING_QUEUE_MEASUREMENT');
   release=store.lock();
   const outputPath=renderOutput(store.root,p);
   if(exists(outputPath)||read(file))throw Error('QUEUE_FIXTURE_ALREADY_USED');
   const presetSha256=fingerprint(p);
   if(!p.presetSha256||presetSha256!==p.presetSha256)throw Error('PRESET_CHANGED');
   const source=await delivery.preflight(host,p);
   const state=closedEncoder();
   if(!require('../../shared/build-matrix.cjs').eligible(state.build))throw Error(state.code||'AME_BUILD_REQUIRED');
   const before=proof.verify(state.build);
   const receipt={kind:'encoder-probe',status:'unknown',target:p.target,operationId:p.operationId,outputPath,presetSha256,before,source};
   atomic(file,receipt);
   const observed=await uxp.call('encoder',{measureQueue:true,operationId:p.operationId,target:p.target,presetPath:p.presetPath,outputPath});
   const result={...receipt,status:'observed',observed};
   atomic(file,result);
   return result;
  }
  validate(p);
  const file=store.journal(p.target,p.operationId);
  const old=read(file);
  if(old)return await existing(store,file,old,p,probe);
  if(p.action==='status')throw Error('EXPORT_NOT_FOUND');
  release=store.lock();
  const locked=read(file);
  if(locked)return await existing(store,file,locked,p,probe);
  const outputPath=renderOutput(store.root,p);
  if(exists(outputPath))throw Error('EXPORT_OUTPUT_EXISTS');
  const identity=await delivery.preflight(host,p);
  const journal={kind:'production-export',status:'queued',request:p,outputPath,...identity,fingerprint:hash(p)};
  delivery.reserve(store,journal);
  try{
   const stage=require('../../shared/workspace.cjs').stage(store.useJobPaths?p.target.projectPath:null,outputPath,'render',store.jobOptions);
   journal.renderPath=path.join(stage,path.basename(outputPath));
   atomic(file,journal);
  }catch(e){delivery.release(store,journal);throw e;}
  active.add(file);
  void run(store,host,file,journal,release,probe,uxp).catch(()=>{});
  release=null;
  return {status:'pending',phase:journal.status,operationId:p.operationId,cancellable:false,...identity};
 }catch(e){
  return {status:'error',code:e.code||e.message};
 }finally{
  if(release)release();
 }
}

module.exports={execute,validate,renderOutput,checkMedia};
