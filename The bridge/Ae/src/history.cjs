'use strict';
// Disk checkpoints for saved native .aep files. No saveAs and no switch of the active document.
const fs=require('fs'),path=require('path'),crypto=require('crypto');
const {atomic,read,hash}=require('../../Pr/src/store.cjs');
const jobs=require('../../shared/workspace.cjs'),receipts=require('./receipts.cjs');
const idPattern=/^[0-9]{13}-ae-[a-f0-9]{16}$/;
function projectFile(file){
 if(typeof file!=='string'||!path.isAbsolute(file)||path.extname(file).toLowerCase()!=='.aep'||
    !fs.lstatSync(file).isFile()||!jobs.equal(fs.realpathSync(file),file))throw Error('INVALID_PROJECT_PATH');
 return fs.realpathSync(file);
}
async function signature(file){
 const fd=fs.openSync(projectFile(file),'r');
 const head=Buffer.alloc(12);
 try{
  if(fs.readSync(fd,head,0,head.length,0)!==12||head.toString('ascii',0,4)!=='RIFX'||head.toString('ascii',8,12)!=='Egg!')
   throw Error('AE_CHECKPOINT_INVALID_FILE');
 }finally{fs.closeSync(fd)}
 const result=await receipts.signature(file);
 if(!result)throw Error('AE_CHECKPOINT_MISSING');
 return result;
}
async function copy(file,dest,sha){
 if((await signature(file)).sha256!==sha)throw Error('CHECKPOINT_CHANGED');
 fs.copyFileSync(file,dest,fs.constants.COPYFILE_EXCL);
 if((await signature(dest)).sha256!==sha)throw Error('CHECKPOINT_COPY_UNVERIFIED');
}
function directory(store,project,create=false){
 const dir=jobs.safe(store.useJobPaths?store.workspace({projectPath:project},create):path.dirname(project),'SK Checkpoints');
 if(create)fs.mkdirSync(dir,{recursive:true});
 if(fs.existsSync(dir)&&(!fs.lstatSync(dir).isDirectory()||!jobs.equal(dir,fs.realpathSync(dir))))throw Error('INVALID_CHECKPOINT_DIRECTORY');
 return dir;
}
async function create(store,project,id,live,options={}){
 const file=projectFile(project),dir=directory(store,file,true);
 if(!live?.projectPath||!jobs.equal(file,live.projectPath))throw Error('PROJECT_TARGET_MISMATCH');
 if(live.dirty!==false&&!options.diskOnly)throw Error('SAVE_BEFORE_CHECKPOINT');
 const checkpointId=Date.now()+'-ae-'+crypto.randomBytes(8).toString('hex');
 const disk=await signature(file),meta={schemaVersion:1,checkpointId,app:'ae',createdAt:new Date().toISOString(),
  projectPath:file,operationId:id,disk,revision:live.revision,documentInstance:live.documentInstance,
  dirty:live.dirty??null,scope:'last-saved-file',pinned:true};
 await copy(file,path.join(dir,checkpointId+'.aep'),disk.sha256);
 if((await signature(file)).sha256!==disk.sha256)throw Error('PROJECT_DISK_CHANGED');
 atomic(path.join(dir,checkpointId+'.meta.json'),meta);
 return meta;
}
async function execute(server,p){
 if(!['create','inspect','restore','list'].includes(p?.action))throw Error('INVALID_HISTORY_ACTION');
 if(server.active)throw Error('AE_HOST_BUSY');
 const store=server.store,project=projectFile(p.projectPath),dir=directory(store,project);
 const release=store.lock();
 try{
  if(p.action==='list'){
   const offset=p.offset??0,limit=p.limit??50;
   if(!Number.isSafeInteger(offset)||offset<0||!Number.isSafeInteger(limit)||limit<1||limit>200)throw Error('INVALID_PAGE');
   const rows=[];
   for(const name of fs.existsSync(dir)?fs.readdirSync(dir).sort().reverse():[]){
    if(!name.endsWith('.meta.json')||!idPattern.test(name.slice(0,-10)))continue;
    const file=jobs.safe(dir,name);
    if(!fs.lstatSync(file).isFile())throw Error('INVALID_CHECKPOINT_FILE');
    const meta=read(file);
    if(meta?.app!=='ae'||!jobs.equal(meta.projectPath,project))continue;
    const {checkpointId,createdAt,operationId,revision,pinned,scope}=meta;
    rows.push({checkpointId,createdAt,operationId,revision,pinned,scope});
   }
   return {status:'success',items:rows.slice(offset,offset+limit),total:rows.length,nextOffset:offset+limit<rows.length?offset+limit:null};
  }
  const op=p.operationId;
  let id=p.checkpointId,recordFile,replayed=false;
  if(p.action==='create'){
   if(typeof op!=='string'||!op||op.length>200)throw Error('INVALID_OPERATION_ID');
   const state=await server.state();
   if(p.expectedRevision!==undefined&&p.expectedRevision!==state.revision)throw Error('PROJECT_REVISION_MISMATCH');
   server.verifyProject(state,project);
   recordFile=store.journal({projectPath:project,sequenceId:'history'},op);
   const existing=read(recordFile),fingerprint=hash({project,op,expectedRevision:p.expectedRevision});
   if(existing){
    if(existing.kind!=='ae-history'||existing.fingerprint!==fingerprint)throw Error('OPERATION_CONFLICT');
    if(existing.status!=='complete')throw Error('RECOVERY_REQUIRED');
    id=existing.checkpointId;replayed=true;
   }else{
    if(state.dirty!==false)throw Error('SAVE_BEFORE_CHECKPOINT');
    const record={kind:'ae-history',status:'applying',operationId:op,fingerprint};
    atomic(recordFile,record);
    const meta=await create(store,project,op,state);
    const after=await server.state();
    server.verifyProject(after,project);
    if(after.revision!==state.revision||after.documentInstance!==state.documentInstance||after.dirty!==false)
      throw Error('PROJECT_REVISION_MISMATCH');
    id=meta.checkpointId;
    atomic(recordFile,{...record,status:'complete',checkpointId:id,sha256:meta.disk.sha256});
   }
  }
  if(typeof id!=='string'||!idPattern.test(id))throw Error('INVALID_CHECKPOINT_ID');
  const meta=read(jobs.safe(dir,id+'.meta.json')),source=jobs.safe(dir,id+'.aep');
  if(meta?.app!=='ae'||meta.checkpointId!==id||!jobs.equal(meta.projectPath,project)||
      (await signature(source)).sha256!==meta.disk.sha256||recordFile&&read(recordFile).sha256!==meta.disk.sha256)throw Error('CHECKPOINT_CHANGED');
  if(p.action==='restore'){
   const restoredPath=project.slice(0,-4)+'.sk-recovered-'+id+'.aep';
   await copy(source,restoredPath,meta.disk.sha256);
   return {status:'success',verified:true,checkpointId:id,opened:false,diskMatched:true,restoredPath};
  }
  return {status:'success',verified:true,checkpointId:id,checkpoint:meta,replayed};
 }finally{release()}
}
module.exports={execute,create,signature};
