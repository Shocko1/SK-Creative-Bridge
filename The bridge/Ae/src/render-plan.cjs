'use strict';
// A render owns a verified copy, a private staging directory and a single destination.
const fs=require('fs'),path=require('path');
const jobs=require('../../shared/workspace.cjs'),delivery=require('../../Me/delivery.cjs');
const output=require('./output.cjs'),{hash}=require('../../Pr/src/store.cjs');
function template(label,list){
 if(typeof label!=='string'||!label.trim()||/^\s*-|[\0\r\n]/.test(label))throw Error('INVALID_RENDER_ARGUMENT');
 if(list){
  if(!Array.isArray(list))throw Error('INVALID_TEMPLATE_LIST');
  if(list.filter(x=>x===label).length!==1)throw Error(list.includes(label)?'AMBIGUOUS_RENDER_TEMPLATE':'RENDER_TEMPLATE_NOT_FOUND');
 }
}
function plan(target,p){
 const comp=target?.composition;
 if(!comp||p.compId!==comp.id||!jobs.equal(target.projectPath,p.projectPath))throw Error('RENDER_TARGET_MISMATCH');
 if(!Number.isFinite(comp.fps)||comp.fps<=0||!Number.isFinite(comp.duration)||comp.duration<=0)
  throw Error('INVALID_RENDER_TIMING');
 const offset=target.displayStartFrame??0,frames=Math.round(comp.duration*comp.fps);
 const first=p.startFrame??offset,last=p.endFrame??(offset+frames-1);
 if(!Number.isSafeInteger(offset)||!Number.isSafeInteger(first)||!Number.isSafeInteger(last)||first<offset||
    first>last||last>=offset+frames||first<0)throw Error('INVALID_RENDER_RANGE');
 if(p.queueIndex!==undefined&&p.queueIndex!==target.queueIndex)throw Error('RENDER_QUEUE_TARGET_MISMATCH');
 if(target.queueIndex!=null&&(!Number.isSafeInteger(target.queueIndex)||target.queueIndex<=0))throw Error('INVALID_RENDER_QUEUE_INDEX');
 if(!target.queueIndex&&target.ambiguous)throw Error('RENDER_COMPOSITION_NAME_AMBIGUOUS');
 if(!target.queueIndex)template(comp.name);
 template(p.outputModule,target.outputModules);
 if(p.renderSettings!==undefined)template(p.renderSettings,target.renderTemplates);
 const args=target.queueIndex?['-rqindex',String(target.queueIndex)]:['-comp',comp.name];
 args.push('-s',String(first),'-e',String(last));
 if(p.renderSettings!==undefined)args.push('-RStemplate',p.renderSettings);
 args.push('-OMtemplate',p.outputModule);
 if(p.imageSequence&&path.extname(p.outputPath))throw Error('SEQUENCE_REQUIRES_NEW_DIRECTORY');
 if(p.expect&&Object.keys(p.expect).some(k=>!['width','height','videoStreams','audioStreams','hasAlpha','audioChannels','fps','videoCodec','audioCodec'].includes(k)))throw Error('INVALID_RENDER_EXPECTATION');
 return {first,last,frames:last-first+1,fps:comp.fps,duration:(last-first+1)/comp.fps,args,
    ...(p.imageSequence?{frameExtension:/^TIFF?\b/i.test(p.outputModule)?'tif':'png'}:{}),
    queueIndex:target.queueIndex??null,templateHash:hash([p.outputModule,p.renderSettings||''])};
}
async function mediaEvidence(files){
 if(!Array.isArray(files))throw Error('RENDER_MEDIA_NOT_CHECKED');
 const list=[];
 for(const file of [...new Set(files)].sort()){
  if(!path.isAbsolute(file)||!fs.lstatSync(file).isFile())throw Error('MISSING_RENDER_MEDIA');
  const before=fs.statSync(file);
  list.push({file,size:before.size,mtime:before.mtimeMs,sha256:await delivery.sha(file)});
 }
 return list;
}
async function unchanged(list){
 for(const e of list){
  if(!fs.existsSync(e.file))throw Error('RENDER_MEDIA_CHANGED');
  const s=fs.statSync(e.file);
  if(e.size!==s.size||e.mtime!==s.mtimeMs||await delivery.sha(e.file)!==e.sha256)throw Error('RENDER_MEDIA_CHANGED');
 }
}
async function snapshot(server,p,base){
 const before=await server.state();server.verifyProject(before,p.projectPath);
 if(before.dirty!==false||before.revision==null||!before.documentInstance)throw Error('SAVED_PROJECT_REQUIRED_FOR_RENDER');
 const source=await server.host.command('renderTarget',p);
 if(source.revision!==before.revision)throw Error('PROJECT_REVISION_MISMATCH');
 const format=plan(source,p);
 const dest=output.prepareNewFile(server.root,p.outputPath,path.extname(p.outputPath).toLowerCase());
 const stage=jobs.stage(p.projectPath,dest,'render',{...server.store.jobOptions,box:server.root});
 const renderPath=path.join(stage,p.imageSequence?'frame_[######].'+format.frameExtension:path.basename(dest));
 const dir=jobs.safe(server.store.workspace(base,true),'SK Temporary','Render Snapshots');
 fs.mkdirSync(dir,{recursive:true});
 const copy=jobs.safe(dir,hash(p.operationId)+'.aep');
 const sourceHash=await delivery.sha(p.projectPath);
 fs.copyFileSync(p.projectPath,copy,fs.constants.COPYFILE_EXCL);
 if(await delivery.sha(copy)!==sourceHash||await delivery.sha(p.projectPath)!==sourceHash)throw Error('RENDER_SNAPSHOT_CHANGED');
 const files=await mediaEvidence(source.media);
 const after=await server.state();
 if(after.dirty!==false||after.revision!==before.revision||after.documentInstance!==before.documentInstance||
    !after.projectPath||!jobs.equal(after.projectPath,p.projectPath)||await delivery.sha(p.projectPath)!==sourceHash)
  throw Error('RENDER_SOURCE_CHANGED');
 return {sourceHash,copy,format,renderPath,source,files,after};
}
module.exports={plan,template,snapshot,unchanged,mediaEvidence};
