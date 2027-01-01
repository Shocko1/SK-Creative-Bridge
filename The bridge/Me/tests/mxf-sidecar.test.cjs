'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {bind}=require('../media.cjs'),delivery=require('../delivery.cjs');
const {Store}=require('../../Pr/src/store.cjs');
function setup(t,reverse=false){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'mxf-contract-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const stage=fs.mkdtempSync(path.join(dir,'.sk-ame-')),store=new Store(path.join(dir,'box'));
 const monitorId='ab'.repeat(20),sessionId='ame',guid='00000001-0000-0000-0000-000000000000';
 const primary=path.join(stage,'SK-DL-'+monitorId+'.mxf'),sidecar=primary+'.xmp';
 fs.writeFileSync(primary,'movie');fs.writeFileSync(sidecar,'metadata');
 const outputPath=path.join(dir,'delivery.mxf'),request={action:'composition',format:'MXF OP1a',
  operationId:'trial',outputPath,target:{projectPath:path.join(dir,'Qualification.aep'),sequenceId:'AE-COMP-1'},
  expect:{videoCodec:'dnxhd',width:1280,height:720,videoStreams:1,audioStreams:1,fps:25}};
 const j={mode:'exporter',monitorId,outputPath,request,renderPath:path.join(stage,'delivery.mxf'),
  source:{sessionId,composition:{guid,format:'MXF OP1a'}},rendered:{duration:2,fps:25,rangeRestored:true}};
 const outputPaths=reverse?[sidecar,primary]:[primary,sidecar];
 const r={ok:true,sessionId,monitorId,jobId:monitorId,direct:{guid},phase:'completed',outputCount:2,
  resultPath:outputPaths[0],outputPaths};
 return {j,r,dir,stage,primary,sidecar,store,file:path.join(dir,'journal.json')};
}
const probe=async()=>({format:{duration:'2',format_name:'mxf',tags:{operational_pattern_ul:'060e2b34.04010101.0d010201.01010900'}},
 streams:[{codec_type:'video',codec_name:'dnxhd',width:1280,height:720,avg_frame_rate:'25/1'},
  {codec_type:'audio',codec_name:'pcm_s16le',channels:2}]});
for(const reverse of [false,true])test('native MXF pair publishes only the verified media, XMP '+(reverse?'first':'last'),async t=>{
 const {j,r,stage,primary,sidecar,file,store}=setup(t,reverse);
 const receipt=bind(j,r);
 assert.equal(receipt.resultPath,primary);assert.equal(receipt.outputPath,primary);
 assert.equal(bind(j,r).resultPath,primary); // identical completion on poll
 await delivery.deliver(store,file,j,probe);
 assert.equal(j.status,'complete');assert.equal(j.sidecarFolder,stage);
 assert.equal(fs.readFileSync(j.outputPath,'utf8'),'movie');
 assert.equal(fs.existsSync(j.outputPath+'.xmp'),false);
 assert.equal(fs.readFileSync(sidecar,'utf8'),'metadata');
 assert.deepEqual(fs.readdirSync(stage),[path.basename(sidecar)]);
});
test('MXF pairs require both exact receipt paths, a private stage and the direct profile',t=>{
 const {j,r,stage,primary,sidecar,dir}=setup(t);
 const reject=(patch,job={})=>assert.throws(()=>bind({...j,...job},{...r,...patch}),/AME_OUTPUT_LIST_UNVERIFIED/);
 for(const files of [null,[],[primary],[primary,primary],[sidecar,sidecar],[primary,sidecar,sidecar],
  [primary,'other.xmp'],[primary,primary+'.bak'],[primary,path.join(dir,path.basename(sidecar))],
  [primary,stage+path.sep+'..'+path.sep+path.basename(stage)+path.sep+path.basename(sidecar)],
  [primary,sidecar+':alternate'],[primary,sidecar+'.xmp'],[primary,null]])
  reject({outputPaths:files});
 reject({resultPath:sidecar});reject({outputCount:3});
 reject({},{request:{...j.request,format:'QuickTime'}});
 reject({},{request:{...j.request,action:'transcode'}});
 reject({},{renderPath:path.join(dir,'delivery.mxf')});
 const alien='cd'.repeat(20);
 reject({monitorId:alien,jobId:alien},{monitorId:alien});
 fs.unlinkSync(sidecar);reject({});
 fs.mkdirSync(sidecar);reject({});
});
test('MXF rejects additional staged files, zero-length metadata and links',t=>{
 const {j,r,stage,dir,sidecar}=setup(t);
 const check=()=>assert.throws(()=>bind(j,r),/AME_OUTPUT_LIST_UNVERIFIED/);
 fs.writeFileSync(path.join(stage,'extra'),'unrelated');check();
 fs.unlinkSync(path.join(stage,'extra'));
 fs.truncateSync(sidecar,0);check();
 fs.writeFileSync(sidecar,'metadata');
 fs.linkSync(sidecar,path.join(dir,'outside.xmp'));check();
});
test('the XMP identity and stage inventory must still match immediately before publication',async t=>{
 for(const replace of [true,false]){
  const {j,r,store,file,sidecar,stage}=setup(t);
  bind(j,r);
  await assert.rejects(delivery.deliver(store,file,j,async()=>{
   if(replace)fs.appendFileSync(sidecar,'changed');else fs.writeFileSync(path.join(stage,'extra'),'extra');
   return probe();
  }),/AME_OUTPUT_LIST_UNVERIFIED/);
  assert.equal(fs.existsSync(j.outputPath),false);
 }
});
test('a single native output still uses the original one-file path',t=>{
 const {j,r,sidecar,primary}=setup(t);
 fs.unlinkSync(sidecar);delete r.outputPaths;r.outputCount=1;
 assert.equal(bind(j,r).resultPath,primary);assert.equal(j.mxfSidecar,undefined);
});
