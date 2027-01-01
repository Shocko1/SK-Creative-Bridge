'use strict';
// Build an editable single-run text template for the coordinated Premiere round trip.
const path=require('node:path'),assert=require('node:assert/strict'),fs=require('node:fs');
const tr=require('../../shared/transport.cjs'),{context}=require('./live-deep.cjs');
async function main(){
 const t=context('verify-title');
 try{
  await t.begin();
  const compId=await t.comp('SK Label',2),[layerId]=await t.layers(compId,[{kind:'text',name:'Label',position:[240,182],text:'SK Label',fontSize:40,color:[1,1,1],start:0,end:2}]);
  await t.set('composition','nameTemplate',{compId,name:'SK Label'});
  const r=await t.set('composition','addTemplateControl',{compId,layerId,path:[{matchName:'ADBE Text Properties'},{matchName:'ADBE Text Document'}],name:'Source Text'});
  assert.equal(r.template.count,1);
  await t.save();
  const outputPath=path.join(t.dir,'SK Label.mogrt');
  const out=await t.set('composition','exportTemplate',{compId,outputPath});
  assert.ok(out.archive.definition&&fs.statSync(outputPath).size>0);
  t.note('verified',{outputPath,bytes:out.archive.size});
  await t.save();await t.close();t.note('complete',{outputPath});
 }catch(e){t.note('failed',{code:e.message.slice(0,253)});throw e;}
}
if(require.main===module)main().catch(e=>{console.error(e.stack);process.exitCode=1}).finally(tr.close);
