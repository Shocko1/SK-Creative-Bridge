'use strict';
// Explicit open at an already connected host, after launch. Never wakes the app via shell file association.
const path=require('node:path'),fs=require('node:fs'),crypto=require('node:crypto');
const tr=require('./transport.cjs'),policy=require('./policy.cjs');
const equal=(a,b)=>!!a&&!!b&&path.resolve(a).toLowerCase()===path.resolve(b).toLowerCase();
async function attach(app,project,io=tr,scope=policy,requireOpen=false){
 if(!['pr','ae'].includes(app)||typeof project!=='string'||!path.isAbsolute(project)||
   path.extname(project).toLowerCase()!==(app==='pr'?'.prproj':'.aep'))throw Error('INVALID_PROJECT_PATH');
 const projectPath=scope.allowed(project,'read');
 if(scope===policy&&!fs.statSync(projectPath).isFile())throw Error('PROJECT_NOT_FILE');
 const state=await io.state(app);
 if(!state.connected||!state.sessionId||state.readiness==='busy')throw Error('EDITOR_NOT_READY');
 if(state.projectPath&&!equal(state.projectPath,projectPath))throw Error('ANOTHER_PROJECT_IS_OPEN');
 if(app==='pr'){
  const s=await io.request(app,'/project',{action:'status'},state.sessionId);
  if(s.ok!==true||s.unsavedDocument||s.projectPath&&!equal(s.projectPath,projectPath))throw Error('ANOTHER_PROJECT_IS_OPEN');
 }else if(!state.projectPath&&state.readiness!=='emptyProject')throw Error('ANOTHER_PROJECT_IS_OPEN');
 if(!state.projectPath){
  if(requireOpen)throw Error('QUIET_OPEN_REQUIRES_ACTIVE_PROJECT');
  const reply=await io.request(app,'/project',{action:'open',projectPath,operationId:'open-'+crypto.randomUUID()},state.sessionId,60000);
  if(reply.status!=='success'||reply.ok===false)throw Error(reply.code||'PROJECT_OPEN_FAILED');
 }
 const current=await io.state(app);
 if(!current.connected||current.sessionId!==state.sessionId||!equal(current.projectPath,projectPath))throw Error('PROJECT_OPEN_UNVERIFIED');
 return {status:'success',attached:!!state.projectPath,connection:current};
}
if(require.main===module)attach(process.argv[2],process.argv[3],tr,policy,process.argv.includes('--already-open')).then(result=>console.log(JSON.stringify(result)))
 .catch(e=>{console.log(JSON.stringify({status:'error',code:/^[A-Z][A-Z_]+$/.test(e.message)?e.message:'PROJECT_OPEN_FAILED'}));process.exitCode=1}).finally(tr.close);
module.exports={attach};
