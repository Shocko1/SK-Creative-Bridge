'use strict';
const fs=require('fs'),path=require('path'),crypto=require('crypto');
const {snapshot}=require('./persistence.cjs'),{hash,read,atomic}=require('./store.cjs');
function resolveProject(file){
 if(typeof file!=='string'||!path.isAbsolute(file)||path.extname(file).toLowerCase()!=='.prproj')throw Error('INVALID_PROJECT_PATH');
 const project=fs.realpathSync(file);
 if(path.extname(project).toLowerCase()!=='.prproj'||!fs.statSync(project).isFile())throw Error('INVALID_PROJECT_PATH');
 return project;
}
function directory(project,create){
 const jobs=require('../../shared/workspace.cjs');
 const dir=jobs.safe(jobs.job(project),'SK Checkpoints');
 if(create&&!fs.existsSync(dir))fs.mkdirSync(dir);
 if(fs.existsSync(dir)&&(!fs.lstatSync(dir).isDirectory()||fs.realpathSync(dir)!==dir))throw Error('INVALID_CHECKPOINT_DIRECTORY');
 return dir;
}
function copy(source,out,expected){
 if(snapshot(source).sha256!==expected)throw Error('CHECKPOINT_CHANGED');
 fs.copyFileSync(source,out,fs.constants.COPYFILE_EXCL);
 if(snapshot(out).sha256!==expected)throw Error('CHECKPOINT_COPY_UNVERIFIED');
}
function checkpoint(projectPath,operationId,tree){
 const project=resolveProject(projectPath),dir=directory(project,true);
 const id=Date.now()+'-'+crypto.randomBytes(8).toString('hex');
 const disk=snapshot(project);
 const meta={schemaVersion:1,checkpointId:id,createdAt:new Date().toISOString(),pinned:true,projectPath:project,operationId,
  documentId:tree.project.documentId,disk,liveTreeRevision:hash(tree.items),dirty:tree.project.dirty??null,
  liveReferences:tree.items.filter(i=>i.mediaPath).map(i=>({itemId:i.id,mediaPath:i.mediaPath}))};
 copy(project,path.join(dir,id+'.prproj'),disk.sha256);
 atomic(path.join(dir,id+'.meta.json'),meta);
 return meta;
}
async function execute(store,host,p){
 let release;
 try{
  if(!['create','list','inspect','restore'].includes(p?.action))throw Error('INVALID_HISTORY_ACTION');
  const project=resolveProject(p.projectPath),dir=directory(project,false);
  const oldDir=path.join(path.dirname(project),'.sk-checkpoints');
  const dirs=[dir];
  if(fs.existsSync(oldDir)&&fs.lstatSync(oldDir).isDirectory()&&fs.realpathSync(oldDir)===oldDir)dirs.push(oldDir);
  const locate=id=>dirs.find(d=>fs.existsSync(path.join(d,id+'.meta.json')))||dir;
  release=store.lock();
  if(p.action==='create'){
   if(!p.operationId||typeof p.operationId!=='string'||p.operationId.length>200)throw Error('INVALID_OPERATION_ID');
   const request={projectPath:project,operationId:p.operationId,documentId:p.documentId||null};
   const file=store.journal({projectPath:project,sequenceId:'history'},p.operationId),old=read(file);
   if(old){
    if(hash(request)!==old.fingerprint)throw Error('OPERATION_CONFLICT');
    if(old.status!=='complete')throw Error('RECOVERY_REQUIRED');
    if(snapshot(path.join(locate(old.checkpointId),old.checkpointId+'.prproj')).sha256!==old.sha256)throw Error('CHECKPOINT_CHANGED');
    return {status:'success',checkpointId:old.checkpointId,replayed:true};
   }
   const tree=await host('projectTree',request);
   if(!tree.ok)throw Error(tree.code);
   const journal={kind:'history',status:'applying',fingerprint:hash(request),request};
   atomic(file,journal);
   const saved=checkpoint(project,p.operationId,tree);
   atomic(file,{...journal,checkpointId:saved.checkpointId,sha256:saved.disk.sha256,status:'complete'});
   return {status:'success',checkpointId:saved.checkpointId,pinned:true,dirty:saved.dirty};
  }
  if(p.action==='list'){
   const offset=p.offset??0,limit=p.limit??50;
   if(!Number.isInteger(offset)||offset<0||!Number.isInteger(limit)||limit<1||limit>200)throw Error('INVALID_PAGE');
   const rows=[];
   for(const dir of dirs)if(fs.existsSync(dir))for(const name of fs.readdirSync(dir).filter(n=>/^[0-9]{13}-[0-9a-f]{16}\.meta\.json$/.test(n)).sort().reverse()){
    const meta=read(path.join(dir,name));
    if(meta.projectPath!==project)continue;
    const {checkpointId,createdAt,pinned,dirty,operationId}=meta;
    rows.push({checkpointId,createdAt,pinned,dirty,operationId});
   }
   rows.sort((a,b)=>b.createdAt.localeCompare(a.createdAt));
   return {status:'success',items:rows.slice(offset,offset+limit),nextOffset:offset+limit<rows.length?offset+limit:null};
  }
  const id=p.checkpointId;
  if(typeof id!=='string'||!/^[0-9]{13}-[0-9a-f]{16}$/.test(id))throw Error('INVALID_CHECKPOINT_ID');
  const base=locate(id),meta=read(path.join(base,id+'.meta.json')),src=path.join(base,id+'.prproj');
  if(meta?.projectPath!==project||meta.checkpointId!==id||!fs.lstatSync(src).isFile()||snapshot(src).sha256!==meta.disk.sha256)throw Error('CHECKPOINT_CHANGED');
  if(p.action==='inspect')return {status:'success',checkpoint:meta};
  const out=project.slice(0,-7)+'.sk-recovered-'+id+'.prproj';
  copy(src,out,meta.disk.sha256);
  return {status:'success',restoredPath:out,checkpointId:id,opened:false,diskMatched:true};
 }catch(e){return {status:'error',code:e.code||e.message};}
 finally{if(release)release();}
}
module.exports={execute,checkpoint};
