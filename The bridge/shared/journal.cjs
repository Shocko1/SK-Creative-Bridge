'use strict';
const path=require('node:path'),fs=require('node:fs');
const {atomic,read,hash,clean}=require('../Pr/src/store.cjs');
const jobs=require('./workspace.cjs');
const now=()=>new Date().toISOString();
const active=['applying','pending','uncertain','interrupted','partial'];
const projectKey=file=>hash(path.resolve(file).replace(/\\/g,'/').toLowerCase());
function journal(directory,options={}){
  const home=options.home||jobs.user,box=options.box||jobs.toolbox;
  const dir=directory||path.join(home,'operations');
  const route=!directory||options.projectRouting===true;
  const locators=path.join(home,'active-operations');
  const nameOf=(id,phase='apply')=>hash([id,phase])+'.json';
  const files=new WeakMap();
  const entry=(root,name)=>jobs.runtime(root,'shared',name);
  function location(name){
    const original=path.join(dir,name);
    if(!route||fs.existsSync(original))return original;
    const pointer=read(path.join(locators,name));
    if(pointer){
      if(!jobs.registered(pointer.job,home,box))throw Error('PROJECT_UNAVAILABLE');
      return entry(pointer.job,name);
    }
    return jobs.byName('shared',[name],{home,box})||original;
  }
  const file=(id,phase)=>location(nameOf(id,phase));
  // Persist small immutable step pages. Only the bounded tail and the current action change per step.
  const pageSize=48;
  function pageFile(filename,n){
    const dir=path.dirname(filename);
    return jobs.safe(dir,'pages',path.basename(filename,'.json'),String(n)+'.json');
  }
  function packed(row,filename){
    const pages=Math.floor(row.steps.length/pageSize);
    if(!pages)return row;
    for(let n=row.storedPages||0;n<pages;n++){
      const steps=row.steps.slice(n*pageSize,(n+1)*pageSize);
      atomic(pageFile(filename,n),clean({operationId:row.operationId,n,steps}));
    }
    row.storedPages=pages;
    return {...row,steps:row.steps.slice(pages*pageSize)};
  }
  function unpack(row,filename){
    if(!row.storedPages)return row;
    if(!Number.isSafeInteger(row.storedPages)||row.storedPages<0||row.storedPages>2100)throw Error('INVALID_PAGE_COUNT');
    const steps=[];
    for(let n=0;n<row.storedPages;n++){
      const page=read(pageFile(filename,n));
      if(!page||page.operationId!==row.operationId||page.n!==n||page.steps.length!==pageSize)throw Error('RECOVERY_REQUIRED');
      steps.push(...page.steps);
    }
    steps.push(...row.steps);
    if(steps.length!==row.count)throw Error('RECOVERY_REQUIRED');
    return {...row,steps};
  }
  function commit(row){
    row.updatedAt=now();
    const filename=files.get(row)||file(row.operationId,row.phase);
    atomic(filename,clean(packed(row,filename)));
    if(route&&!active.includes(row.status)){
      const pointer=path.join(locators,path.basename(filename));
      if(fs.existsSync(pointer))try{fs.unlinkSync(pointer)}catch(e){if(e.code!=='ENOENT')throw e;}
    }
  }
  function begin(plan,apps,{existingOnly=false}={}){
    const {operationId,phase='apply'}=plan;
    const name=nameOf(operationId,phase),fingerprint=hash({...plan,return:undefined});
    const row={schemaVersion:3,ownerPid:process.pid,operationId,phase,apps,createdAt:now(),updatedAt:now(),fingerprint,status:'applying',count:0,steps:[]};
    const project=plan.target?.projectPath;
    if(project)row.projectKey=projectKey(project);
    let filename=path.join(dir,name);
    const root=route&&project?jobs.job(project,{box,home,requireGrant:true,create:!existingOnly}):null;
    if(root)filename=entry(root,name);
    function prior(check){
      let existing;
      try{existing=read(check)}catch{throw Error('RECOVERY_REQUIRED')}
      if(!existing)throw Error('RECOVERY_REQUIRED');
      if(existing.fingerprint!==fingerprint)throw Error('OPERATION_CONFLICT');
      existing=unpack(existing,check);
      files.set(existing,check);
      return {row:existing,replayed:true};
    }
    if(fs.existsSync(filename))return prior(filename);
    const other=location(name);
    if(fs.existsSync(other))return prior(other);
    if(existingOnly)throw Error('OPERATION_NOT_FOUND');
    if(root){
      fs.mkdirSync(locators,{recursive:true});
      const pointer=path.join(locators,name);
      try{fs.writeFileSync(pointer,JSON.stringify({job:root}),{flag:'wx',mode:0o600,flush:true});}
      catch(e){if(e.code!=='EEXIST')throw e;return prior(location(name));}
    }
    fs.mkdirSync(path.dirname(filename),{recursive:true});
    try{
      fs.writeFileSync(filename,JSON.stringify(row),{flag:'wx',mode:0o600,flush:true});
      files.set(row,filename);
      return {row};
    }catch(e){
      if(e.code!=='EEXIST')throw e;
      return prior(filename);
    }
  }
  function get(p){
    const name=nameOf(p.id,p.phase);
    const filename=route&&p.projectPath?entry(jobs.job(p.projectPath,{box,home}),name):location(name);
    const v=unpack(read(filename)||{},filename);
    if(!v||v.operationId!==p.id||v.phase!==(p.phase||'apply')||(p.app&&p.app!=='all'&&!v.apps.includes(p.app)))throw Error('OPERATION_NOT_FOUND');
    if(p.projectPath&&v.projectKey&&v.projectKey!==projectKey(p.projectPath))throw Error('OPERATION_TARGET_MISMATCH');
    files.set(v,filename);
    return v;
  }
  function list(p={}){
    const rows=[],seen=new Set();
    function add(filename){
      if(seen.has(filename))return;
      seen.add(filename);
      try{
        const row=read(filename);
        if(p.app&&p.app!=='all'&&!row.apps.includes(p.app)||p.phase&&p.phase!==row.phase)return;
        if(p.action==='audit-applying'&&!active.includes(row.status))return;
        const {operationId,status,updatedAt,apps,phase,count,stage}=row;
        rows.push({operationId,status,updatedAt,apps,phase,count,stage});
      }catch{rows.push({status:'unreadable',file:path.basename(filename)})}
    }
    const scan=(folder,locate=false)=>{
      if(!fs.existsSync(folder))return;
      for(const item of fs.readdirSync(folder,{withFileTypes:true})){
        if(!item.isFile()||!/^[a-f0-9]{64}\.json$/.test(item.name))continue;
        try{add(locate?location(item.name):path.join(folder,item.name))}
        catch{rows.push({status:'unavailable',file:item.name})}
      }
    };
    if(!route||!p.projectPath)scan(dir);
    if(route){
      if(p.projectPath)scan(jobs.runtime(jobs.job(p.projectPath,{home,box}),'shared'));
      else if(p.action==='audit-applying')scan(locators,true);
      else for(const root of jobs.roots(home,box))scan(jobs.runtime(root,'shared'));
    }
    rows.sort((a,b)=>String(b.updatedAt).localeCompare(String(a.updatedAt)));
    const offset=p.offset||0,limit=p.limit||20;
    return {status:'success',total:rows.length,items:rows.slice(offset,offset+limit),nextOffset:offset+limit<rows.length?offset+limit:null};
  }
  // A startup check has no reason to open historical journals, reports or unopened jobs.
  function startup(hosts,app){
    const sessionRoots=new Set(),items=[];
    const response={status:'success',scope:'open-projects',total:0,items,nextOffset:null};
    for(const h of hosts){
      if(!h.connected||!h.projectPath)continue;
      try{
        const root=jobs.job(h.projectPath,{home,box});
        if(jobs.registered(root,home,box))sessionRoots.add(path.resolve(root).toLowerCase());
      }catch{response.status='unverified'}
    }
    if(!sessionRoots.size||!route||!fs.existsSync(locators))return response;
    for(const hint of fs.readdirSync(locators,{withFileTypes:true})){
      if(!hint.isFile()||!/^[0-9a-f]{64}\.json$/.test(hint.name))continue;
      try{
        const dir=read(jobs.safe(locators,hint.name))?.job;
        if(!dir||!sessionRoots.has(path.resolve(dir).toLowerCase()))continue;
        const activeRow=read(entry(dir,hint.name));
        if(!activeRow||nameOf(activeRow.operationId,activeRow.phase)!==hint.name)throw Error('POINTER_CHANGED');
        if(!active.includes(activeRow.status)||app&&app!=='all'&&!activeRow.apps.includes(app))continue;
        response.total++;
        if(items.length<5){
          const {operationId,stage,phase,status,count,updatedAt}=activeRow;
          items.push({operationId,stage,phase,status,count,updatedAt});
        }
      }catch{response.status='unverified'}
    }
    if(response.total>5)response.truncated=true;
    return response;
  }
  function claim(row){
    if(row.status==='applying'&&row.ownerPid&&row.ownerPid!==process.pid){
      let alive=true;
      try{process.kill(row.ownerPid,0);}catch(e){if(e.code==='ESRCH')alive=false;}
      if(alive)throw Error('OPERATION_IN_PROGRESS');
    }
    const filename=files.get(row)||file(row.operationId,row.phase);
    const lock=filename+'.resume.lock';
    try{fs.writeFileSync(lock,JSON.stringify({pid:process.pid}),{flag:'wx'})}
    catch(e){if(e.code==='EEXIST')throw Error('OPERATION_IN_PROGRESS');throw e;}
    const current=read(filename);
    if(!current||current.updatedAt!==row.updatedAt||current.count!==row.count||current.status!==row.status){
      fs.unlinkSync(lock);throw Error('RELOAD_OPERATION');
    }
    row.ownerPid=process.pid;
    return ()=>{if(read(lock)?.pid===process.pid)fs.unlinkSync(lock)};
  }
  return {begin,commit,get,list,file,claim,startup};
}
module.exports={journal,active};
