'use strict';
// Explicit CLI-only maintenance. Selection is by generated location and name, never by age.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const jobs=require('./workspace.cjs'),policy=require('./policy.cjs');
const {hash,read}=require('../Pr/src/store.cjs');
const scopes=['bridge','job','legacy','index','scratch'],actions=['list','collect','move','delete'];
const recoveryNames=new Set(Object.values(jobs.names));
const disposableLog=/^[a-f0-9]{24,64}(?:-[a-f0-9]{24})?(?:\.detail)?\.json$/i;
const snapshot=/^\d{13}-(?:ae-)?[a-f0-9]{16}\.(?:meta\.json|aep|prproj)$/;
const openStatuses=new Set(['running','pending','applying','partial','uncertain','interrupted','queued','starting','rendering','checkingoutputs','waiting','inprogress','submitted','cancelling','publishing']);
function parse(argv){
 const p={action:'list',scope:'bridge'};
 for(let i=0;i<argv.length;i++){
  const k=argv[i].slice(2);
  if(argv[i]!=='--'+k)throw Error('INVALID_ARGUMENT');
  if(['finished','details'].includes(k))p[k]=true;
  else if(['action','scope','destination','projectPath','confirm','group'].includes(k)){
   if(!argv[i+1]||argv[i+1].startsWith('--'))throw Error('MISSING_VALUE');
   p[k]=argv[++i];
  }else throw Error('INVALID_ARGUMENT');
 }
 if(!actions.includes(p.action)||!scopes.includes(p.scope))throw Error('INVALID_MAINTENANCE_OPTIONS');
 if((p.scope==='job')!==!!p.projectPath)throw Error('CHOOSE_ONE_EXPLICIT_PROJECT');
 if(p.action!=='list'&&['collect','move'].includes(p.action)!==!!p.destination)throw Error('CHECK_DESTINATION');
 if(p.scope==='scratch'&&p.action!=='list')throw Error('SCRATCH_IS_INVENTORY_ONLY');
 if(p.scope==='index'&&!['list','delete'].includes(p.action))throw Error('INDEX_IS_LOCAL_ONLY');
 return p;
}
function locations(p,{home=jobs.user,box=jobs.toolbox,authorize=policy.allowed}={}){
 const dirs=[];
 function add(group,root,...parts){
  if(p.group&&group!==p.group)return;
  if(!fs.existsSync(root))return;
  const dir=jobs.safe(root,...parts);
  dirs.push({group,dir});
 }
 function logs(root,base){for(const name of ['Reports','Errors','Issues'])add(name.toLowerCase(),root,base,name);}
 if(p.scope==='bridge')logs(box,'logs');
 else if(p.scope==='job'){
  const project=authorize(p.projectPath,['move','delete'].includes(p.action)?'edit':'read');
  if(!/\.(?:prproj|aep)$/i.test(project)||!fs.statSync(project).isFile())throw Error('PROJECT_FILE_REQUIRED');
  const root=jobs.job(project,{box,home,requireGrant:['move','delete'].includes(p.action)});
  if(read(jobs.safe(root,'SK Runtime','.sk-job.json'))?.format!=='sk-job-v1')throw Error('JOB_NOT_REGISTERED');
  logs(root,'SK Logs');add('runtime',root,'SK Runtime');add('checkpoints',root,'SK Checkpoints');
  if(!jobs.equal(root,path.dirname(project)))add('old-checkpoints',path.dirname(project),'.sk-checkpoints');
  else add('old-checkpoints',root,'.sk-checkpoints');
  add('temporary',root,'SK Temporary');add('analysis',root,'SK Analysis Cache');
 }else if(p.scope==='legacy'){
  for(const app of ['Pr','Me','Ae']){
   for(const folder of ['operations','uxp-claims','by-id','renders']){
    add(app.toLowerCase()+'-'+folder,box,'The bridge',app,'runtime',folder);
   }
  }
  add('shared',home,'operations');
 }else if(p.scope==='index')add('index',home,'project-index');
 else add('scratch',box,'One time use things');
 if(p.group&&!dirs.length)throw Error('UNKNOWN_MAINTENANCE_GROUP');
 return dirs;
}
function known(group,rel,name){
 const first=rel.split(path.sep)[0];
 if(group==='runtime')return recoveryNames.has(first)&&(/\.(?:json|ndjson|log|request|txt)$/i.test(name)||name==='isolated-render.exe');
 if(group.endsWith('checkpoints'))return rel===name&&snapshot.test(name)||
  group==='checkpoints'&&/^Dynamic Link[\\/][0-9a-f]{64}[\\/]before\.(?:aep|prproj)$/.test(rel);
 if(['reports','errors','issues'].includes(group))return disposableLog.test(name);
 if(group==='temporary')return ['Frames','Exports','Render Snapshots','Analysis','Media'].includes(first);
 if(group==='analysis')return /\.(?:json|png|jpg|jpeg|wav|npz|npy|bin|webp|flac|dat)$/i.test(name);
 if(group==='index')return rel===name&&/^[0-9a-f]{64}\.json$/.test(name);
 if(group==='scratch')return true;
 return /\.(?:json|log|request)$/i.test(name)||name==='isolated-render.exe';
}
function inventory(p,opt={}){
 const dirs=locations(p,opt),files=[],totals={},skipped={};
 const skip=key=>{skipped[key]=(skipped[key]||0)+1;};
 for(const {group,dir} of dirs){
  const stats=totals[group]={files:0,bytes:0};
  if(!fs.existsSync(dir))continue;
  const walk=(here,depth=0)=>{
   if(depth>32||files.length>250000)throw Error('INVENTORY_LIMIT');
   for(const info of fs.readdirSync(here,{withFileTypes:true})){
    const file=path.join(here,info.name),rel=path.relative(dir,file);
    if(info.isSymbolicLink()){skip('links');continue;}
    if(info.isDirectory()){walk(file,depth+1);continue;}
    if(info.name==='.sk-job.json'||info.name==='README.md')continue;
    // Empty Git placeholders do not represent generated logs or scratch projects.
    if(depth===0&&info.name==='.gitkeep'&&info.isFile()&&fs.lstatSync(file).size===0)continue;
    // Dynamic Link uses a persistent zero-byte byte-range lock. Its existence
    // alone is not evidence of an active writer. Retain the sentinel forever.
    if(group==='runtime'&&/^Dynamic Link[\\/][0-9a-f]{64}[\\/]receipt\.lock$/.test(rel)&&info.isFile()&&
      fs.statSync(file).size===0&&fs.existsSync(path.join(here,'receipt.json')))continue;
    if(/\.lock$|^pending\.json$|\.tmp$/i.test(info.name)){skip('locks');continue;}
    if(!info.isFile()||!known(group,rel,info.name)){skip('other');continue;}
    const s=fs.lstatSync(file);
    if(!s.isFile()||s.nlink!==1){skip('links');continue;}
    stats.files++;stats.bytes+=s.size;
    files.push({group,root:dir,rel,file,bytes:s.size,mtime:s.mtimeMs,ctime:s.ctimeMs,ino:s.ino});
   }
  };
  walk(dir);
 }
 files.sort((a,b)=>a.file.localeCompare(b.file,'en'));
 const plan=hash({scope:p.scope,group:p.group,files});
 return {dirs,files,summary:{scope:p.scope,totals,skipped,plan,files:files.length,bytes:files.reduce((sum,f)=>sum+f.bytes,0)}};
}

