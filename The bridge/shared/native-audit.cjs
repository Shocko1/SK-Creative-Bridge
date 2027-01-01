'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const key=s=>crypto.createHash('sha256').update(s).digest('hex').slice(0,24);
const jobs=require('./workspace.cjs');
function auditNative(p={},base=path.join(__dirname,'..'),options={}){
 const byApp={},rows=[],box=path.dirname(base),opts={box,home:options.home||jobs.user};
 const selected=p.projectPath?jobs.job(p.projectPath,opts):null;
 const routes=selected?[selected]:base===path.join(__dirname,'..')||options.home?jobs.roots(opts.home,box):[];
 for(const app of ['pr','ae','me']){
  if(p.app&&p.app!=='all'&&p.app!==app)continue;
  const roots=[...routes.map(dir=>jobs.runtime(dir,app,'operations'))];
  const old=path.join(base,{pr:'Pr',ae:'Ae',me:'Me'}[app],'runtime','operations');
  if(!selected)roots.push(old);
  const stats=byApp[app]={applying:0,uncertain:0,otherOpen:0,unreadable:0};
  function visit(dir,root){
   for(const file of fs.readdirSync(dir,{withFileTypes:true})){
    const name=path.join(dir,file.name);
    if(file.isSymbolicLink())continue;
    if(file.isDirectory()){visit(name,root);continue}
    if(!file.isFile()||!file.name.endsWith('.json'))continue;
    const receipt=key(path.resolve(name)), entry={app,receipt,scope:root===old?'legacy':'project'};
    let data;
    try{
      if(fs.statSync(name).size>64*1024*1024)throw Error('LARGE');
      data=JSON.parse(fs.readFileSync(name,'utf8').replace(/^\uFEFF/,''));
      if(!data||typeof data!=='object')throw Error('INVALID');
    }catch{stats.unreadable++;rows.push({...entry,status:'unreadable'});continue}
    if(!['applying','pending','running','uncertain','interrupted','partial'].includes(data.status))continue;
    stats[['applying','uncertain'].includes(data.status)?data.status:'otherOpen']++;
    const req=data.request||data.plan||{},target=data.target||req.target||{};
    const project=target.projectPath||req.projectPath||data.projectPath;
    const id=data.operationId||req.operationId;
    const projectClass=typeof project!=='string'?'unknown':
      (/(^|[\\/])One time use things[\\/]/i.test(project)||req.testOnly===true)?'testPath':'requiresReview';
    rows.push({...entry,status:data.status,projectClass,
      projectRef:typeof project==='string'?key(project.replace(/\\/g,'/').toLowerCase()):null,
      operationId:typeof id==='string'&&/^[a-z0-9_.-]{1,100}$/i.test(id)?id:undefined,
      kind:typeof data.kind==='string'&&/^[a-z0-9_.-]{1,64}$/i.test(data.kind)?data.kind:'unclassified',
      receiptCount:Array.isArray(data.receipts)?data.receipts.length:undefined});
   }
  }
  for(const root of new Set(roots))if(fs.existsSync(root)&&!fs.lstatSync(root).isSymbolicLink())visit(root,root);
 }
 rows.sort((a,b)=>a.app.localeCompare(b.app)||a.receipt.localeCompare(b.receipt));
 const offset=p.offset||0,limit=p.limit||20;
 return {byApp,total:rows.length,items:rows.slice(offset,offset+limit),nextOffset:offset+limit<rows.length?offset+limit:null,readOnly:true};
}
module.exports={auditNative};
