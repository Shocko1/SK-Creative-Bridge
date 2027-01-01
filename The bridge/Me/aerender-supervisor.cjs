'use strict';
const fs=require('fs'),path=require('path'),{spawn}=require('child_process');
const {atomic,read,hash}=require('../Pr/src/store.cjs');

function directory({root,operationId,projectPath}){
 if(!path.isAbsolute(root)||typeof operationId!=='string'||!operationId.trim()||operationId.length>200)throw Error('INVALID_RENDER_OPERATION');
 const old=path.join(root,'The bridge','Me','runtime','renders',hash(operationId));
 if(!projectPath||fs.existsSync(old))return old;
 const jobs=require('../shared/workspace.cjs');
 return jobs.runtime(jobs.job(projectPath,{box:root,create:true}),'me','renders',hash(operationId));
}
function quote(value){
 if(typeof value!=='string'||value.includes('\0'))throw Error('INVALID_ARGUMENT');
 return '"'+value.replace(/(\\*)"/g,'$1$1\\"').replace(/\\+$/,m=>m+m)+'"';
}
// File.Replace can briefly deny opens on Windows. Retry the read only. A missing
// first snapshot is pending, and an unreadable state must never trigger a new render.
function readState(file){
 for(let n=0;;n++){
  try{return JSON.parse(fs.readFileSync(file,'utf8'))}
  catch(e){
   if(e.code==='ENOENT')return null;
   if(!['EBUSY','EAGAIN'].includes(e.code)||n>=5)throw e;
   try{Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,2<<n)}catch{}
  }
 }
}
function status(p){
 const dir=directory(p),request=read(path.join(dir,'request.json'));
 if(!request||request.operationId!==p.operationId)throw Error('RENDER_NOT_FOUND');
 let state;
 try{state=readState(path.join(dir,'state.json'))}
 catch(e){
  if(!['EBUSY','EAGAIN'].includes(e.code))throw e;
  return {status:'pending',operationId:p.operationId,phase:'readingStatus',cancellable:false,code:'RENDER_STATE_BUSY'};
 }
 if(!state)state={status:'pending',operationId:p.operationId,phase:'starting',cancellable:false};
 if(state.operationId!==p.operationId)throw Error('RENDER_RECEIPT_MISMATCH');
 if(state.status==='pending'&&fs.existsSync(path.join(dir,'cancel.request'))&&state.phase!=='checkingOutputs'){
  state.phase='cancelRequested';state.cancellable=false;
 }
 return state;
}
function cancel(p){
 const current=status(p);
 if(current.status!=='pending'||['checkingOutputs','readingStatus'].includes(current.phase))return current;
 const file=path.join(directory(p),'cancel.request');
 try{fs.writeFileSync(file,String(Date.now()),{flag:'wx'});}catch(e){if(e.code!=='EEXIST')throw e;}
 return status(p);
}
function validate(exe,args,outputs,installation){
 if(!Array.isArray(args)||!Array.isArray(outputs)||!outputs.length||outputs.some(file=>typeof file!=='string'||!path.isAbsolute(file)))throw Error('INVALID_RENDER_INPUT');
 if(args.some(v=>typeof v!=='string'||/^-reuse$/i.test(v)))throw Error('INVALID_RENDER_ARGUMENT');
 if(!path.isAbsolute(exe)||!fs.statSync(exe).isFile())throw Error('RENDER_EXECUTABLE_MISSING');
 if(path.basename(exe).toLowerCase()!=='aerender.exe')throw Error('UNVERIFIED_RENDERER');
 const discovery=require('../shared/adobe-discovery.cjs');
 const actual=installation||discovery.select(discovery.discover(),'ae');
 if(!actual.pid||actual.app!=='ae'||!actual.eligible||!actual.aerender||
    fs.realpathSync(actual.aerender).toLowerCase()!==fs.realpathSync(exe).toLowerCase()||
    path.dirname(fs.realpathSync(actual.path)).toLowerCase()!==path.dirname(fs.realpathSync(exe)).toLowerCase())throw Error('UNVERIFIED_RENDERER');
 const at=args.indexOf('-output');
 if(at<0||args.lastIndexOf('-output')!==at||!outputs.includes(args[at+1]))throw Error('OUTPUT_IDENTITY_MISMATCH');
}
function fail(dir,id,code){
 const file=path.join(dir,'state.json');
 // This worker has exited. Retain its final receipt if it cannot be inspected.
 let previous;
 try{previous=readState(file)}catch(e){if(['EBUSY','EAGAIN'].includes(e.code))return;throw e}
 if(previous&&previous.status!=='pending')return;
 atomic(file,{operationId:id,status:'error',phase:'failed',cancellable:false,code});
}
function supervise(dir){
 const request=read(path.join(dir,'request.json'));
 const compiler=path.join(process.env.SystemRoot,'Microsoft.NET','Framework64','v4.0.30319','csc.exe');
 const runner=path.join(dir,'isolated-render.exe');
 const options={cwd:dir,windowsHide:true,shell:false,stdio:'ignore'};
 try{
  require('child_process').execFileSync(compiler,['/nologo','/target:exe','/platform:x64','/optimize+','/r:System.Web.Extensions.dll','/out:'+runner,path.join(__dirname,'RenderJob.cs')],{...options,stdio:'pipe',timeout:30000});
 }catch(e){atomic(path.join(dir,'state.json'),{operationId:request.operationId,status:'error',phase:'failed',cancellable:false,code:'RENDER_SUPERVISOR_BUILD_FAILED',reason:String(e.stdout||e.code).slice(-600)});return;}
 const child=spawn(runner,[],options);
 child.on('error',()=>fail(dir,request.operationId,'RENDER_SUPERVISOR_LAUNCH_FAILED'));
 child.once('close',()=>{fail(dir,request.operationId,'RENDER_SUPERVISOR_EXITED');try{fs.unlinkSync(runner);}catch{}});
}
function start(p){
 if(process.platform!=='win32')throw Error('WINDOWS_RENDER_ISOLATION_REQUIRED');
 const {root,operationId,exe,args,outputs}=p;
 validate(exe,args,outputs,p.installation);
 const config=JSON.parse(fs.readFileSync(path.join(root,'Tools','tools.json'),'utf8').replace(/^\uFEFF/,''));
 const node=path.resolve(root,config.node);
 if(!fs.statSync(node).isFile()||path.basename(node).toLowerCase()!=='node.exe')throw Error('REGISTERED_NODE_MISSING');
 const dir=directory(p),file=path.join(dir,'request.json');
 const command=[exe,...args].map(quote).join(' ');
 if(command.length>32000)throw Error('RENDER_COMMAND_TOO_LONG');
 const fingerprint=hash({operationId,exe,command,outputs});
 fs.mkdirSync(path.dirname(dir),{recursive:true});
 try{fs.mkdirSync(dir);}catch(e){
  if(e.code!=='EEXIST')throw e;
  if(read(file)?.fingerprint!==fingerprint)throw Error('OPERATION_CONFLICT');
  return {...status(p),replayed:true};
 }
 atomic(file,{operationId,exe,command,outputs,fingerprint});
 if(outputs.some(file=>fs.existsSync(file))){fail(dir,operationId,'RENDER_OUTPUT_OCCUPIED');return status(p);}
 try{
  const worker=spawn(node,[__filename,'--supervise',dir],{cwd:dir,detached:true,windowsHide:true,shell:false,stdio:'ignore'});
  worker.once('error',()=>fail(dir,operationId,'RENDER_SUPERVISOR_LAUNCH_FAILED'));
  worker.unref();
 }catch(e){fail(dir,operationId,'RENDER_SUPERVISOR_LAUNCH_FAILED');}
 return status(p);
}
if(require.main===module&&process.argv[2]==='--supervise')supervise(process.argv[3]);
module.exports={start,status,cancel,quote};

