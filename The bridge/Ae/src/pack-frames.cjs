'use strict';
// Convert one verified, numbered AE image render to an editable ProRes intermediate.
// No Adobe launch, filename inference from a comp name, queue operation or audio synthesis.
const fs=require('node:fs'),path=require('node:path');
const exec=require('node:util').promisify(require('node:child_process').execFile);
const {Store,hash,read,atomic}=require('../../Pr/src/store.cjs');
const seq=require('./render-sequence.cjs'),delivery=require('../../Me/delivery.cjs');
const jobs=require('../../shared/workspace.cjs'),policy=require('../../shared/policy.cjs');
function ensure(ok,code){if(!ok)throw Error(code);}
function inputs(p){
 ensure(path.isAbsolute(p.projectPath||'')&&/\.aep$/i.test(p.projectPath)&&Number.isSafeInteger(p.compId)&&p.compId>0,
   'RENDER_TARGET_REQUIRED');
 ensure(typeof p.renderOperationId==='string'&&p.renderOperationId.length>0&&p.renderOperationId.length<=200&&
   typeof p.operationId==='string'&&p.operationId.length>0&&p.operationId.length<=200&&p.operationId!==p.renderOperationId,
   'RENDER_OPERATION_REQUIRED');
 ensure(path.isAbsolute(p.outputPath||'')&&/\.mov$/i.test(p.outputPath),'PRORES_MOV_REQUIRED');
 return {projectPath:p.projectPath,sequenceId:'AE-COMP-'+p.compId};
}
function verifyRecord(record,p,target){
 const r=record?.result,fmt=record?.snapshot?.format;
 ensure(record?.kind==='render'&&record.imageSequence===true&&record.status==='complete'&&record.stage==='complete'&&
   record.changeVerified===true&&r?.verified===true&&r.persistence==='artifactVerified','VERIFIED_IMAGE_RENDER_REQUIRED');
 ensure(record.operationId===p.renderOperationId&&record.target?.sequenceId===target.sequenceId&&
   jobs.equal(record.target.projectPath,target.projectPath)&&r.composition?.id===p.compId&&
   jobs.equal(r.outputPath,record.outputPath)&&r.projectSha256===record.snapshot?.sourceHash&&
   /^[a-f0-9]{64}$/.test(r.sha256)&&(!p.sourceSha256||p.sourceSha256===r.sha256),'RENDER_TARGET_MISMATCH');
 ensure(['tif','png'].includes(fmt?.frameExtension)&&Number.isSafeInteger(fmt.first)&&fmt.first>=0&&
   Number.isSafeInteger(fmt.frames)&&fmt.frames>0&&fmt.frames===r.frames&&fmt.last===fmt.first+fmt.frames-1&&
   Number.isFinite(fmt.fps)&&fmt.fps>0&&fmt.fps<=999&&fmt.fps===r.media?.fps&&r.media?.audioStreams===0&&
   r.composition.pixelAspect===1&&r.composition.width===r.media.width&&r.composition.height===r.media.height&&
   typeof r.media.hasAlpha==='boolean'&&Array.isArray(record.artifacts)&&record.artifacts.length===fmt.frames,
   'FRAME_PACK_FORMAT_UNVERIFIED');
 return {result:r,format:fmt};
}
async function verifiedFrames(record,p,target,access=policy){
 const {result:r,format}=verifyRecord(record,p,target);
 const folder=access.allowed(r.outputPath,'read');
 ensure(jobs.equal(folder,r.outputPath)&&fs.lstatSync(folder).isDirectory(),'RENDER_FOLDER_CHANGED');
 const list=seq.sequence(folder,format),rows=await seq.hashes(list);
 ensure(hash(rows)===r.sha256&&list.every((entry,i)=>jobs.equal(entry.file,record.artifacts[i].file)&&
   rows[i].sha256===record.artifacts[i].sha256&&rows[i].bytes===record.artifacts[i].size),'RENDER_OUTPUT_CHANGED');
 return {folder,format,result:r};
}
function args(folder,format,alpha,stage){
 // Escape literal percent signs in the directory. image2 interprets a pattern.
 const pattern=path.join(folder.replace(/%/g,'%%'),'frame_%06d.'+format.frameExtension);
 return ['-nostdin','-n','-hide_banner','-loglevel','error','-xerror','-threads','2','-framerate',String(format.fps),
   '-start_number',String(format.first),'-start_number_range','1','-i',pattern,'-map','0:v:0',
   '-frames:v',String(format.frames),'-an','-c:v','prores_ks','-profile:v',alpha?'4':'3','-pix_fmt',alpha?'yuva444p10le':'yuv422p10le',
   ...(alpha?['-alpha_bits','16']:[]),'-threads','2','-fps_mode','passthrough',stage];
}
function receipt(j,replayed=false){
 return {status:'success',verified:true,replayed,persistence:'artifactVerified',frameCount:j.rendered.frames,
   sourceSha256:j.source.sha256,sha256:j.sha256,compId:j.source.compId,outputPath:j.outputPath,...j.media,
   reportPath:j.report?.reportPath,warning:'VIDEO_ONLY_NO_AUDIO'};
}
async function run(p,preview=false){
 const target=inputs(p);
 const project=policy.allowed(p.projectPath,'export'),output=policy.allowed(p.outputPath,'export',true);
 ensure(jobs.equal(project,p.projectPath)&&jobs.equal(output,p.outputPath)&&!jobs.within(policy.root,output),
   'EXPORT_DESTINATION_CHANGED');
 const store=new Store(policy.root,{component:'aftereffects-bridge',useJobPaths:true});
 const rec=read(store.journal(target,p.renderOperationId,false));
 const {folder,format:f,result:r}=await verifiedFrames(rec,p,target);
 if(preview){
  ensure(!fs.existsSync(output),'EXPORT_OUTPUT_EXISTS');
  return {status:'success',preview:'verified image render',frameCount:f.frames,compId:p.compId,outputPath:output,dispatched:false};
 }
 const work=store.workspace(target,true),file=jobs.runtime(work,'me','intermediates',hash(p.operationId)+'.json');
 const fingerprint=hash({p,source:r.sha256}),old=read(file);
 if(old){
  ensure(old.fingerprint===fingerprint&&old.kind==='frame-intermediate'&&jobs.equal(old.outputPath,output),'OPERATION_CONFLICT');
  if(old.status==='ready')await delivery.deliver(store,file,old);
  ensure(old.status==='complete','RECOVERY_REQUIRED');
  ensure(await delivery.intact(old),'EXPORT_OUTPUT_CHANGED');
  return receipt(old,true);
 }
 ensure(!fs.existsSync(output),'EXPORT_OUTPUT_EXISTS');
 const ff=path.resolve(policy.root,read(path.join(policy.root,'Tools','tools.json')).ffmpeg);
 ensure(jobs.within(policy.root,ff)&&path.basename(ff).toLowerCase()==='ffmpeg.exe','INVALID_FFMPEG_TOOL');
 const j={kind:'frame-intermediate',status:'rendering',fingerprint,outputPath:output,
  request:{operationId:p.operationId,target,expect:{width:r.media.width,height:r.media.height,videoStreams:1,audioStreams:0,
   videoCodec:'prores',hasAlpha:r.media.hasAlpha,fps:f.fps}},
  source:{operationId:p.renderOperationId,sha256:r.sha256,projectSha256:r.projectSha256,compId:p.compId},
  rendered:{frames:f.frames,duration:f.frames/f.fps,fps:f.fps,requireExactFrames:true}};
 delivery.reserve(store,j);
 let created=false;
 try{
  const stage=jobs.stage(project,output,'render',store.jobOptions);
  j.renderPath=path.join(stage,path.basename(output));
  fs.mkdirSync(path.dirname(file),{recursive:true});
  fs.writeFileSync(file,JSON.stringify(j),{flag:'wx',flush:true});
  created=true;
  try{await exec(ff,args(folder,f,r.media.hasAlpha,j.renderPath),{windowsHide:true,maxBuffer:512*1024})}
  catch{throw Error('FRAME_PACK_ENCODING_FAILED')}
  await verifiedFrames(rec,p,target);
  ensure(jobs.equal(output,policy.allowed(output,'export',true)),'EXPORT_DESTINATION_CHANGED');
  await delivery.deliver(store,file,j);
  return receipt(j);
 }catch(error){
  if(!created)delivery.release(store,j);
  else if(!['ready','complete'].includes(j.status)){
   j.status='failed';j.code=/^[A-Z_]+$/.test(error.message)?error.message:'FRAME_PACK_FAILED';
   atomic(file,j);delivery.release(store,j);
  }
  throw error;
 }
}
module.exports={run,inputs,verifyRecord,verifiedFrames,args};
