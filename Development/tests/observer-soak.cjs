'use strict';
// Wall-clock test for the production observer. Only the Adobe submit/status events
// are emulated. The encoder, receipt store, publication and file decoding are real.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),cp=require('node:child_process');
const {Store,read,atomic}=require('../../The bridge/Pr/src/store.cjs');
const bridge=require('../../The bridge/Me/bridge.cjs');
const [mode,installed,base]=process.argv.slice(2);
const full=mode==='--six-hours';
const duration=full?21720:8;
const pause=ms=>new Promise(ok=>setTimeout(ok,ms));
const log=(dir,evt)=>fs.appendFileSync(path.join(dir,'events.ndjson'),JSON.stringify({time:new Date().toISOString(),...evt})+'\n');
const storeFor=dir=>{
 const store=new Store(installed);
 store.runtime=path.join(dir,'runtime');store.logs=path.join(dir,'logs');
 return store;
};
async function run(){
 if(!['--six-hours','--short'].includes(mode)||!base||!installed)throw Error('Opt in with --six-hours or --short, an installation and a disposable output parent.');
 const dir=fs.mkdtempSync(path.join(fs.realpathSync(base),'soak-'));
 const store=storeFor(dir),projectPath=path.join(dir,'stand-in.prproj'),presetPath=path.join(dir,'test.epr');
 fs.writeFileSync(projectPath,'isolated fixture');fs.writeFileSync(presetPath,'<PresetName>isolated</PresetName>');
 const start=Date.now(),target={projectPath,sequenceId:'observer-clock'},cfg=read(path.join(installed,'Tools/tools.json'));
 const ffmpeg=path.resolve(installed,cfg.ffmpeg),sessionId='harness',jobs=new Map();
 let submits=0,polls=0,dropped=0,unowned=0;
 const host=async(_,p)=>{
  if(p.action==='capabilities'||p.action==='target')return {ok:true,dirty:false,sessionId};
  if(p.action==='forget')return {ok:true};
  if(p.action==='status'){
   polls++;
   const state=jobs.get(p.monitorId);if(!state){unowned++;throw Error('UNOWNED_JOB')}
   if(state.jobId==='1'&&!dropped++){throw Error('TEST_DISCONNECT')}
   return state;
  }
  assert.equal(p.action,'submit');
  const n=++submits,frames=n===1?duration:2;
  const state={ok:true,sessionId,jobId:String(n),monitorId:p.monitorId,outputPath:p.outputPath,phase:'rendering',fps:1,duration:frames,rangeRestored:true};
  jobs.set(p.monitorId,state);
  if(n===20)state.phase='failed';
  else{
   const size=['128x72','72x128','96x96'][n%3];
   const work=cp.spawn(ffmpeg,['-hide_banner','-loglevel','error','-nostdin','-n',...(n===1?['-re']:[]),'-f','lavfi','-i','testsrc2=size='+size+':rate=1','-frames:v',String(frames),'-an','-c:v','libx264','-threads','1','-pix_fmt','yuv420p',p.outputPath],{windowsHide:true,stdio:['ignore','ignore','pipe']});
   work.stderr.on('data',data=>log(dir,{n,error:String(data).slice(0,280)}));
   work.once('error',err=>{state.phase='failed';log(dir,{n,error:err.code})});
   work.once('close',code=>{state.phase=code===0?'completed':'failed';log(dir,{n,code,elapsed:(Date.now()-start)/1000});});
  }
  return state;
 };
 const status=n=>({action:'status',operationId:'wall-'+n,target});
 console.log(JSON.stringify({directory:dir,duration,kind:'FFmpeg plus simulated Adobe event source'}));
 for(let n=1;n<=20;n++){
  const p={...status(n),action:'enqueue',range:{kind:'full'},presetPath,outputPath:path.join(dir,'out-'+n+'.mp4'),expect:{videoStreams:1,audioStreams:0}};
  const submit=await bridge.execute(store,host,p);
  assert.equal(submit.status,'pending',JSON.stringify(submit));
  if(n>1){
   let r;
   for(let j=0;j<120;j++){r=await bridge.execute(store,host,status(n));if(r.status!=='pending')break;await pause(100)}
   if(n===20)assert.equal(r.code,'AME_RENDER_FAILED');else assert.equal(r.verified,true,JSON.stringify(r));
  }
 }
 log(dir,{submits,shortVerified:18,failedAsExpected:1});
 const file=store.journal(target,'wall-1');
 let checks=0;
 for(;;){
  const elapsed=(Date.now()-start)/1000;
  if(elapsed>duration+300)throw Error('observer timeout');
  const r=await bridge.execute(store,host,status(1));
  if(r.verified){
   assert.equal(submits,20);assert.equal(unowned,0);
   if(full)assert(elapsed>21600);
   const result={status:'pass',elapsed,submits,polls,verified:19,failedAsExpected:1,unowned,simulated:'Adobe event source',actual:'wall-clock, FFmpeg encode, observer, FFprobe, media decode, published file',bytes:fs.statSync(r.outputPath).size};
   atomic(path.join(dir,'result.json'),result);console.log(JSON.stringify(result));return;
  }
  assert.equal(r.status,'pending',JSON.stringify(r));
  if(!checks++||checks%10===0)log(dir,{elapsed,polls,phase:read(file).status,stalled:r.stalled});
  await pause(full?60000:250);
 }
}
run().catch(e=>{console.error(e);process.exitCode=1});
