'use strict';
const fs=require('node:fs');
const {invoke}=require('./bridge-client.cjs');
const {MAX_PLAN}=require('./plans.cjs');
function readInput(file){
 const stdin=file===null;
 if(!stdin&&(typeof file!=='string'||!file||!file.toLowerCase().endsWith('.json')))throw Error('INVALID_PLAN_FILE');
 const name=stdin?null:require('./policy.cjs').allowed(require('node:path').resolve(file),'read');
 const fd=stdin?0:fs.openSync(name,'r');
 try{
  if(!stdin){
   const stat=fs.fstatSync(fd);
   if(!stat.isFile())throw Error('INVALID_PLAN_FILE');
   if(stat.size>MAX_PLAN)throw Error('PLAN_TOO_LARGE');
  }
  const chunks=[];let size=0;
  while(true){
   const chunk=Buffer.allocUnsafe(Math.min(65536,MAX_PLAN-size+1));
   const count=fs.readSync(fd,chunk,0,chunk.length,null);
   if(!count)break;
   size+=count;
   if(size>MAX_PLAN)throw Error('PLAN_TOO_LARGE');
   chunks.push(chunk.subarray(0,count));
  }
  let result;
  try{result=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)));}catch{throw Error('INVALID_INPUT');}
  if(!result||typeof result!=='object'||Array.isArray(result))throw Error('INVALID_INPUT');
  return result;
 }finally{if(!stdin)fs.closeSync(fd);}
}
async function main(argv){
  let cmd=argv.shift()||'help';
  if(cmd==='--help')cmd='help';
  if(cmd==='maintenance')return require('./maintenance.cjs').run(argv);
  if(cmd==='doctor')return require('./diagnostics.cjs').run(argv);
  if(cmd==='grant'||cmd==='revoke'){
    if(!argv[0]||argv.length>2)throw Error('USAGE_GRANT_ROOT_READ_EDIT_EXPORT');
    return require('./policy.cjs').grant(argv[0],(argv[1]||'read').split(','),cmd==='revoke');
  }
  let data={},options={},inputSeen=false;
  while(argv.length){
    const flag=argv.shift();
    if(flag==='--file'||flag==='--stdin'){
      if(inputSeen)throw Error('AMBIGUOUS_INPUT');
      inputSeen=true;
      data=readInput(flag==='--stdin'?null:argv.shift());
    }else if(flag==='--summary'||flag==='--details'){
      if(cmd==='execute')options.return=flag.slice(2);
    }else if(flag==='--preview')options.phase='preview';
    else if(flag==='--offline'&&cmd==='help')options.live=false;
    else if(flag==='--capabilities'&&cmd==='help')options.capabilities=true;
    else if(flag==='--capture-history'&&cmd==='execute')options.captureHistory=true;
    else if(flag==='--attached'&&cmd==='execute')options.attachedOnly=true;
    else if(flag==='--resume'&&cmd==='execute')options.resume=true;
    else if(flag==='--resume-with-windows'&&cmd==='execute')options.resumeWithWindows=true;
    else if(flag==='--doctor')options.doctor=true;
    else if(/^--(app|action|id|topic|projectPath|phase|confirm|waitMs|limit|offset)$/.test(flag)&&argv.length) {
      const k=flag.slice(2);
      options[k]=['waitMs','limit','offset'].includes(k)?Number(argv.shift()):argv.shift();
    }else throw Error('INVALID_ARGUMENT');
  }
  if(data?.resumeWithWindows)throw Error('WINDOW_RESUME_REQUIRES_CALLER');
  if(options.attachedOnly&&options.resumeWithWindows)throw Error('CONFLICTING_WINDOW_OPTIONS');
  return invoke(cmd,{...data,...options},true);
}
if(require.main===module)main(process.argv.slice(2)).catch(e=>({status:'error',code:/^[A-Z_]+$/.test(e.message)?e.message:'INVALID_CLI_REQUEST'})).then(result=>{
  console.log(JSON.stringify(result));
  if(['error','failed','uncertain','partial','interrupted'].includes(result.status))process.exitCode=1;
});
module.exports={main};
