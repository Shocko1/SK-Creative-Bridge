'use strict';
// The editor owns admission and capture only. The Job Object supervisor owns native
// workers. The detached verifier can finish or be restarted without submitting again.
const fs=require('fs'),path=require('path'),{spawn}=require('child_process');
const storeApi=require('../../Pr/src/store.cjs'),{hash,atomic,read}=storeApi;
const receipts=require('./receipts.cjs'),delivery=require('../../Me/delivery.cjs');
const plan=require('./render-plan.cjs'),seq=require('./render-sequence.cjs');
const supervisor=require('../../Me/aerender-supervisor.cjs');
const jobs=require('../../shared/workspace.cjs');
const delay=ms=>new Promise(r=>setTimeout(r,ms));
function context(server,record){
 const request={root:server.root,projectPath:record.target.projectPath,operationId:record.operationId};
 const file=server.store.journal(record.target,record.operationId,false);
 const directory=jobs.runtime(server.store.workspace(record.target,false),'me','renders',hash(record.operationId));
 return {request,file,deliveryFile:path.join(directory,'delivery.json'),directory};
}
function verifier(root,file,record){
 const config=JSON.parse(fs.readFileSync(path.join(root,'Tools','tools.json'),'utf8').replace(/^\uFEFF/,''));
 const node=path.resolve(root,config.node);
 if(!jobs.within(root,node)||path.basename(node).toLowerCase()!=='node.exe'||!fs.statSync(node).isFile())
  throw Error('REGISTERED_NODE_MISSING');
 const child=spawn(node,[__filename,'--observe',file,hash(record)],{detached:true,windowsHide:true,shell:false,stdio:'ignore'});
 child.on('error',()=>{});child.unref();
}
function update(file,overrides){
 const current=read(file);Object.assign(current,overrides,{updatedAt:new Date().toISOString()});atomic(file,current);return current;
}
function terminal(record){return ['complete','failed','canceled'].includes(record.stage);}
function summary(rec,job){
 return {status:'success',operation:receipts.summary(rec),job:job&&{status:job.status,phase:job.phase,
  cancellable:job.cancellable,operationId:job.operationId,activeProcesses:job.activeProcesses,code:job.code,
  isolated:job.isolated,outputCount:job.outputs?.length,blocked:job.outputs?.some(o=>!['free','missing'].includes(o.sharing))},
  operationId:rec.operationId,verified:rec.status==='complete',code:rec.code,...(rec.result||{})};
}
function resultData(d){
 return {outputPath:d.outputPath,sha256:d.sha256,bytes:d.bytes,media:d.media,composition:d.source.composition,
  projectSha256:d.source.projectSha256,frames:d.rendered.frames,persistence:'artifactVerified',verified:true,
  ...(d.cancelRaced?{cancellation:'outputAlreadyComplete'}:{}),...(d.warning?{warning:d.warning}:{})};
}
async function finish(server,rec,job){
 const {file,deliveryFile}=context(server,rec);
 if(terminal(rec)||job.status==='pending')return rec;
 // The renderer may have completed at the same instant as the cancel signal.
 const canceled=job.code==='RENDER_CANCELLED'||job.terminated===true;
 const certain=job.activeProcesses===0&&job.isolated&&Array.isArray(job.outputs)&&job.outputs.length>0&&
    job.outputs.every(o=>['free','missing'].includes(o.sharing));
 if(!certain){
  if(['RENDER_SUPERVISOR_BUILD_FAILED','RENDER_SUPERVISOR_LAUNCH_FAILED','RENDER_OUTPUT_OCCUPIED'].includes(job.code)){
   delivery.release(server.store,read(deliveryFile));
   return update(file,{status:'failed',stage:'failed',code:job.code});
  }
  return update(file,{status:'uncertain',stage:'writerUnverified',code:job.code||'RENDER_WRITER_UNVERIFIED'});
 }
 const d=read(deliveryFile);
 if(!d||d.fingerprint!==rec.fingerprint||d.request.operationId!==rec.operationId||
    !jobs.equal(d.outputPath,rec.outputPath)||!jobs.equal(d.renderPath,rec.snapshot.renderPath))
  throw Error('RENDER_RECEIPT_MISMATCH');
 if(!rec.imageSequence&&(job.outputs.length!==1||!jobs.equal(job.outputs[0].path,d.renderPath)))
  throw Error('RENDER_OUTPUT_UNVERIFIED');
 if(job.exitCode!==0&&!canceled){
  delivery.release(server.store,d);return update(file,{status:'failed',stage:'failed',code:job.code||'RENDER_FAILED'});
 }
 update(file,{stage:'verifying'});
 try{
  if(await delivery.sha(rec.snapshot.copy)!==rec.snapshot.sourceHash)throw Error('RENDER_SNAPSHOT_CHANGED');
  await plan.unchanged(rec.snapshot.files);
  if(canceled)d.cancelRaced=true;
  if(d.status!=='complete'){
   if(rec.imageSequence)await seq.publishSequence(server.store,deliveryFile,d);
   else await delivery.deliver(server.store,deliveryFile,d);
  }
  const artifacts=rec.imageSequence?d.frames.map(x=>({file:path.join(d.outputPath,x.file),sha256:x.sha256,size:x.bytes})):
      [{file:d.outputPath,sha256:d.sha256,size:d.bytes}];
  if(!artifacts.length)throw Error('RENDER_OUTPUT_UNVERIFIED');
  for(const expected of artifacts)if((await receipts.signature(expected.file))?.sha256!==expected.sha256)throw Error('RENDER_OUTPUT_UNVERIFIED');
  return update(file,{artifacts,result:resultData(d),status:'complete',stage:'complete',persistence:'artifactVerified',changeVerified:true,code:undefined});
 }catch(error){
  if(error.recoverable||d.status==='ready'||fs.existsSync(d.outputPath))
   return update(file,{status:'uncertain',stage:'publicationUnverified',code:error.message});
  delivery.release(server.store,d);
  const code=canceled?'RENDER_CANCELLED':error.message;
  if(!canceled)try{server.store.error(code,code,{target:rec.target});}catch{}
  return update(file,{status:canceled?'canceled':'failed',stage:canceled?'canceled':'failed',code,isolatedDraft:d.renderPath});
 }
}
async function inspect(server,rec,action){
 const {file,request,directory}=context(server,rec);
 if(terminal(rec)){
  let verifiedWorker;
  try{verifiedWorker=supervisor.status(request);}catch{}
  return summary(rec,verifiedWorker);
 }
 const job=supervisor[action==='cancel'?'cancel':'status'](request);
 const lock=path.join(directory,'verify.lock');
 if(job.status!=='pending'&&rec.stage!=='writerUnverified'){
  let fd;
  try{fd=fs.openSync(lock,'wx');}
  catch(e){if(e.code!=='EEXIST')throw e}
  if(fd!==undefined){
   try{
    fs.writeFileSync(fd,String(process.pid));fs.closeSync(fd);
    rec=await finish(server,read(file),job);
   }finally{if(fs.existsSync(lock)&&fs.readFileSync(lock,'utf8')===String(process.pid))fs.unlinkSync(lock)}
  }else rec=read(file);
 }
 return summary(rec,job);
}
async function observe(file,expected){
 const rec=read(file),root=path.resolve(__dirname,'../../..');
 if(!rec||rec.kind!=='render'||!rec.snapshot||hash(rec)!==expected||terminal(rec))return;
 const store=new storeApi.Store(root,{component:'aftereffects-bridge',useJobPaths:true});
 store.runtime=path.join(root,'The bridge','Ae','runtime');
 const server={root,store};
 const ctx=context(server,rec);
 if(!jobs.equal(ctx.file,file)||!jobs.equal(fs.realpathSync(file),file))throw Error('RENDER_TARGET_MISMATCH');
 let ms=350;
 for(;;){
  const current=read(file);
  if(current.fingerprint!==rec.fingerprint||terminal(current))return;
  const job=supervisor.status(ctx.request);
  if(job.status!=='pending'){await inspect(server,current,'status');return;}
  await delay(ms);ms=Math.min(ms*1.25,5000);
 }
}
async function submit(server,input,target,wait){
 if(server.active)throw Error('AE_HOST_BUSY');
 const release=server.store.lock();
 const id=input.operationId,fp=hash(input);
 let file,started=false,rec;
 try{
  file=server.store.journal(target,id);
  const existing=receipts.readById(server,id)||read(file);
  if(existing){
   if(existing.kind!=='render'||existing.fingerprint!==fp)throw Error('OPERATION_CONFLICT');
   if(existing.status==='complete')await receipts.verify(server,existing);
   return {...await inspect(server,existing,'status'),status:existing.status==='complete'?'success':terminal(existing)?existing.status:'pending',replayed:true};
  }
  const discovery=require('../../shared/adobe-discovery.cjs');
  const s=await server.state();server.verifyProject(s,input.projectPath);
  const major=parseInt(s.appVersion,10);
  const installed=discovery.select(discovery.discover(),'ae',major+2000);
  if(!installed.pid||!installed.aerender)throw Error('AERENDER_NOT_FOUND');
  const shot=await plan.snapshot(server,input,target);
  const format=shot.format;
  const args=['-project',shot.copy,...format.args,'-output',shot.renderPath,'-v','ERRORS_AND_PROGRESS'];
  rec={schemaVersion:2,kind:'render',target,operationId:id,fingerprint:fp,generation:server.generation,
   before:receipts.facts(s),after:receipts.facts(shot.after),startedAt:new Date().toISOString(),stage:'prepared',status:'applying',
   outputPath:input.outputPath,snapshot:shot,imageSequence:!!input.imageSequence,writeAttempted:true,changeVerified:false};
  const ctx=context(server,rec);
  const d={kind:'aerender',status:'rendering',outputPath:input.outputPath,renderPath:shot.renderPath,fingerprint:fp,
   rendered:format,request:{target,operationId:id,expect:input.expect||{}},
   source:{projectSha256:shot.sourceHash,composition:shot.source.composition},presetSha256:format.templateHash};
  delivery.reserve(server.store,d);
  try{
   atomic(file,rec);
   atomic(receipts.indexFile(server,id,target),{target,fingerprint:fp,operationId:id});
   supervisor.start({...ctx.request,installation:installed,exe:installed.aerender,args,outputs:[shot.renderPath]});
   started=true;
   atomic(ctx.deliveryFile,d);
   rec=update(file,{stage:'rendering',status:'pending'});
   try{verifier(server.root,file,rec);}catch{}
  }catch(e){
   if(!started)delivery.release(server.store,d);
   if(read(file)?.fingerprint===fp)update(file,{stage:started?'submissionUnverified':'failed',status:started?'uncertain':'failed',code:e.message});
   throw e;
  }
 }finally{release();}
 if(!wait)return {status:'accepted',operationId:id,stage:'rendering',snapshotVerified:true};
 for(;;){
  const current=read(file),v=await inspect(server,current,'status');
  if(v.operation.stage==='complete')return v;
  if(['failed','canceled','writerUnverified','publicationUnverified'].includes(v.operation.stage))throw Error(v.operation.code||'RENDER_FAILED');
  await delay(800);
 }
}
if(require.main===module&&process.argv[2]==='--observe')observe(process.argv[3],process.argv[4]).catch(()=>{process.exitCode=1});
module.exports={submit,inspect,finish,observe,context,summary};
