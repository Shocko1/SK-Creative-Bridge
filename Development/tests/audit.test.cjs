'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {auditNative}=require('../../The bridge/shared/native-audit.cjs');
test('native audit separates test paths from unresolved production work and never echoes requests',t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'sk-history-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 for(const [app,status] of [['Pr','applying'],['Ae','uncertain']]){
  const dir=path.join(root,app,'runtime','operations','sub');
  fs.mkdirSync(dir,{recursive:true});
  const request={projectPath:app==='Pr'?'F:/One time use things/abc.prproj':'F:/private/sample.aep',secret:'invisible',operationId:'op-123'};
  fs.writeFileSync(path.join(dir,'test.json'),JSON.stringify({request,status}));
  fs.writeFileSync(path.join(dir,'closed.json'),JSON.stringify({request,status:'complete'}));
 }
 const result=auditNative({limit:1},root);
 assert.equal(result.total,2);assert.equal(result.nextOffset,1);
 assert.equal(result.byApp.pr.applying,1);assert.equal(result.byApp.ae.uncertain,1);
 assert.equal(result.items[0].projectClass,'requiresReview');
 assert.equal(auditNative({app:'pr'},root).items[0].projectClass,'testPath');
 assert.doesNotMatch(JSON.stringify(result),/private|sample|invisible/);
 assert.deepEqual(auditNative({limit:1},root),result);
});
