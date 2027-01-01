'use strict';
// Isolated compatibility test. No direct QE route, no arbitrary parameters,
// no writes on production assets and no second mutation after a lost reply.
const path=require('path'),fs=require('fs');
const {hash,atomic,read}=require('./store.cjs');
const {snapshot}=require('./persistence.cjs');
const {plan,qePair,verifyQE}=require('./clip-speed.cjs');
function check(ok,code){if(!ok)throw Error(code);}
function fixture(store,p){
 const {target:t,fixtureTest:test,operationId:id}=p,project=t.projectPath;
 check(p.action==='apply'&&store.useJobPaths&&typeof store.checkpoint==='function'&&test&&
   typeof test.run==='string'&&/^[a-f0-9]{10}$/.test(test.run)&&['qe-rate','qe-reverse'].includes(test.profile),'QE_FIXTURE_REQUIRED');
 const stem='pr-'+test.run+'-'+test.profile+'-';
 check(id===stem+'fixture-speed'&&typeof t.documentId==='string'&&!!t.documentId,'QE_FIXTURE_OPERATION_REQUIRED');
 const dir=path.dirname(project);
 check(path.dirname(dir)===path.join(store.root,'One time use things')&&/^pr-advanced-profiles-[a-zA-Z0-9]{6}$/.test(path.basename(dir))&&
   path.basename(project)==='Fixture.prproj'&&dir===store.workspace(t)&&fs.realpathSync(project)===project,'QE_OUTSIDE_TEST_PROJECT');
 const asset=name=>{
  const file=path.join(dir,name);check(fs.realpathSync(file)===file&&fs.statSync(file).isFile(),'QE_FIXTURE_FILE_REQUIRED');return file;
 };
 const meta=read(asset('fixture.json')),source=asset('fixture.mp4');
 check(meta?.source===source&&meta?.projectPath===project&&meta.operationPrefix===path.basename(dir),'QE_FIXTURE_METADATA');
 const batch=read(store.journal(t,stem+'assemble'));
 check(batch?.status==='complete'&&batch.lastSaved===0&&batch.receipts?.length===1&&batch.receipts[0].items?.length===2&&
   batch.target?.sequenceId===t.sequenceId&&batch.target?.projectPath===project&&batch.saveEvidence?.documentId===t.documentId&&
   batch.saveEvidence?.after?.sha256===test.savedHash&&snapshot(project).sha256===test.savedHash,'QE_SAVED_TEST_INSERT_REQUIRED');
 check(batch.receipts[0].items.every(i=>i.sourcePath===source&&i.track===0&&i.startTicks==='0'&&i.endTicks==='1524096000000'&&
   i.inPointTicks==='0'&&i.outPointTicks==='1524096000000'),'QE_SINGLE_TEST_CLIP_REQUIRED');
 const video=batch.receipts[0].items.find(v=>v.type==='video');
 check(video,'QE_VIDEO_REQUIRED');
 const reversed=test.profile==='qe-reverse';
 const edit={mode:'speed',nodeId:video.nodeId,rate:reversed?1:2,reversed,maintainAudioPitch:false};
 return {source,edit,sequenceName:'SK '+test.run+' '+test.profile};
}
async function execute(store,host,p){
 let release,record,file;
 try{
  release=store.lock();
  const {source,edit,sequenceName}=fixture(store,p);
  const {target,operationId}=p;
  file=store.journal(target,operationId);
  check(!read(file),'QE_FIXTURE_ALREADY_ATTEMPTED');
  const call=async(a,payload={})=>{
   const result=await host(a,{target,...payload});check(result?.ok,result?.code||'QE_HOST_UNAVAILABLE');return result;
  };
  const tree=await call('projectTree',{projectPath:target.projectPath,documentId:target.documentId});
  check(tree.project?.dirty!==true&&tree.project.documentId===target.documentId&&tree.project.projectCount===1&&tree.project.activeSequenceId===target.sequenceId,'QE_FIXTURE_PROJECT_CHANGED');
  const before=await call('advancedRead'),work=plan(before,edit);
  qePair(before,work);
  check(before.items.length===2&&work.nodeIds.length===2&&before.items.every(r=>r.speed===1&&!r.reversed&&r.track===0)&&!before.markers.length,'QE_FIXTURE_CLIPS_CHANGED');
  const request={expected:before,videoId:edit.nodeId,source,sequenceName,profile:p.fixtureTest.profile};
  const probe=await call('advancedFixtureSpeed',request);
  if(!probe.ready)return {status:'error',code:'QE_SIGNATURE_UNVERIFIED',probe};
  const cp=store.checkpoint(target.projectPath,operationId,tree);
  check(cp?.checkpointId&&cp.disk?.sha256===p.fixtureTest.savedHash&&snapshot(target.projectPath).sha256===p.fixtureTest.savedHash,'QE_CHECKPOINT_UNVERIFIED');
  record={kind:'qe-speed-fixture',operationId,target,status:'applying',request:p,work,probe,before,checkpointId:cp.checkpointId};
  atomic(file,record);
  const result=await host('advancedFixtureSpeed',{target,...request,write:true});
  record.response=result;record.after=await call('advancedRead');atomic(file,record);
  check(result?.ok===true&&result.accepted===true,result?.code||'QE_SET_SPEED_REJECTED');
  verifyQE(before,record.after,work);
  const saved=await call('save',{operationId});
  check(saved.saveEvidence?.after?.sha256&&saved.saveEvidence.documentId===target.documentId,'QE_SAVE_UNVERIFIED');
  record.saveEvidence=saved.saveEvidence;atomic(file,record);
  const afterSave=await call('advancedRead');
  verifyQE(before,afterSave,work);
  check(hash(afterSave)===hash(record.after),'QE_SAVE_READBACK_CHANGED');
  record.status='complete';atomic(file,record);
  return {status:'success',verified:true,saved:true,checkpointId:cp.checkpointId,probe,before:before.items,after:record.after.items,saveEvidence:saved.saveEvidence};
 }catch(e){
  if(record){
   record.status='uncertain';record.reconciliationRequired=true;record.code=e.code||e.message;
   try{atomic(file,record);}catch{ /* A dispatching journal also blocks a second write. */ }
  }
  return {status:record?'uncertain':'error',code:e.code||e.message,probe:record?.probe,returned:record?.response?.accepted,
   checkpointId:record?.checkpointId,reconciliationRequired:!!record,before:record?.before?.items,after:record?.after?.items};
 }finally{release?.();}
}
module.exports={fixture,execute};
