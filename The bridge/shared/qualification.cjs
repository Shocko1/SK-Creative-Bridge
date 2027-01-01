'use strict';
// Workstation evidence only. Neither MCP nor CLI accepts client-supplied qualification flags.
// A live trial authorizes exactly its disposable project, mode and host session for 15 minutes.
// Reuse requires the same builds, worker (where applicable), adapter and test sources.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {atomic,hash,Store}=require('../Pr/src/store.cjs');
const bm=require('./build-matrix.cjs'),transport=require('./transport.cjs');
const root=path.resolve(__dirname,'../..'),generation='SK-qualification-v1';
const sources={
 qeLinkedRazor:['Pr/panel.js','Pr/src/timeline-razor.cjs','Pr/host/timeline-razor.jsx','../Development/tests/live-build.cjs'],
 qeLinkedSpeed:['Pr/panel.js','Pr/src/clip-speed.cjs','Pr/src/advanced.cjs','Pr/host/advanced.jsx','Pr/tests/live-profiles.cjs','Pr/tests/qe-clock.cjs'],
 'me.export.composition':['Me/direct.cjs','Me/direct-format.cjs','Me/media.cjs','Me/delivery.cjs','Me/premiere.jsx','Me/bridge.cjs','Me/dedicated.cjs','../Development/tests/live-direct-formats.cjs']
};
const required=(ok,reason)=>{if(!ok)throw Error(reason)};
const digest=f=>crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const hex=s=>typeof s==='string'&&/^[0-9a-f]{64}$/.test(s);
const directory=()=>path.join(process.env.LOCALAPPDATA||require('node:os').homedir(),'EditWithAI');
const filename=()=>path.join(directory(),'qualified-builds.json');
const issuedAtValid=(n,max)=>Number.isSafeInteger(n)&&n<=Date.now()+1500&&Date.now()-n<max;
function realFile(file,limit=Infinity){
 const st=fs.lstatSync(file);
 return st.isFile()&&st.size>0&&st.size<=limit&&st.nlink===1&&fs.realpathSync(file)===file;
}
function identity(operation,hostBuilds,worker,scope){
 const names=['shared/build-matrix.cjs','shared/qualification.cjs',...sources[operation]];
 const adapterTestVersion=hash([generation,...names.map(n=>digest(path.resolve(__dirname,'..',n)))]);
 return {operation,hostBuilds,worker,adapterTestVersion,scope};
}
function readJson(file,limit=1024*1024){
 required(realFile(file,limit),'QUALIFICATION_FILE_INVALID');
 return JSON.parse(fs.readFileSync(file,'utf8'));
}
function ledger(){
 if(!fs.existsSync(filename()))return {format:generation,entries:[]};
 const d=readJson(filename());
 required(d?.format===generation&&Array.isArray(d.entries)&&d.entries.length<=512,'QUALIFICATION_LEDGER_INVALID');
 return d;
}
function matches(entry,key){
 return entry?.passed===true&&issuedAtValid(entry.testedAt,Infinity)&&hex(entry.outputSha256)&&
  hash(entry.identity)===hash(key)&&hash([key,entry.testedAt,entry.outputSha256])===entry.checksum;
}
function remember(key,outputSha256){
 required(hex(outputSha256)&&hash(key)===hash(identity(key.operation,key.hostBuilds,key.worker,key.scope)),'QUALIFICATION_EVIDENCE_CHANGED');
 required(fs.realpathSync(directory())===directory(),'QUALIFICATION_DIRECTORY_REDIRECTED');
 const lock=filename()+'.lock',fd=fs.openSync(lock,'wx',0o600);
 try{
  const d=ledger(),testedAt=Date.now();
  const entry={identity:key,passed:true,testedAt,outputSha256,checksum:hash([key,testedAt,outputSha256])};
  d.entries=d.entries.filter(row=>row?.identity&&hash(row.identity)!==hash(key)).slice(-511);
  d.entries.push(entry);
  atomic(filename(),d);
  required(ledger().entries.some(e=>matches(e,key)),'QUALIFICATION_WRITE_UNVERIFIED');
 }finally{fs.closeSync(fd);fs.unlinkSync(lock)}
}
function qualifiedScopes(operation,builds,worker){
 try{
  if(!fs.existsSync(filename()))return [];
  const base=identity(operation,builds,worker,null);
  return ledger().entries.filter(e=>e?.identity?.operation===operation&&matches(e,{...base,scope:e.identity.scope})).map(e=>e.identity.scope);
 }catch{return []}
}
function trialFile(project){
 return path.join(directory(),'trial-'+hash(project)+'.json');
}
function directId(request){
 return hash([request.target.projectPath,request.target.sequenceId,request.aeSessionId,request.aeRevision,request.operationId,request.outputPath]);
}
function binding(key,project,request){
 const pr=transport.session('pr');
 required(key.hostBuilds.pr===pr.owner?.build&&pr.id,'QUALIFICATION_PREMIERE_CHANGED');
 required(realFile(project),'DISPOSABLE_PROJECT_REQUIRED');
 const dir=path.dirname(project);
 if(key.operation==='qeLinkedSpeed'){
  required(path.dirname(dir)===path.join(root,'One time use things')&&/^pr-advanced-profiles-[A-Za-z0-9]{6}$/.test(path.basename(dir))&&
   project===path.join(dir,'Fixture.prproj'),'DISPOSABLE_PREMIERE_PROJECT_REQUIRED');
  const meta=readJson(path.join(dir,'fixture.json'),32768);
  required(meta.projectPath===project&&meta.operationPrefix===path.basename(dir)&&
   meta.source===path.join(dir,'fixture.mp4')&&realFile(meta.source),'GENERATED_CLOCK_REQUIRED');
  return {project,pr:pr.id,fixture:digest(path.join(dir,'fixture.json'))};
 }
 const ae=transport.session('ae');
 required(ae.id&&ae.id===request.aeSessionId&&ae.owner?.build===key.hostBuilds.ae,'QUALIFICATION_AE_CHANGED');
 required(request.target?.projectPath===project&&project===path.join(dir,'Qualification.aep')&&
  /^sk-direct-[a-f0-9]{12}$/.test(path.basename(dir))&&path.dirname(request.outputPath)===dir&&
  !dir.toLowerCase().startsWith(root.toLowerCase()+path.sep),'DISPOSABLE_AFTER_EFFECTS_PROJECT_REQUIRED');
 return {project,pr:pr.id,ae:ae.id,request:directId(request),source:digest(project)};
}
function recorded(operation,hostBuilds,worker,scope,project,request){
 if(qualifiedScopes(operation,hostBuilds,worker).some(s=>hash(s)===hash(scope)))return true;
 if(!project||operation==='qeLinkedRazor')return false;
 try{
  const token=readJson(trialFile(project),8192),key=identity(operation,hostBuilds,worker,scope);
  return issuedAtValid(token.issued,900000)&&hash(token.identity)===hash(key)&&
    hash(token.binding)===hash(binding(key,project,request));
 }catch{return false}
}
function trial(key,project,request,resume=false){
 const pending=trialFile(project)+'.'+hash(request?.operationId||'speed').slice(0,24)+'.pending';
 const file=resume?pending:trialFile(project);
 required(fs.realpathSync(directory())===directory(),'QUALIFICATION_DIRECTORY_REDIRECTED');
 const current=binding(key,project,request);
 const token=resume?readJson(file,8192):{identity:key,binding:current,issued:Date.now(),nonce:crypto.randomBytes(16).toString('hex')};
 required(hash(token.identity)===hash(key)&&hash(token.binding)===hash(current),'QUALIFICATION_CONTEXT_CHANGED');
 if(!resume){
  required(!fs.existsSync(pending),'QUALIFICATION_RECONCILE_FIRST');
  fs.writeFileSync(file,JSON.stringify(token),{flag:'wx',mode:0o600});
 }
 let closed=false;
 function close(){
  if(!closed&&fs.existsSync(file)&&hash(readJson(file,8192))===hash(token))fs.unlinkSync(file);
  closed=true;
 }
 function complete(sha){
  required(!closed&&issuedAtValid(token.issued,resume?86400000:900000)&&hash(readJson(file,8192))===hash(token)&&
   hash(binding(key,project,request))===hash(token.binding),'QUALIFICATION_TRIAL_EXPIRED_OR_CHANGED');
  close();remember(key,sha);
 }
 function pause(){
  required(!closed&&!resume&&hash(readJson(file,8192))===hash(token),'QUALIFICATION_NO_ACTIVE_TRIAL');
  fs.renameSync(file,pending);closed=true; // pending records can never authorize a new submission
 }
 return {close,complete,pause};
}
function speedTrial({projectPath,rate,reversed,worker,sourceFrames=180}){
 const pr=transport.session('pr').owner?.build,mode=bm.speedMode({rate,reversed});
 const frames=Math.round(sourceFrames/rate);
 required(bm.matchesAny(bm.fullBuild(pr),bm.loadMatrix().premiere.linkedSpeed.eligibleFamilies)&&
   bm.workerAtLeast(worker,'0.5.10')&&mode&&Number.isSafeInteger(sourceFrames)&&
   sourceFrames>=180&&sourceFrames<=900&&sourceFrames%6===0&&frames<=2700&&
   frames*Math.round(rate*1000000)===sourceFrames*1000000,'INVALID_SPEED_QUALIFICATION');
 const meta=readJson(path.join(path.dirname(projectPath),'fixture.json'),32768);
 required((meta.sourceFrames??180)===sourceFrames,'CLOCK_SOURCE_FRAME_COUNT_CHANGED');
 const scope=trial(identity('qeLinkedSpeed',{pr},worker,{mode}),projectPath);
 return {close:scope.close,pass(proof){
  required(proof?.videoVerified===true&&proof.audioVerified===true&&Number.isSafeInteger(proof.frames)&&
    proof.frames===frames&&(proof.sourceFrames??180)===sourceFrames&&Number.isFinite(proof.seconds)&&Math.abs(proof.seconds-frames/30)<1/30&&
    realFile(proof.outputPath)&&/\.mp4$/i.test(proof.outputPath),'DECODED_CLOCK_REQUIRED');
  required(proof.target?.projectPath===projectPath&&proof.target.sequenceId&&proof.operationId,'CLOCK_TARGET_REQUIRED');
  const j=readJson(new Store(root,{useJobPaths:true}).journal(proof.target,proof.operationId,false));
  required(j.kind==='production-export'&&j.status==='complete'&&j.request.operationId===proof.operationId&&
    j.outputPath===proof.outputPath&&j.contentCheck?.framesScanned===proof.frames&&j.sha256===proof.sha256&&
    digest(proof.outputPath)===proof.sha256,'VERIFIED_CLOCK_JOURNAL_REQUIRED');
  scope.complete(j.sha256);
 }};
}
function directTrial(p,meBuild,resume=false){
 require('../Me/media.cjs').validate(p);
 const tuple=bm.directTuple({aeBuild:transport.session('ae').owner?.build,meBuild,prBuild:transport.session('pr').owner?.build});
 const spec=bm.directScope({format:p.format,codec:p.expect.videoCodec||p.expect.audioCodec,presetSha256:p.presetSha256,
  mode:p.dedicated?'dedicated':'enqueue-only'});
 required(tuple&&spec&&(resume||!fs.existsSync(p.outputPath))&&p.action==='composition'&&p.operationId&&
   require('../Me/presets.cjs').fingerprint(p)===p.presetSha256,'INVALID_DIRECT_QUALIFICATION');
 const key=identity('me.export.composition',tuple,null,spec);
 const scope=trial(key,p.target.projectPath,p,resume);
 return {close:scope.close,pause:scope.pause,pass(proof){
  const store=new Store(root,{useJobPaths:true}).recorder('me');
  const j=readJson(store.journal(p.target,p.operationId,false));
  const link=j.source?.composition;
  required(proof?.decoded===true&&proof.formatVerified===true&&proof.outputPath===p.outputPath&&
    proof.sha256===j.sha256&&proof.operationId===p.operationId&&j.media?.directContract===require('../Me/direct-format.cjs').revision&&
    j.status==='complete'&&j.outputPath===p.outputPath&&j.presetSha256===p.presetSha256&&
    link?.guid&&link.prBuild===tuple.pr&&link.aeBuild===tuple.ae&&j.source.version===tuple.me&&
    j.source.sha256===digest(p.target.projectPath)&&
    j.request.format===p.format&&j.request.enqueueOnly===p.enqueueOnly&&directId(j.request)===directId(p)&&
    (j.media.videoCodec||j.media.audioCodec)===spec.codec&&Number.isSafeInteger(j.contentCheck?.framesScanned)&&
    realFile(p.outputPath)&&digest(p.outputPath)===j.sha256,'VERIFIED_DIRECT_JOURNAL_REQUIRED');
  scope.complete(j.sha256);
 }};
}
async function qualifyDirect(request,meBuild,submitAndVerify){
 const t=directTrial(request,meBuild);
 try{
  const result=await submitAndVerify(request);
  if(result?.pending===true&&result.operationId===request.operationId)t.pause();
  else t.pass(result);
  return result;
 }
 finally{t.close();}
}
function confirmDirect(request,meBuild,proof){
 // A read-only resume. Complete consumes the pending marker only on proven success.
 directTrial(request,meBuild,true).pass(proof);
}
// This entry point is used only after the opt-in live-build harness has reopened,
// replayed the linked cut, decoded the result and confirmed a return to Home.
function recordRazor({projectPath,sessionId,build,proof,outputPath}){
 const session=transport.session('pr'),dir=path.dirname(projectPath);
 required(session.id===sessionId&&session.owner?.build===build&&bm.eligible(build)&&
  path.dirname(dir)===path.join(root,'One time use things')&&/^build-check-[a-f0-9]{24}$/.test(path.basename(dir))&&
  projectPath===path.join(dir,'Qualification.prproj')&&realFile(projectPath)&&
  proof.build===build&&proof.razor==='qe-relink'&&proof.output?.decoded===true&&Number(proof.output.frames)===240&&
  proof.deliveryHash===digest(outputPath)&&proof.last===digest(projectPath),'RAZOR_DELIVERY_EVIDENCE_REQUIRED');
 const key=identity('qeLinkedRazor',{pr:build},null,{adapter:'qe-relink'});
 remember(key,proof.deliveryHash);
}
module.exports={qualifiedScopes,recorded,speedTrial,directTrial,qualifyDirect,confirmDirect,recordRazor};
