'use strict';
// Only touches the two generated fixture directories. Refuse every other document.
const path=require('node:path'),fs=require('node:fs');
const home=path.resolve(__dirname,'../..'),{request}=require('../../The bridge/shared/transport.cjs');
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function run(){
 const a=await request('ae','/state',undefined,undefined,10000).catch(e=>({code:e.message}));
 const p=await request('pr','/project',{action:'status'});
 const scratch=path.join(home,'One time use things');
 const owned=(v,pattern)=>v&&pattern.test(path.relative(scratch,v).replace(/\\/g,'/'))&&fs.realpathSync(v)===v;
 console.log({ae:{status:a.status,code:a.code,items:a.items,dirty:a.dirty,fixture:!!owned(a.projectPath,/^ae-live-\w+\/Fixture.aep$/)},pr:{status:p.status,dirty:p.dirty,seq:p.sequenceCount}});
 if(!owned(p.projectPath,/^premiere-live-[a-zA-Z0-9]+\/Fixture\.prproj$/)||p.sequenceCount!==0)return;
 const projectPath=p.projectPath,documentId=p.documentId;
 const call=action=>request('pr','/project',{action,projectPath,documentId},undefined,18000);
 const pre=await call('tree');
 if(pre.status!=='success'||pre.totalItems>1)return;
 if(process.argv.includes('--refresh')){
  const response=await request('pr','/refresh',{});console.log('refresh',response.status);
  await sleep(4400);
 }
 console.log(await request('pr','/health'));
 const r=await call('save');
 console.log({status:r.status,code:r.code,diagnostics:r.diagnostics,saveResult:r.saveResult,dirty:r.dirty});
 if(r.status==='success'&&process.argv.includes('--close')){
   const end=await call('close');console.log({closed:end.closed,status:end.status,code:end.code});
 }
}
run().catch(e=>{console.error(e.message);process.exitCode=1});
