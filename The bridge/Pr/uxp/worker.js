'use strict';

const uxp=require('uxp'),api=require('premierepro'),operations=require('./operations.js');
const local=uxp.storage.localFileSystem;
const workerVersion='0.5.11',hostVersion=String(uxp.host.version),startedAt=Date.now();
const protocol=2,folderName='bridge-v2',sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
let running=false,stopping=false;

async function read(parent,name){
 let entry;
 try{entry=await parent.getEntry(name);}catch(e){
  if(/not found|does not exist|could not find/i.test(String(e)))return null;
  throw e;
 }
 return JSON.parse(await entry.read());
}

async function write(parent,name,value){
 const entry=await parent.createFile(name,{overwrite:true});
 await entry.write(JSON.stringify(value));
}

async function dispatch(folder,job){
 const p=job.payload;
 if(job.action==='activate-sequence')return operations.activateSequence(api,p);
 if(job.action==='effects')return operations.effect(api,p);
 if(job.action==='verify-effects')return operations.verifyEffect(api,p.request,p.receipt);
 if(job.action==='encoder')return require('./encoder.js').immediate(api,p);
 if(job.action==='advanced')return require('./advanced.js').execute(api,p);
 if(job.action==='editor')return require('./editor.js').execute(api,p);
 if(job.action==='library')return require('./library.js').execute(api,p);
 if(job.action==='references')return require('./references.js').references(api,p);
 if(job.action==='project-media')return require('./project-media.js').projectMedia(api,p);
 if(job.action==='clone-video')return require('./clone-video.js').cloneVideo(api,p);
 if(job.action==='linked-razor')return require('./timeline-razor.js').razor(api,p);
 if(job.action==='ripple-delete')return require('./ripple.js').ripple(api,p);
 if(job.action==='frames'){
  if(!Array.isArray(p.frames)||!p.frames.length||p.frames.length>12)throw Error('INVALID_FRAME_BATCH');
  const nativePath=folder.nativePath;
  if(typeof nativePath!=='string'||!nativePath)throw Error('UXP_PRIVATE_RENDER_PATH_UNAVAILABLE');
  const frames=p.frames.map(({seconds},index)=>{
   if(!Number.isFinite(seconds)||seconds<0)throw Error('INVALID_FRAME');
   return {seconds,outputPath:nativePath+'/'+job.id+'-'+index+'.png'};
  });
  return operations.exportFrames(api,{...p,frames});
 }
 throw Error('UNKNOWN_UXP_ACTION');
}

async function processJob(folder,job){
 if(typeof job.id!=='string'||!/^[a-f0-9]{32}$/.test(job.id))return;
 const claim=await read(folder,'claim.json');
 let response;
 if(claim&&claim.id===job.id){
  response=claim.complete?claim.response:{id:job.id,ok:false,code:'RECOVERY_REQUIRED'};
 }else if(job.protocol!==protocol||job.workerStartedAt!==startedAt||job.hostVersion!==hostVersion){
  response={id:job.id,ok:false,code:'UXP_WORKER_SESSION_CHANGED'};
 }else{
  await write(folder,'claim.json',{id:job.id,complete:false});
  try{response={id:job.id,ok:true,result:await dispatch(folder,job)};}
  catch(e){response={id:job.id,ok:false,code:String(e.message||e)};}
  await write(folder,'claim.json',{id:job.id,complete:true,response});
 }
 await write(folder,'response.json',response);
}

async function start(){
 if(running)return;
 running=true;
 stopping=false;
 try{
  const data=await local.getDataFolder();
  const entries=await data.getEntries();
  const folder=entries.find(entry=>entry.name===folderName)||await data.createFolder(folderName);
  if(!folder.isFolder)throw Error('UXP_BRIDGE_STORAGE_NOT_FOLDER');
  console.info('SK '+workerVersion+' ready for Premiere '+hostVersion);
  let delay=250,lastIssue='';const status=async msg=>{if(lastIssue===msg)return;lastIssue=msg;try{await write(folder,'sk-status.json',{state:msg,startedAt,hostVersion,workerVersion});}catch(ignore){}};await status('startup');
  while(!stopping){
   try{
    const endpoint=await read(folder,'endpoint.json');
    if(endpoint?.transport==='file-v2')break;
    if(endpoint?.transport==='websocket-v3'&&await require('./socket.js').connect(folder,endpoint,{hostVersion,startedAt,workerVersion},{read,write,dispatch,status}))delay=250;
   }catch(e){await status(String(e.message||e).replace(/[0-9a-f]{20,}/gi,'[redacted]').slice(0,150));}
   if(!stopping)await sleep(delay);
   delay=Math.min(delay*2,5000);
  }
  while(!stopping){
   if((await read(folder,'endpoint.json'))?.transport!=='file-v2')break;
   await write(folder,'heartbeat.json',{protocol,time:Date.now(),workerVersion,hostVersion,startedAt});
   let job;
   try{job=await read(folder,'request.json');}catch(e){if(!(e instanceof SyntaxError))throw e;}
   if(job)await processJob(folder,job);
   await sleep(500);
  }
 }catch(e){console.error('SK: '+e.message);}
 finally{running=false;}
}

uxp.entrypoints.setup({
 commands:{'status-sk'(){if(running)console.info('SK '+workerVersion+' is running for Premiere '+hostVersion);else void start();}},
 plugin:{create(){void start();},destroy(){stopping=true;try{require("./socket.js").disconnect();}catch(ignore){}}}
});
