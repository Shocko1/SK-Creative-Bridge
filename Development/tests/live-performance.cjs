'use strict';
// Never opens/closes a document. Exercise only an already active synthetic vertical fixture.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),cp=require('node:child_process'),os=require('node:os'),{performance}=require('node:perf_hooks');
const [run,boxArg,fixtureArg,mode,...args]=process.argv.slice(2);
if(run!=='--run'||!['frames','scale','refresh','verify'].includes(mode))throw Error('EXPLICIT_RUN_REQUIRED');
const box=fs.realpathSync(boxArg),folder=fs.realpathSync(fixtureArg);
const use=require('node:module').createRequire(path.join(box,'The bridge/shared/cli.cjs'));
const tr=use('./transport.cjs'),pol=use('./policy.cjs'),{invoke}=use('./bridge-client.cjs'),{snapshot}=use('../Pr/src/persistence.cjs');
assert.equal(path.dirname(folder),pol.scratch);assert.match(path.basename(folder),/^vertical-[a-zA-Z0-9]+$/);
const {projectPath,sequenceId}=JSON.parse(fs.readFileSync(path.join(folder,'fixture.json'),'utf8'));
assert.equal(projectPath,path.join(folder,'Vertical.prproj'));
const source=path.join(folder,'SK-60.mp4'),target={projectPath,sequenceId};
const home=fs.mkdtempSync(path.join(folder,'benchmark-')),op=path.basename(home);
const timeout=ms=>new Promise(r=>setTimeout(r,ms));
const python=path.join(box,'Tools/In use/Python/python.exe'),guard=path.join(box,'The bridge/shared/quiet_launch.py');
const fmt=x=>Math.round(x*100)/100;
let pid,sampler,statistics; // aggregate process memory and device totals only
function startMetrics(){
 const script=path.join(__dirname,'sample-metrics.ps1');
 const program=path.join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe');
 let bytes='';
 sampler=cp.spawn(program,['-NoProfile','-NonInteractive','-ExecutionPolicy','RemoteSigned','-File',script,String(pid),String(process.pid),home],{windowsHide:true,stdio:['ignore','pipe','pipe']});
 sampler.stdout.on('data',b=>{bytes+=b.toString()});sampler.stderr.resume();
 statistics=new Promise(done=>{sampler.once('error',()=>done(null));sampler.once('exit',()=>{try{done(JSON.parse(bytes))}catch{done(null)}})});
}
async function stopMetrics(){
 if(!sampler)return;
 fs.writeFileSync(path.join(home,'finished.flag'),'1');
 const m=await Promise.race([statistics,new Promise(done=>setTimeout(()=>done(null),5000).unref())]);
 if(m)log('metrics',m);
}
function log(event,info={}){
 const row={event,time:new Date().toISOString(),...info};
 fs.appendFileSync(path.join(home,'events.ndjson'),JSON.stringify(row)+'\n');
 console.log(JSON.stringify(row));
}
function verifyWindow(){
 const view=JSON.parse(cp.execFileSync(python,['-I','-B',guard,'pr','--strict'],{windowsHide:true,timeout:30000,encoding:'utf8'}));
 assert.ok(view.minimized&&view.hooksReleased&&view.status==='success'&&!view.foreground&&!view.blockingDialog,view.code||'VIEW_CHANGED');
 if(pid)assert.equal(view.pid,pid);
 pid=view.pid;
 return {minimized:true,pid,version:view.version};
}
function stats(ms){
 const list=ms.slice().sort((a,b)=>a-b);
 return {calls:list.length,median:fmt(list[Math.ceil(list.length*.5)-1]),p95:fmt(list[Math.ceil(list.length*.95)-1]),max:fmt(list.at(-1))};
}
async function state(){
 const s=await tr.state('pr');
 assert.ok(s.connected&&s.uxpReady&&s.readiness!=='busy');assert.equal(s.projectPath,projectPath);assert.equal(s.sequenceId,sequenceId);
 if(target.sessionId)assert.equal(s.sessionId,target.sessionId);
 target.sessionId=s.sessionId;target.documentId=s.documentId;return s;
}
async function get(route,p,keep=true,ms=180000){
 const value=await tr.request('pr',route,p,target.sessionId,ms,keep);
 if(value.ok===false||value.status==='error')throw Error(value.code||'HOST_ERROR');
 return value;
}
async function timeline(opts={}){return get('/timeline',{target:{projectPath,sequenceId},limit:12,...opts})}
async function action(name,input,suffix,extra={}){
 const req={target,action:name,operationId:op+'-'+suffix,return:'details',input,...extra};
 const begin=performance.now();
 const result=await invoke('execute',req);
 if(result.status!=='success'){log('host-rejected',{action:name,code:result.code,operation:result.operationId,stage:result.stage,progress:result.progress,problem:result.problem});throw Error(result.code||'NO_SUCCESS')}
 return {...result,ms:fmt(performance.now()-begin)};
}
async function frameTrial(){
 const before=await get('/state');
 const seq=before.state?.activeSequence||before.activeSequence;
 assert.equal(seq.sequenceID,sequenceId);
 assert.ok(seq.width===1080&&seq.height===1920&&seq.fps===60);
 const pool=[],one=[],ticks=[];
 for(let n=0;n<32;n++){
  for(const keep of n%2?[true,false]:[false,true]){
   const start=performance.now();
   await get('/health',undefined,keep);
   (keep?pool:one).push(performance.now()-start);
  }
  if(n<15){const begin=performance.now();await get('/state');ticks.push(performance.now()-begin)}
 }
 log('transport',{healthReuseMs:stats(pool),healthFreshMs:stats(one),stateMs:stats(ticks)});
 const temps=path.join(folder,'SK Temporary','Frames',op);
 fs.mkdirSync(temps,{recursive:true});
 const snapshots=[];
 for(const count of [1,13]){
  const frames=Array.from({length:count},(_,n)=>({seconds:n*.2,outputPath:path.join(temps,count+'-'+n+'.png')}));
  const r=await action('pr.frames.preview',{frames,width:270,height:480},'png-'+count);
  assert.equal(r.last.decoded,count);assert.equal(r.result.playheadAfter,r.result.playheadBefore);
  assert.ok(r.result.receipts.every(row=>row.decoded&&fs.statSync(row.outputPath).size>100));
  // Adobe writes session-dependent iTXt metadata. Compare pixels separately from the file integrity hash.
  const png=fs.readFileSync(frames[0].outputPath);
  const digest=b=>require('node:crypto').createHash('sha256').update(b).digest('hex');
  assert.equal(digest(png),r.result.receipts[0].sha256);
  snapshots.push(digest(use('../Pr/vendor/pngjs').PNG.sync.read(png,{checkCRC:true}).data));
  log('frames',{count,decoded:r.last.decoded,ms:r.ms,hostMs:r.result.elapsedMs,playheadUnchanged:true});
 }
 assert.equal(snapshots[0],snapshots[1]);
 const after=await get('/state');
 const afterSeq=after.state?.activeSequence||after.activeSequence;
 assert.equal(seq.playhead.ticks,afterSeq.playhead.ticks);
}
async function verify(before,added){
 const now=await timeline();
 if(before)assert.equal(now.totalItems,before.totalItems+added*2);
 if(before)assert.ok(Math.abs(now.appendEnd-before.appendEnd-added*.25)<.000001);
 const group=await timeline({start:Math.max(0,now.appendEnd-.25),limit:10});
 const last=group.items.filter(c=>Math.abs(c.end-now.appendEnd)<.000001);
 assert.equal(last.length,2);assert.deepEqual(last.map(c=>c.type).sort(),['audio','video']);
 for(const k of ['startTicks','endTicks','inPointTicks','outPointTicks'])assert.equal(last[0][k],last[1][k]);
 log('verified',{total:now.totalItems,end:now.appendEnd,lastTicks:last[0].endTicks,sha256:snapshot(projectPath).sha256});
 return now;
}
async function scale(){
 let previous=await timeline();
 const sizes=args.map(Number);
 assert.ok(sizes.length&&sizes.every(n=>[10,100,500,2000].includes(n)));
 const checkpoint=await action('pr.history.create',{},'before');
 assert.ok(checkpoint.last.checkpointId);
 log('checkpoint',{id:checkpoint.last.checkpointId,initial:previous.totalItems});
 for(const n of sizes){
  verifyWindow();await state();
  assert.ok(os.freemem()>1024*1024*1024);
  const input={clips:Array.from({length:n},(_,i)=>({sourcePath:source,in:(i%8)*.25,out:(1+i%8)*.25})),
   destination:{kind:'append',expectedEnd:previous.appendEnd}};
  const preview=await action('pr.batch.insert',input,'insert-'+n,{phase:'preview'});
  log('start-insert',{n,steps:preview.count,previewMs:preview.ms});
  const output=await action('pr.batch.insert',input,'insert-'+n);
  const progress=output.progress;assert.equal(progress.clips,n);assert.ok(progress.lastSavedStep);
  assert.equal(output.count,Math.ceil(n/500));
  const receipts=output.steps||[output.last];
  const sum={};
  for(const receipt of receipts){
   assert.ok(receipt.verified&&receipt.savedRevision);
   const report=JSON.parse(fs.readFileSync(receipt.reportPath,'utf8'));
   for(const [key,value] of Object.entries(report.timingsMs||{}))sum[key]=fmt((sum[key]||0)+value);
  }
  log('inserted',{n,parts:output.count,saved:progress.lastSavedStep,ms:output.ms,timingsMs:Object.keys(sum).length?sum:output.result.timingsMs});
  const repeated=await action('pr.batch.insert',input,'insert-'+n);assert.equal(repeated.replayed,true);
  previous=await verify(previous,n);
 }
}
async function main(){
 log('start',{mode,home,window:verifyWindow(),windows:os.release()});
 await state();
 if(['frames','scale'].includes(mode))startMetrics();
 if(mode==='frames')await frameTrial();
 if(mode==='scale')await scale();
 if(mode==='verify')await verify();
 if(mode==='refresh'){
  const old=target.sessionId;
  await get('/health');
  const start=performance.now();await get('/refresh',{});
  delete target.sessionId;
  for(let i=0;i<50;i++){
   await timeout(300);const current=await tr.state('pr');
   if(current.sessionId!==old&&current.connected&&current.uxpReady)break;
  }
  await state();assert.notEqual(target.sessionId,old);
  await assert.rejects(tr.request('pr','/health',undefined,old),/STALE_SESSION/);
  log('refreshed',{ms:fmt(performance.now()-start),oldSessionRejected:true});
 }
 log('complete',{mode,window:verifyWindow()});
}
main().catch(e=>{log('failed',{message:e.message.slice(0,280),where:e.stack?.split('\n').slice(1,3)});process.exitCode=1}).finally(async()=>{tr.close();await stopMetrics()});
