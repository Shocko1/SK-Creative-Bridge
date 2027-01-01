'use strict';
// Project-local placement. The renderer may live in another drive or junction.
const fs=require('node:fs'),path=require('node:path');
function ensure(ok,code){if(!ok)throw Error(code);}
function read(file){
 const stat=fs.statSync(file);
 ensure(stat.isFile()&&stat.size<1048576,'INVALID_PLACEMENT_FILE');
 return JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,''));
}
function binding(root){
 ensure(typeof root==='string'&&path.isAbsolute(root),'EXPLICIT_WORKSPACE_REQUIRED');
 const base=fs.realpathSync.native(root);
 function local(file){
  const full=path.resolve(base,file);
  ensure(path.relative(base,full).split(path.sep)[0]!=='..'&&path.relative(full,fs.realpathSync.native(full))==='','UNEXPECTED_PLACEMENT_ORIGIN');
  return full;
 }
 ensure(path.relative(local('Tools/Project/motion/place.cjs'),fs.realpathSync.native(__filename))==='','WRONG_TOOLBOX');
 const reg=read(local('Tools/tools.json'));
 ensure(reg.motionPlace==='Tools/Project/motion/place.cjs','WRONG_PLACEMENT_BINDING');
 return local('The bridge/shared/bridge-client.cjs');
}
async function place(p,invoke){
 ensure(p&&typeof p==='object'&&p.target&&p.target.projectPath&&p.target.sequenceId&&p.target.sessionId,'LIVE_TARGET_REQUIRED');
 const {target,operationId,phase,return:style,...input}=p;
 ensure(typeof operationId==='string'&&operationId.length,'OPERATION_ID_REQUIRED');
 ensure(['media','mogrt'].includes(input.kind)&&typeof input.sourcePath==='string'&&path.isAbsolute(input.sourcePath),'MEDIA_PATH_REQUIRED');
 for(const n of ['videoTrack','audioTrack'])ensure(Number.isInteger(input[n])&&input[n]>=0&&input[n]<=63,'INVALID_TRACK');
 ensure(Number.isFinite(input.start)&&input.start>=0&&Number.isFinite(input.duration)&&input.duration>0,'INVALID_TIME');
 const status=await invoke('state',{app:'pr'}),h=status.hosts?.[0];
 ensure(h?.connected&&h.app==='pr'&&h.sessionId===target.sessionId,'PREMIERE_SESSION_CHANGED');
 ensure(path.isAbsolute(target.projectPath)&&h.projectPath&&path.relative(fs.realpathSync.native(h.projectPath),fs.realpathSync.native(target.projectPath))===''&&
   h.sequenceId===target.sequenceId&&(!target.documentId||target.documentId===h.documentId),'PLACEMENT_TARGET_CHANGED');
 return invoke('execute',{action:'pr.timeline.place',input,target,operationId,phase:phase??'apply',return:style??'summary'});
}
async function main(argv){
 const [flag,root,request]=argv;
 ensure(argv.length===3&&flag==='--root','USE_ROOT_AND_REQUEST_FILE');
 const {invoke}=require(binding(root));
 return place(read(request),invoke);
}
if(require.main===module)main(process.argv.slice(2)).catch(e=>({status:'error',code:/^[A-Z0-9_]+$/.test(e.message)?e.message:'INVALID_PLACEMENT_REQUEST'})).then(r=>{
 console.log(JSON.stringify(r));
 if(r.status!=='success')process.exitCode=1;
});
module.exports={binding,place,main};
