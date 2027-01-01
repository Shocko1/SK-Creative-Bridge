'use strict';
// Local developer fixture cleanup. The editor must be the same empty test
// process twice. A client request alone never grants permission to exit.
const fs=require('fs'),path=require('path');
async function request(server,input,now=Date.now){
 if(!server.store.useJobPaths||!server.session?.owner||!input||!/^[0-9a-f]{48}$/.test(input.confirm||'')||
    Object.keys(input).length!==1)throw Error('LOCAL_TEST_TICKET_REQUIRED');
 const file=path.join(server.sessionDirectory,'retire-empty-test.json');
 const verify=()=>{
  const stat=fs.lstatSync(file);
  if(!stat.isFile()||stat.nlink!==1||stat.size>1024||fs.realpathSync(file)!==file||Math.abs(now()-stat.mtimeMs)>15000)
   throw Error('INVALID_TEST_TICKET');
  const receipt=JSON.parse(fs.readFileSync(file,'utf8'));
  if(receipt.adapter!==process.pid||receipt.session!==server.generation||receipt.confirm!==input.confirm||
     !Number.isSafeInteger(receipt.issued)||Math.abs(now()-receipt.issued)>15000||
     receipt.pid!==server.session.owner.pid||receipt.startedAt!==server.session.owner.startedAtMs)
    throw Error('STALE_TEST_TICKET');
 };
 verify();
 const release=server.store.lock();
 let expected;
 try{
  if(server.reloading||server.active||server.pendingState)throw Error('AE_HOST_BUSY');
  const v=await server.status();
  require('./close-guard.cjs').requireIdle(v);
  if(v.readiness!=='emptyProject'||v.projectPath||v.items!==0||v.dirty!==false||
     v.renderQueueItems!==0||v.revision==null||!v.documentInstance)throw Error('EMPTY_EDITOR_REQUIRED');
  expected={documentInstance:v.documentInstance,expectedRevision:v.revision};
  verify();fs.unlinkSync(file);
  server.reloading=true;
 }finally{release()}
 setTimeout(()=>server.host.command('retireEmptyTest',expected).then(()=>{
  server.reloading=false;
 }).catch(()=>{server.reloading=false}),180);
 return {status:'pending',action:'retire-empty',verified:false};
}
module.exports={request};
