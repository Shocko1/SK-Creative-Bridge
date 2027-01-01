'use strict';
const {norm}=require('./operations.js');
const {projectFor,id}=require('./library.js');
const {itemGuid,asFolder,timelineInventory}=require('./project-media.js');
function demand(test,code){if(!test)throw Error(code);}
async function scan(api,project,p){
 const pending=[await project.getRootItem()],matches=[];
 let count=0;
 while(pending.length){
  const folder=pending.pop();
  for(const child of await folder.getItems()){
   demand(++count<=30000,'PROJECT_TREE_TOO_LARGE');
   const inner=asFolder(api,child);if(inner){pending.push(inner);continue;}
   const itemId=itemGuid(api,child);
   if(p.itemGuid&&id(p.itemGuid)!==itemId)continue;
   let clip;
   try{clip=api.ClipProjectItem.cast(child)}catch(e){continue}
   if(!clip||await clip.isSequence()||await clip.isMulticamClip()||await clip.isMergedClip())continue;
   const mediaPath=await clip.getMediaFilePath();
   if(!mediaPath||!/^(?:[A-Za-z]:[\\/]|\/)/.test(mediaPath)||/\.(?:aepx?|prproj|mogrt)$/i.test(mediaPath))continue;
   const offline=!!await clip.isOffline();
   if(p.action==='list-offline'&&!offline)continue;
   const origin=typeof clip.getOriginatingProjectPath==='function'?await clip.getOriginatingProjectPath():null;
   const external=!!(origin&&norm(origin)!==norm(project.path));
   const hasProxy=!!await clip.hasProxy();
   const data={itemGuid:itemId,name:child.name,mediaPath,offline,external,
    canRelink:!external&&!!await clip.canChangeMediaPath(),canProxy:!external&&!!await clip.canProxy(),
    hasProxy,proxyPath:hasProxy?await clip.getProxyPath():null};
   matches.push({clip,data});
  }
 }
 return matches;
}
async function references(api,p){
 const pr=await projectFor(api,p),projectGuid=id(pr.guid);
 const rows=await scan(api,pr,p);
 if(['list-offline','list-media'].includes(p.action)){
  const off=p.offset||0,end=off+(p.limit||50);
  return {projectGuid,total:rows.length,items:rows.slice(off,end).map(r=>r.data),nextOffset:end<rows.length?end:null};
 }
 demand(rows.length===1&&p.itemGuid,'UNIQUE_ITEM_REQUIRED');
 const {clip,data}=rows[0],pre=await timelineInventory(api,pr,data.itemGuid);
 const summary={projectGuid,...data,references:pre.references};
 if(p.action==='proxy-status')return summary;
 demand(['relink','attach-proxy'].includes(p.action)&&!data.external,'INVALID_PROJECT_MEDIA_ACTION');
 demand(JSON.stringify(summary)===JSON.stringify(p.guard),'MEDIA_REFERENCES_CHANGED');
 await projectFor(api,p);
 if(p.action==='relink'){
  demand(data.canRelink&&norm(p.sourcePath)!==norm(data.mediaPath),'RELINK_UNAVAILABLE');
  demand(await clip.changeMediaFilePath(p.sourcePath,false),'RELINK_REFUSED');
 }else{
  demand(data.canProxy&&!data.offline&&!data.hasProxy,'ATTACH_PROXY_UNAVAILABLE');
  demand(await clip.attachProxy(p.sourcePath,false,false),'PROXY_REFUSED');
 }
 const next=await scan(api,pr,p);
 demand(next.length===1,'PROJECT_MEDIA_DISAPPEARED');
 const now=next[0].data;
 demand(!now.offline&&norm(now.mediaPath)===norm(p.action==='relink'?p.sourcePath:data.mediaPath),'MASTER_PATH_UNVERIFIED');
 demand(p.action==='relink'?norm(now.proxyPath)===norm(data.proxyPath):now.hasProxy&&norm(now.proxyPath)===norm(p.sourcePath),'PROXY_PATH_UNVERIFIED');
 const post=await timelineInventory(api,pr,data.itemGuid);
 demand(JSON.stringify(pre)===JSON.stringify(post),'MEDIA_REFERENCES_CHANGED');
 return {projectGuid,...now,references:post.references};
}
module.exports={references,scan};
