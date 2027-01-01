'use strict';
// Opt-in disposable Premiere qualification. No auto discovery by tests/*.test.cjs.
const assert=require('assert').strict, fs=require('fs'),path=require('path'),{execFileSync}=require('child_process');
const {request}=require('../client.cjs');
const {snapshot}=require('../src/persistence.cjs');
const root=path.resolve(__dirname,'../../..');
const normalize=file=>path.resolve(file).toLowerCase();
const pause=ms=>new Promise(done=>setTimeout(done,ms));
let log;
function record(event,data={}){
 const entry=JSON.stringify({time:new Date().toISOString(),event,...data});
 console.log(entry);if(log)fs.appendFileSync(log,entry+'\n');
}
async function call(url,body){
 const result=await request(url,body);
 record(url,{action:body?.action,status:result.status,code:result.code,sequenceCount:result.sequenceCount,replayed:result.replayed});
 if(result.status!=='success')throw Error(result.code||result.message||'REQUEST_FAILED');
 return result;
}
async function checkAvailable(){
 const health=await request('/health');
 if(health.status!=='success'||!health.uxpTransport)throw Error('NEW_SK_BRIDGE_REQUIRED');
 record('host',{appVersion:health.appVersion,uxpTransport:health.uxpTransport,uxpReady:health.uxpReady});
 const current=await call('/project',{action:'status'});
 if(current.projectPath||current.unsavedDocument)throw Error('PRESERVE_EXISTING_DOCUMENT');
}
async function main(){
 await checkAvailable();
 const scratch=path.join(root,'One time use things');
 if(!fs.lstatSync(scratch).isDirectory()||normalize(fs.realpathSync(scratch))!==normalize(scratch))throw Error('UNSAFE_SCRATCH');
 const dir=fs.mkdtempSync(path.join(scratch,'premiere-live-'));
 log=path.join(dir,'results.ndjson');
 const projectPath=path.join(dir,'Fixture.prproj');
 record('fixture',{projectPath,log});
 const sources=['Fixture.mp4','Silent.wav'].map(f=>path.join(dir,f));
 const tools=JSON.parse(fs.readFileSync(path.join(root,'Tools','tools.json'),'utf8').replace(/^\uFEFF/,''));
 const ffmpeg=path.resolve(root,tools.ffmpeg);
 const generate=args=>execFileSync(ffmpeg,['-nostdin','-n','-loglevel','error',...args],{windowsHide:true,timeout:30000});
 generate(['-f','lavfi','-i','color=c=navy:s=640x360:r=30:d=3','-c:v','libx264','-pix_fmt','yuv420p',sources[0]]);
 generate(['-f','lavfi','-i','anullsrc=r=48000:cl=stereo','-t','1','-c:a','pcm_s16le',sources[1]]);
 const project=(action,extra={})=>call('/project',{action,projectPath,...extra});
 let status=await project('create',{testOnly:true});
 assert.equal(status.sequenceCount,0);
 assert.equal(status.activeSequenceId,null);
 function target(){return {projectPath,documentId:status.documentId};}
 const tree=()=>project('tree',target());
 const close=async()=>{
  const result=await project('close',target());
  assert.equal(result.closed,true);
 };
 const reopen=async()=>{
  await close();
  await pause(700);
  await checkAvailable();
  status=await project('open');
  assert.equal(normalize(status.projectPath),normalize(projectPath));
 };
 const start=await tree(),bin=await project('create-bin',{...target(),name:'Sources',operationId:'bin',expectedRevision:start.revision});
 const plan={...target(),binId:bin.item.id,operationId:'import',expectedRevision:(await tree()).revision,sources};
 const imported=await project('import-media',plan);
 assert.equal(imported.items.length,2);
 for(const row of imported.items)assert.equal(row.status,'imported');
 assert.equal((await project('import-media',plan)).replayed,true);
 const save={...target(),operationId:'save-empty'};
 await project('save',save);
 const first=snapshot(projectPath);
 assert.equal((await project('save',save)).replayed,true);
 assert.equal(snapshot(projectPath).sha256,first.sha256);
 await reopen();
 assert.equal(status.sequenceCount,0);assert.equal(status.activeSequenceId,null);
 const verify=async()=>{
  const now=await tree(),bins=now.items.filter(row=>row.type==='bin'&&row.name==='Sources');
  assert.equal(bins.length,1);
  for(const source of sources){
   const matches=now.items.filter(row=>row.mediaPath&&normalize(row.mediaPath)===normalize(source));
   assert.equal(matches.length,1);assert.equal(matches[0].parentId,bins[0].id);
  }
 };
 await verify();
 record('zero-sequence-reopen-verified',{count:2,dirty:status.dirty});
 if(process.argv.includes('--timeline')){
  const created=await call('/sequence',{...target(),action:'create-empty',name:'SK Fixture',operationId:'sequence',sourcePath:sources[0],binId:(await tree()).items.find(row=>row.type==='bin'&&row.name==='Sources').id});
  const sequenceId=created.sequence.sequenceId;
  const sequenceTarget=()=>({...target(),sequenceId});
  const timeline=()=>call('/timeline',{target:sequenceTarget()});
  const empty=await timeline();
  assert.equal(empty.totalItems,0);
  const place={target:sequenceTarget(),operationId:'insert',revision:empty.revision,kind:'media',sourcePath:sources[0],in:0,start:0,duration:1,videoTrack:0,audioTrack:0};
  await call('/place',place);
  assert.equal((await call('/place',place)).replayed,true);
  const baseline=await timeline();
  assert.equal(baseline.totalItems,1);
  await reopen();await verify();
  assert.equal(status.sequenceCount,1);
  const reopened=await timeline();
  assert.equal(reopened.totalItems,1);
  const clip=reopened.items[0],before=baseline.items[0];
  for(const key of ['inPointTicks','outPointTicks','startTicks','endTicks','track','type'])assert.equal(clip[key],before[key]);
  assert.equal(normalize(clip.sourcePath),normalize(sources[0]));
  record('timeline-reopen-verified',{sequenceId,items:1});
 }
 await close();
 record('complete',{log});
}
main().catch(e=>{record('failed',{message:e.message});process.exitCode=1;});
