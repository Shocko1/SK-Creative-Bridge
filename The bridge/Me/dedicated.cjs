'use strict';
// The ability to start a batch is ephemeral. It is never accepted from the caller.
const path=require('node:path'),{execFile}=require('node:child_process'),{promisify}=require('node:util');
const proof=require('./queue-proof.cjs');
const discovery=require('../shared/adobe-discovery.cjs');
const buildMatrix=require('../shared/build-matrix.cjs');
const launch=promisify(execFile);
async function check(root,...args){
 const {stdout}=await launch(path.join(root,'Tools','In use','Python','python.exe'),['-I','-B',path.join(__dirname,'dedicated.py'),...args],{windowsHide:true,timeout:105000});
 const r=JSON.parse(stdout);
 if(!r?.ok)throw Error(r?.code||'AME_DEDICATED_SESSION_CHANGED');
 return r;
}
async function acquire(root,request){
 const target=discovery.select(discovery.discover(),'me');
 if(!buildMatrix.encoderEligible(target?.version))throw Error('AME_DEDICATED_BUILD_OR_QUEUE_CHANGED');
 // Do not launch an encoder for an unknown preset, mode or host combination.
 require('./direct.cjs').assertQualified(request,target.version);
 const before=proof.verify(target.version);
 const permit=await check(root);
 if(permit.version!==target.version||proof.verify(permit.version)!==before)throw Error('AME_DEDICATED_BUILD_OR_QUEUE_CHANGED');
 return {...permit,before,at:Date.now()};
}
async function assertExclusive(root,permit){
 if(!permit||Date.now()-permit.at>45000||proof.verify(permit.version)!==permit.before)throw Error('AME_QUEUE_CHANGED');
 await check(root,String(permit.pid),permit.stamp);
}
module.exports={acquire,assertExclusive};
