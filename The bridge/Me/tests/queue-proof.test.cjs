'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),path=require('node:path'),os=require('node:os'),fs=require('node:fs');
const {verify}=require('../queue-proof.cjs');
test('a stopped queue with user work or unattended changes is never considered a private render',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'sk-queue-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const base=path.join(dir,'Adobe','Adobe Media Encoder','27.0');fs.mkdirSync(base,{recursive:true});
 const batch=path.join(base,'batch.xml'),prefs=path.join(base,'AMEPrefs.xml');
 const safe='<key>PrefKeyShutdownOnDoneQueue</key>\r\n<false/>\n<key>StartWhenIdle</key>\n<false />';
 const clear='<?xml version="1.0" encoding="UTF-8"?>\n<PremiereData Version="3">\n<BatchVersion>2</BatchVersion>\n</PremiereData>';
 const proof=()=>verify('27.0.1.6',dir);
 assert.throws(proof,/UNAVAILABLE/);fs.writeFileSync(batch,clear);fs.writeFileSync(prefs,safe);
 assert.match(proof(),/^[0-9a-f]{64}$/);
 const status={ok:true,encoderTarget:'ame-27.0',sessionId:'session',batchStatus:'stopped'};
 const observe=(patch={},expected)=>require('../queue-proof.cjs').observe(async (kind,p)=>{
  assert.equal(kind,'mediaEncoder');assert.deepEqual(p,{action:'encoder-status'});return {...status,...patch};
 },'27.0.1.6',expected,dir);
 const visit=await observe();
 assert.deepEqual(await observe({},visit),visit);
 await assert.rejects(observe({sessionId:'second'},visit),/QUEUE_CHANGED/);
 await assert.rejects(observe({batchStatus:'running'}),/QUEUE_BUSY/);
 await assert.rejects(observe({encoderTarget:'ame-26.0'}),/VERSION_UNVERIFIED/);
 fs.writeFileSync(batch,clear.replace('</PremiereData>','<WaitingJob>USER</WaitingJob></PremiereData>'));
 await assert.rejects(observe({},visit),/NOT_EMPTY/);
 assert.throws(proof,/NOT_EMPTY/);fs.writeFileSync(batch,clear);
 for(const bad of [safe.replace('false/','true/'),safe.replace('false /','true/'),safe+safe,'<key>StartWhenIdle</key><false/>']){
  fs.writeFileSync(prefs,bad);assert.throws(proof,/PREFERENCES/);
 }
});