function callbacksIdle({home=jobs.user,box=jobs.toolbox}={}){
 for(const app of ['Pr','Ae','Me']){
  const base=jobs.safe(box,'The bridge',app,'runtime');
  if(!fs.existsSync(base))continue;
  if(['mutation.lock','uxp-claims/pending.json'].some(k=>fs.existsSync(path.join(base,k))))throw Error('ACTIVE_BRIDGE_LOCK');
 }
 if(fs.existsSync(home)){
  for(const key of ['active-operations','export-reservations']){
   const dir=jobs.safe(home,key);
   if(fs.existsSync(dir)&&fs.readdirSync(dir).length)throw Error('UNRESOLVED_OPERATIONS');
  }
 }
}
function checkJournals(inv){
 if(inv.summary.skipped.locks||inv.summary.skipped.links)throw Error('LOCK_OR_LINK_REQUIRES_REVIEW');
 for(const f of inv.files){
  if(!/^(?:runtime|shared|(?:pr|ae|me)-)/.test(f.group)||!f.file.endsWith('.json'))continue;
  if(f.bytes>67108864)throw Error('RECEIPT_REQUIRES_REVIEW');
  const row=read(f.file),status=String(row?.status||row?.state||'').toLowerCase();
  if(f.group==='runtime'&&/^Dynamic Link[\\/][0-9a-f]{64}[\\/]receipt\.json$/.test(f.rel)&&
     (!['timeline_saved_verified','groups_verified'].includes(row?.stage)||row.pinned===true))throw Error('UNRESOLVED_OPERATIONS');
  if(!row||openStatuses.has(status)||row.current||row.pendingIndex!=null&&row.status!=='complete')throw Error('UNRESOLVED_OPERATIONS');
  if(path.basename(f.file)==='request.json'&&/(^|[\\/])renders[\\/]/.test(f.file)&&!fs.existsSync(path.join(path.dirname(f.file),'state.json')))
   throw Error('UNRESOLVED_OPERATIONS');
 }
}
function unchanged(f){
 const file=jobs.safe(f.root,...f.rel.split(path.sep)),s=fs.lstatSync(file);
 if(!s.isFile()||s.nlink!==1||s.size!==f.bytes||s.mtimeMs!==f.mtime||s.ctimeMs!==f.ctime||s.ino!==f.ino)throw Error('MAINTENANCE_SOURCE_CHANGED');
}
function verifyIdle(p,inv,opt){
 callbacksIdle(opt);
 // A single-group removal must still protect dependencies outside that group.
 if(p.scope==='job'||p.scope==='legacy')checkJournals(p.group?inventory({...p,group:undefined},opt):inv);
 if(p.scope==='index'){
  for(const f of inv.files){
   const row=read(f.file);
   if(row?.format!=='sk-route-v1'||!path.isAbsolute(row.root))throw Error('CHECK_PROJECT_INDEX');
   if(!fs.existsSync(path.parse(row.root).root))throw Error('PROJECT_DRIVE_OFFLINE');
   if(fs.existsSync(row.root)&&fs.existsSync(jobs.safe(row.root,'SK Runtime','.sk-job.json')))throw Error('REGISTERED_PROJECT_STILL_EXISTS');
  }
 }
}
async function digest(file){
 const h=crypto.createHash('sha256');
 for await(const block of fs.createReadStream(file))h.update(block);
 return h.digest('hex');
}
async function run(argv,opt={}){
 const p=parse(argv),inv=inventory(p,opt),s=inv.summary;
 if(p.action==='list')return {status:'success',action:'list',...s,...(p.details?{locations:inv.dirs}:{})};
 if(!p.confirm||p.confirm!==s.plan)throw Error('RECHECK_MAINTENANCE_PLAN');
 const remove=['move','delete'].includes(p.action);
 if(remove){
  if(!p.finished)throw Error('CONFIRM_FINISHED_WORK');
  verifyIdle(p,inv,opt);
 }
 let folder;
 if(p.destination){
  const base=jobs.physical(p.destination);
  if(inv.dirs.some(d=>jobs.within(d.dir,base))||jobs.within(opt.box||jobs.toolbox,base)||jobs.within(opt.home||jobs.user,base))
   throw Error('CHOOSE_SEPARATE_DESTINATION');
  folder=fs.mkdtempSync(path.join(base,'SK-'+p.scope+'-'));
  for(const f of inv.files){
   unchanged(f);
   const to=jobs.safe(folder,f.group,...f.rel.split(path.sep));
   fs.mkdirSync(path.dirname(to),{recursive:true});
   fs.copyFileSync(f.file,to,fs.constants.COPYFILE_EXCL);
   if(await digest(to)!==await digest(f.file))throw Error('ARCHIVE_VERIFICATION_FAILED');
   unchanged(f);
  }
 }
 if(remove){
  // Never remove an original until every requested copy is complete and verified.
  if(inventory(p,opt).summary.plan!==s.plan)throw Error('MAINTENANCE_SOURCE_CHANGED');
  verifyIdle(p,inv,opt);
  let removed=0;
  for(const f of inv.files){
   try{unchanged(f);fs.unlinkSync(f.file);removed++;}
   catch{return {status:'partial',code:'MAINTENANCE_SOURCE_CHANGED',removed,folder,remaining:inv.files.length-removed};}
  }
 }
 return {status:'success',action:p.action,files:s.files,bytes:s.bytes,folder,originalsKept:!remove};
}
module.exports={parse,inventory,run};
