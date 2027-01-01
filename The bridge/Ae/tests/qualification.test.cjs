'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {createHash}=require('node:crypto');
const {getAction}=require('../src/commands.cjs');
const {cue,snapshot,fingerprint,certify}=require('../src/stabilization.cjs');
const projectPath=path.resolve(__dirname,'case.aep');
const request={projectPath,compId:4,layerId:5,expectedRevision:8,operationId:'qualify-ae'};
test('color gradients reject missing endpoints, duplicate stops, bad colors and subpixel vectors',()=>{
 const settings={type:'linear',start:[-100,0],end:[100,0],stops:[{at:0,color:[1,0,0]},{at:.4,color:[0,1,0]},{at:1,color:[0,0,1]}]};
 const attempt=p=>getAction('/composition',{...request,action:'addGradient',settings:{...settings,...p}});
 assert.equal(attempt({}),'addGradient');assert.equal(attempt({type:'radial'}),'addGradient');
 const [r,g,b]=settings.stops;
 for(const patch of [{stops:[g,b]},{stops:[r,g]},{stops:[r,g,g,b]},{stops:[r,{...g,at:.0001},b]},
     {stops:[r,{...g,color:[0,1,1.1]},b]},{end:[-99.5,0]},{type:'cone'},{stops:Array(17).fill(g)}])
  assert.throws(()=>attempt(patch));
});
test('overlay is an explicit, reversible, pinned write',()=>{
 const run=(settings,change={})=>getAction('/layer',{...request,action:'trackerOverlay',settings,...change});
 assert.equal(run({enabled:false}),'trackerOverlay');
 assert.equal(run({enabled:true,probeSaved:true}),'trackerOverlay');
 assert.throws(()=>run({enabled:1}));assert.throws(()=>run({probeSaved:true}));
 for(const patch of [{layerId:0},{expectedRevision:undefined},{operationId:''}])assert.throws(()=>run({enabled:true},patch));
});
const file={sha256:'f'.repeat(64)};
function makeWarp(){return {layerCount:1,effectIndex:1,controls:[{id:'ADBE SubspaceStabilizer-0026',value:0},{id:'ADBE SubspaceStabilizer-0280',value:0}],
 target:{compId:4,layerId:5,enabled:true,warpEnabled:true,effectsActive:true,otherEffects:[],maskCount:0,
  remapped:false,proxy:false,parentId:null,threeD:false,transform:[],inPoint:0,outPoint:2,width:640,height:360}};}
