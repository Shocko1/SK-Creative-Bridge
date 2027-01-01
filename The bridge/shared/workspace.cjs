'use strict';
// Local job storage. The persistent user index contains one locator per job, never a copy of the timeline.
const fs=require('fs'),path=require('path'),crypto=require('crypto'),os=require('os');
const toolbox=path.resolve(__dirname,'../..');
const user=path.join(process.env.LOCALAPPDATA||os.homedir(),'EditWithAI');
const names=Object.freeze({pr:'Premiere',ae:'After Effects',me:'Media Encoder',shared:'Shared Operations',dl:'Dynamic Link'});
const digest=name=>crypto.createHash('sha256').update(normal(name)).digest('hex');
const normal=p=>process.platform==='win32'?path.resolve(p).toLowerCase():path.resolve(p);
const equal=(a,b)=>normal(a)===normal(b);
const within=(root,file)=>{
 const r=path.relative(root,file);
 return !path.isAbsolute(r)&&r!=='..'&&!r.startsWith('..'+path.sep);
};
function load(file){return fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,'')):null;}
function physical(p){
 if(typeof p!=='string'||!path.isAbsolute(p)||/^[\\\/]{2}/.test(p)||/[:\0]/.test(p.slice(2)))throw Error('INVALID_JOB_PATH');
 const real=fs.realpathSync.native(p);
 if(!equal(real,p)||fs.lstatSync(p).isSymbolicLink()||!fs.statSync(real).isDirectory())throw Error('UNSAFE_JOB_DIRECTORY');
 return path.resolve(p);
}
// Reject junctions even within an otherwise authorized job. Only create the exact missing suffix.
function safe(base,...parts){
 let p=physical(base);
 for(const key of parts){
  if(typeof key!=='string'||!key||/[\/\\:\0<>*?"|]|[. ]$/.test(key)||key==='.'||key==='..')throw Error('INVALID_JOB_COMPONENT');
  p=path.join(p,key);
  let stat;try{stat=fs.lstatSync(p)}catch(e){if(e.code==='ENOENT')continue;throw e;}
  if(stat.isSymbolicLink()||!equal(fs.realpathSync.native(p),p))throw Error('UNSAFE_JOB_DIRECTORY');
 }
 return p;
}
function protectedRoot(root,box=toolbox,home=user){
 const scratch=path.join(box,'One time use things');
 if(within(scratch,root)&&!equal(scratch,root))return false;
 return equal(root,path.parse(root).root)||[box,home,process.env.WINDIR,process.env.ProgramFiles,process.env.APPDATA,
  process.env.LOCALAPPDATA,load(path.join(box,'Tools','tools.json'))?.sharedToolsRoot].filter(Boolean)
  .some(p=>within(p,root)||within(root,p));
}
function job(project,options={}){
 if(!project)return null;
 const box=options.box||toolbox,home=options.home||user;
 if(typeof project!=='string'||!path.isAbsolute(project)||/^[\\\/]{2}/.test(project))throw Error('INVALID_JOB_PATH');
 const parent=physical(path.dirname(project));
 const scratch=path.join(box,'One time use things');
 let dir;
 if(within(scratch,parent)){
  const first=path.relative(scratch,parent).split(path.sep)[0];
  if(first)dir=physical(path.join(scratch,first));
  else dir=parent; // A legacy disposable placed directly inside scratch.
 }else{
  const roots=(load(path.join(home,'access.json'))?.roots||[])
   .filter(g=>Array.isArray(g.permissions)&&(g.permissions.includes('edit')||g.permissions.includes('export'))&&within(g.dir,parent))
   .sort((a,b)=>b.dir.length-a.dir.length);
  if(roots.length)dir=physical(roots[0].dir);
  else if(options.requireGrant)throw Error('PROJECT_SCOPE_REQUIRED');
  else dir=parent;
  // A narrower grant must never start a second journal for an existing job. Walk only
  // the ancestors of this file. Above the grant, consult the matching locator first.
  for(let p=parent;path.dirname(p)!==p;p=path.dirname(p)){
   if(!within(dir,p)){
    const locator=load(path.join(home,'project-index',digest(p)+'.json'));
    if(locator?.format!=='sk-route-v1'||!equal(locator.root,p))continue;
   }
   const marker=safe(p,'SK Runtime','.sk-job.json');
   if(!fs.existsSync(marker))continue;
   if(load(marker)?.format!=='sk-job-v1')throw Error('INVALID_JOB_MARKER');
   if((options.create||options.requireGrant)&&!within(dir,p)&&!roots.some(g=>within(g.dir,p)))
    throw Error('RESTORE_ORIGINAL_JOB_GRANT');
   dir=p;
   break;
  }
  if(protectedRoot(dir,box,home))throw Error('PROTECTED_JOB_ROOT');
 }
 if(options.create)register(dir,home);
 return dir;
}
function register(root,home=user){
 const marker=safe(root,'SK Runtime','.sk-job.json');
 const id=digest(root);
 const index=path.join(home,'project-index',id+'.json');
 if(!fs.existsSync(marker)){
  const {atomic}=require('../Pr/src/store.cjs');
  atomic(marker,{format:'sk-job-v1',createdAt:new Date().toISOString()});
 }else if(load(marker)?.format!=='sk-job-v1')throw Error('INVALID_JOB_MARKER');
 if(!fs.existsSync(index))require('../Pr/src/store.cjs').atomic(index,{format:'sk-route-v1',root});
 else {const entry=load(index);if(entry?.format!=='sk-route-v1'||!equal(entry.root,root))throw Error('INVALID_JOB_INDEX');}
 return root;
}
function registered(root,home=user,box=toolbox){
 try{
  if(typeof root!=='string'||!path.isAbsolute(root))return false;
  const row=load(safe(home,'project-index',digest(root)+'.json'));
  if(!row||row.format!=='sk-route-v1'||!equal(row.root,root))return false;
  if(protectedRoot(root,box,home)&&!equal(root,path.join(box,'One time use things')))return false;
  return load(safe(root,'SK Runtime','.sk-job.json'))?.format==='sk-job-v1';
 }catch{return false}
}
function roots(home=user,box=toolbox){
 const dir=path.join(home,'project-index');
 if(!fs.existsSync(dir))return [];
 const result=[];
 for(const item of fs.readdirSync(dir,{withFileTypes:true})){
  if(!item.isFile()||!/^[a-f0-9]{64}\.json$/.test(item.name))continue;
  try{
   const p=load(path.join(dir,item.name));
   if(p.format!=='sk-route-v1'||item.name!==digest(p.root)+'.json')continue;
   if(protectedRoot(p.root,box,home)&&!equal(p.root,path.join(box,'One time use things')))continue;
   if(load(safe(p.root,'SK Runtime','.sk-job.json'))?.format==='sk-job-v1')result.push(p.root);
  }catch{} // A disconnected drive does not make unrelated projects unavailable.
 }
 return result;
}
function runtime(root,app,...parts){return safe(root,'SK Runtime',names[app],...parts);}
function byName(app,parts,{home=user,box=toolbox}={}){
 const matches=[];
 for(const dir of roots(home,box)){
  const file=runtime(dir,app,...parts);
  if(fs.existsSync(file))matches.push(file);
 }
 if(matches.length>1)throw Error('AMBIGUOUS_JOB_RECEIPT');
 return matches[0];
}
function fromJournal(file,options={}){
 if(typeof file!=='string'||!path.isAbsolute(file))return null;
 let p=path.dirname(file);
 while(p!==path.dirname(p)){
  if(path.basename(p)==='SK Runtime'){
   const dir=path.dirname(p);
   if(load(safe(dir,'SK Runtime','.sk-job.json'))?.format==='sk-job-v1'&&
       !protectedRoot(dir,options.box||toolbox,options.home||user))return dir;
   break;
  }
  p=path.dirname(p);
 }
 return null;
}
function exportDirectory(project,output,options={},create=false){
 const dir=physical(path.dirname(output));
 if(!project)return dir;
 const root=job(project,{...options,create});
 // Publication is atomic on the destination volume.
 return safe(equal(path.parse(root).root,path.parse(dir).root)?root:dir,'SK Temporary','Exports');
}
function stage(project,output,kind,options={}){
 if(!/^[a-z-]{1,24}$/.test(kind))throw Error('INVALID_STAGE_NAME');
 const dir=exportDirectory(project,output,options,true);
 fs.mkdirSync(dir,{recursive:true});
 return fs.mkdtempSync(path.join(dir,'.sk-'+kind+'-'));
}
module.exports={exportDirectory,stage,user,toolbox,physical,job,safe,names,register,registered,roots,runtime,byName,protectedRoot,within,equal,fromJournal,digest};
if(require.main===module){
 try{
  const [mode,key,project]=process.argv.slice(2);
  if(!/^[a-f0-9]{64}$/.test(key))throw Error('INVALID_RECEIPT_KEY');
  if(mode!=='transfer'&&mode!=='lookup')throw Error('INVALID_RECEIPT_ACTION');
  const root=project?job(project,{create:mode==='transfer'}):null;
  const file=root?runtime(root,'dl',key,'receipt.json'):byName('dl',[key,'receipt.json']);
  console.log(JSON.stringify({file,root,checkpoint:root&&safe(root,'SK Checkpoints','Dynamic Link',key)}));
 }catch(error){console.log(JSON.stringify({code:/^[A-Z_]+$/.test(error.message)?error.message:'JOB_LOOKUP_FAILED'}));process.exitCode=1;}
}
