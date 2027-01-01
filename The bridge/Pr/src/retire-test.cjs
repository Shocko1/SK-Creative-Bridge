'use strict';
// Developer installation tests only. Requires an out-of-band, short-lived, single-use local
// ticket. No desktop automation, no force, no closing documents and no general process API.
const fs=require('fs'),path=require('path');
const {hash}=require('./store.cjs');
async function request(server,p){
 if(!server.store.useJobPaths||!p||!/^[a-f0-9]{48}$/.test(p.confirm||''))throw Error('LOCAL_TEST_TICKET_REQUIRED');
 const file=path.join(path.dirname(server.sessionFile),'retire-empty-test.json');
 const stats=fs.lstatSync(file);
 if(!stats.isFile()||stats.nlink!==1||stats.size>1024||fs.realpathSync(file)!==file||Math.abs(Date.now()-stats.mtimeMs)>15000)throw Error('INVALID_TEST_TICKET');
 const proof=JSON.parse(fs.readFileSync(file,'utf8'));
 const owner=server.session?.owner;
 if(!owner||!Number.isSafeInteger(owner.pid)||owner.pid<=0||!Number.isSafeInteger(owner.startedAtMs)||owner.startedAtMs<=0||
    proof.ownerPid!==owner.pid||proof.startedAt!==owner.startedAtMs||proof.build!==owner.build||
    proof.pid!==process.pid||proof.session!==hash([server.token,server.session.port]).slice(0,24)||proof.confirm!==p.confirm||
    !Number.isSafeInteger(proof.issued)||Math.abs(Date.now()-proof.issued)>15000)throw Error('STALE_TEST_TICKET');
 const release=server.store.lock();
 try{
  const q=server.dispatchHealth?.();
  if(server.reloading||server.uxp.pending||q?.busy||q?.fault)throw Error('HOST_BUSY');
  const v=await server.host('projectStatus',{});
  if(!v.ok||v.projectPath!==null||v.unsavedDocument!==false||v.production!==false||v.projectCount!==0||![null,false].includes(v.dirty))throw Error('EMPTY_EDITOR_REQUIRED');
  const home=await server.uxp.call('library',{action:'document-state'});
  if(!home?.home||home.unsavedDocument!==false||home.projectPath!==null)throw Error('UXP_HOME_REQUIRED');
  const me=await server.host('mediaEncoder',{action:'encoder-status'});
  if(me?.code!=='AME_NOT_RUNNING')throw Error('ENCODER_BUSY');
  if(Math.abs(Date.now()-proof.issued)>15000||fs.readFileSync(file,'utf8')!==JSON.stringify(proof))throw Error('STALE_TEST_TICKET');
  fs.unlinkSync(file);
  server.reloading=true;
 }finally{release()}
 setTimeout(()=>server.host('retireEmptyTest',{}).then(v=>{
  if(!v.ok)server.reloading=false;
 }).catch(()=>{server.reloading=false}),160);
 return {status:'pending',action:'retire-empty',verified:false};
}
module.exports={request};