test('unverifiable hidden warnings, aids and mixed compositions never certify',()=>{
 const s=makeWarp();
 assert.equal(cue(s),'no-terminal-signal');
 for(const [label,expected] of [['Analyzing in background','reported-busy'],['12 of 28 frames','reported-busy'],['Stabilization failed','reported-failure']]){
  s.controls[0].label=label;assert.equal(cue(s),expected);
 }
 assert.equal(cue({effectIndex:null}),'missing');
 assert.equal(typeof fingerprint(s,file),'string');
 for(const index of [0,1]){
  for(const value of [true,1,undefined]){
   const state=makeWarp();state.controls[index].value=value;
   assert.equal(fingerprint(state,file),null);assert.throws(()=>snapshot(state,file),/UNSUPPORTED/);
  }
 }
 assert.throws(()=>snapshot({...s,layerCount:2},file),/ISOLATED/);
});
function fixture(t,same=false){
 const temp=fs.mkdtempSync(path.join(__dirname,'qualify-')),created=[];
 t.after(()=>{for(const f of created)fs.unlinkSync(f);fs.rmdirSync(temp);});
 const target={projectPath,sequenceId:'AE-COMP-4'},times=[0,.3,.7,1,1.3,1.9];
 const s=makeWarp(),stamp=snapshot(s,file),rows={},manifest=createHash('sha256');
 const p={...request,settings:{times,receipts:{}},sources:[]};
 const current={projectPath,documentInstance:'restored-doc',revision:19};
 const server={state:async()=>current,storage:{read:id=>rows[id]},store:{journal:(_,id)=>id}};
 for(const [i,id] of ['before','started','after','restored'].entries()){
  const instant=new Date(1000*i).toISOString(),doc=id==='restored'?current:{documentInstance:'original-doc',revision:7};
  const row=rows[id]={schemaVersion:2,target,kind:id==='started'?'stabilizeLayer':'preview',operationId:id,
   status:'complete',stage:'complete',before:{...doc},after:{...doc},updatedAt:instant,startedAt:instant};
  p.settings.receipts[id]=id;
  if(id==='started'){
   row.result={effectAdded:true,stabilization:{target:{compId:4,layerId:5}}};continue;
  }
  const warp={...stamp,effect:id==='before'?'missing':stamp.effect,frameSignal:'clear',banners:[]};
  row.artifacts=[];row.result={warp,frames:[]};row.changeVerified=true;row.persistence='artifactVerified';
  for(const [n,at] of times.entries()){
   const f=path.join(temp,id+n+'.png'),payload=String(n)+(id==='before'&&!same?'original':'result');
   fs.writeFileSync(f,payload,{flag:'wx'});created.push(f);
   const hash=createHash('sha256').update(payload).digest();
   row.artifacts.push({file:f,sha256:hash.toString('hex')});row.result.frames.push({at,outputPath:f});
   if(id!=='restored'){p.sources.push(f);manifest.update(hash);}
  }
 }
 s.outputEvidence={usable:true,improved:true,baselineMeasurable:true,inputSha256:manifest.digest('hex')};
 return {s,p,rows,current,check:()=>certify(server,s,p,file)};
}
test('rendered improvement never certifies hidden native completion',async t=>{
 const {s,rows,check}=fixture(t);
 const proof=await check();
 assert.equal(proof.verdict,'stabilized');assert.equal(proof.renderedResultVerified,true);
 assert.equal(proof.nativeCompletionVerified,false);assert.equal(proof.changedFrames,6);
 for(const cue of ['reported-busy','reported-failure']){
  rows.after.result.warp.cue=cue;assert.equal((await check()).renderedResultVerified,false);
 }
 rows.after.result.warp.cue='no-terminal-signal';
 for(const [reason,verdict] of [['WARP_PROGRESS_BANNER','analyzing'],['WARP_WARNING_BANNER','warning'],['NO_MATCH','insufficient-evidence']]){
  s.outputEvidence={usable:false,reason};const r=await check();assert.equal(r.verdict,verdict);assert.equal(r.renderedResultVerified,false);
 }
});
test('unchanged steady output stays distinct from stabilization',async t=>{
 const {s,check}=fixture(t,true);
 assert.equal((await check()).renderedResultVerified,false);
 Object.assign(s.outputEvidence,{improved:false,baselineMeasurable:false,after:{jitterRmsPx:.15,localError95Px:.5,maxZoom:1},panErrorPx:0});
 const r=await check();assert.equal(r.verdict,'steady');assert.equal(r.changedFrames,0);assert.equal(r.nativeCompletionVerified,false);
 s.outputEvidence.after.maxZoom=2;assert.equal((await check()).verdict,'quality-rejected');
});
test('fresh receipts, same source, restored project, times and physical bytes are mandatory',async t=>{
 const {rows,current,s,check}=fixture(t);
 for(const [o,k,v,err] of [[current,'revision',55,/INSTANCE_CHANGED/],[rows.restored.after,'documentInstance','original-doc',/RECEIPT_REQUIRED/],
   [rows.started.result,'effectAdded',false,/INSTANCE_CHANGED/],[rows.before,'updatedAt',new Date(9000).toISOString(),/RECEIPT_ORDER/],
   [rows.after.result.warp,'media','different',/BATCH_NOT_VERIFIED/],[rows.after.result.frames[0],'at',.1,/SAMPLE_MISMATCH/],
   [rows.restored.artifacts[2],'sha256','wrong',/REOPEN_MISMATCH/],[s.outputEvidence,'inputSha256','different',/EVIDENCE_CHANGED/]]){
  const prev=o[k];o[k]=v;await assert.rejects(check(),err);o[k]=prev;
 }
 fs.appendFileSync(rows.after.artifacts[1].file,'changed');
 await assert.rejects(check(),/ARTIFACT_CHANGED/);
});
