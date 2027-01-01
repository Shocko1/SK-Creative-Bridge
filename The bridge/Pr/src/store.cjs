'use strict';
const fs=require('fs'),path=require('path'),crypto=require('crypto');
function canonical(v){if(Array.isArray(v))return '['+v.map(canonical).join(',')+']';if(v&&typeof v==='object')return '{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+canonical(v[k])).join(',')+'}';return JSON.stringify(v);}
const jobs=require('../../shared/workspace.cjs');
const hash=v=>crypto.createHash('sha256').update(canonical(v)).digest('hex');
function atomic(file,value){fs.mkdirSync(path.dirname(file),{recursive:true});const tmp=file+'.'+crypto.randomBytes(8).toString('hex')+'.tmp';try{const fd=fs.openSync(tmp,'wx',0o600);try{fs.writeFileSync(fd,JSON.stringify(value));fs.fsyncSync(fd);}finally{fs.closeSync(fd);}fs.renameSync(tmp,file);}finally{if(fs.existsSync(tmp))fs.unlinkSync(tmp);}}
function exclusive(file,value){fs.mkdirSync(path.dirname(file),{recursive:true});try{fs.writeFileSync(file,JSON.stringify(value,null,2),{flag:'wx'});return true;}catch(e){if(e.code==='EEXIST')return false;throw e;}}
function read(file){return fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8')):null;}
function clean(v){if(Array.isArray(v))return v.map(clean);if(v&&typeof v==='object'){let o={};for(const k of Object.keys(v))o[k]=/token|authorization|password|secret|api.?key/i.test(k)?'[REDACTED]':clean(v[k]);return o;}return typeof v==='string'?v.replace(/Bearer\s+[^\s"']+/gi,'Bearer [REDACTED]'):v;}
class Store{
 constructor(root,options={}){
  this.component=options.component||'premiere-bridge';this.root=root;this.logs=path.join(root,'logs');
  this.app=this.component==='aftereffects-bridge'?'ae':'pr';
  this.runtime=path.join(root,'The bridge',this.app==='ae'?'Ae':'Pr','runtime');
  this.useJobPaths=!!options.useJobPaths;
  this.jobOptions={box:root,home:options.userDirectory||jobs.user};
 }
 workspace(target,create=false){
  if(!this.useJobPaths||!target?.projectPath)return null;
  return jobs.job(target.projectPath,{...this.jobOptions,create});
 }
 operationRoots(app=this.app){
  const old=path.join(this.runtime,'operations');
  if(!this.useJobPaths)return [old];
  return [old,...jobs.roots(this.jobOptions.home,this.root).map(root=>jobs.runtime(root,app,'operations'))];
 }
 recorder(app){
  const store=Object.create(this);
  store.app=app;
  return store;
 }
 identity(target){return {projectId:hash(target.projectPath.replace(/\\/g,'/').toLowerCase()).slice(0,24),sequenceId:target.sequenceId};}
 journal(target,id,create=true){
  const parts=['operations',this.identity(target).projectId,hash(target.sequenceId).slice(0,24),hash(id)+'.json'];
  const legacy=path.join(this.runtime,...parts);
  if(!this.useJobPaths||fs.existsSync(legacy))return legacy;
  const dir=this.workspace(target,create);
  if(!dir)throw Error('PROJECT_TARGET_REQUIRED');
  return jobs.runtime(dir,this.app,...parts);
 }
 report(target,operationId,data){
  const identity=this.identity(target),runId=crypto.randomBytes(16).toString('hex');
  const parts=['Reports',identity.projectId,hash(identity.sequenceId).slice(0,24),hash(operationId).slice(0,24),runId+'.detail.json'];
  const dir=this.workspace(target,true);
  const file=dir?jobs.safe(dir,'SK Logs',...parts):path.join(this.logs,...parts);
  atomic(file,clean({schemaVersion:1,...identity,projectPath:target.projectPath,operationId,runId,createdAt:new Date().toISOString(),...data}));
  return {runId,reportPath:file};
 }
 error(code,message,evidence={}){
  const issueId=hash({component:this.component,code}).slice(0,24),safe=clean(evidence),detailId=hash(safe).slice(0,24);
  let dir=null;
  if(this.useJobPaths){
   try{dir=jobs.fromJournal(evidence.journalPath||evidence.file,this.jobOptions)||this.workspace(evidence.target||evidence.request?.target||evidence,true)}catch{}
  }
  if(!dir&&this.useJobPaths){
   // Keep only technical, deduplicated, non-project diagnostics in the toolbox.
   const kind=/^[A-Z][A-Z0-9_]{1,90}$/.test(code)?code:'ADAPTER_ERROR';
   const key=hash([this.component,kind]).slice(0,24);
   const file=path.join(this.logs,'Issues',key+'.json');
   exclusive(file,{schemaVersion:2,issueId:key,component:this.component,code:kind,createdAt:new Date().toISOString()});
   return file;
  }
  const category=evidence.category==='issue'?'Issues':'Errors';
  const fileName=issueId+'-'+detailId+'.json';
  const file=dir?jobs.safe(dir,'SK Logs',category,fileName):path.join(this.logs,category,fileName);
  exclusive(file,clean({schemaVersion:1,issueId,detailId,component:this.component,code,message,evidence:safe,createdAt:new Date().toISOString()}));return file;
 }
 lock(){
 const pending=path.join(this.runtime,'uxp-claims','pending.json');
 if(fs.existsSync(pending))throw Object.assign(Error('Prior UXP dispatch requires reconciliation.'),{code:'UXP_OPERATION_STILL_RUNNING'});
 const file=path.join(this.runtime,'mutation.lock');fs.mkdirSync(path.dirname(file),{recursive:true});try{const fd=fs.openSync(file,'wx');fs.writeFileSync(fd,JSON.stringify({pid:process.pid,processStartedAt:Math.round(Date.now()-process.uptime()*1000),createdAt:new Date().toISOString()}));fs.closeSync(fd);}catch(e){if(e.code==='EEXIST')throw Object.assign(Error('Another operation is running, or an interrupted operation needs recovery.'),{code:'BRIDGE_LOCKED'});throw e;}return ()=>fs.unlinkSync(file);}
}
module.exports={Store,hash,atomic,read,clean,canonical};
