'use strict';
// Explicit fixture only. Never accepts a project, input clip or output filename.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),assert=require('node:assert/strict');
const {createRequire}=require('node:module'),{execFileSync}=require('node:child_process');
const [flag,root,expectedPid,outRoot,prior]=process.argv.slice(2);
const finishing=flag==='--finish-reopened';
if((finishing?!/^mix-test-[0-9a-f]{18}$/.test(prior):flag!=='--run'||prior)||!outRoot||!Number.isSafeInteger(+expectedPid)||+expectedPid<1)throw Error('OPT_IN_REQUIRED');
const box=fs.realpathSync.native(root),use=createRequire(path.join(box,'The bridge/shared/cli.cjs'));
const policy=use('./policy.cjs'),{invoke}=use('./bridge-client.cjs'),quiet=use('./quiet-boundary.cjs'),tr=use('./transport.cjs');
const {snapshot}=use('../Pr/src/persistence.cjs'),shafile=file=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const parent=fs.realpathSync.native(outRoot);
assert.ok(!policy.inside(box,parent)&&parent!==path.parse(parent).root);
assert.equal(policy.scratch,fs.realpathSync.native(policy.scratch));
const name=finishing?prior:'mix-test-'+crypto.randomBytes(9).toString('hex'),dir=path.join(policy.scratch,name);
const projectPath=path.join(dir,'Mix.prproj'),sourcePath=path.join(dir,'Calibration.mp4');
const cfg=JSON.parse(fs.readFileSync(path.join(box,'Tools/tools.json'),'utf8').replace(/^\uFEFF/,''));
const ff=path.resolve(box,cfg.ffmpeg),fp=path.resolve(box,cfg.ffprobe),opts={windowsHide:true,timeout:90000};
const target={projectPath};let session,folder;
const op=label=>name+'-'+label,ms=t=>String(BigInt(t)*254016000n),range=(a,b)=>({startTicks:ms(a),endTicks:ms(b)});
const log=(event,x={})=>{
 const row=JSON.stringify({event,...x,at:new Date().toISOString()});console.log(row);
 if(fs.existsSync(dir))fs.appendFileSync(path.join(dir,'events.ndjson'),row+'\n');
};
function record(r){if(fs.existsSync(dir))fs.appendFileSync(path.join(dir,'receipts.ndjson'),JSON.stringify(r)+'\n');return r}
async function raw(route,p){
 const r=record(await tr.request('pr','/'+route,p,session.id,120000));
 assert.ok(r.status==='success'||r.ok===true,r.code||route);return r;
}
async function bound(task,fn){
 const r=await quiet.guarded('pr',fn,{expected:session.owner});
 log('window',{task,visibleMs:r.window?.visibleMs,minimized:r.window?.minimized,focusFree:r.window?.focusFree,code:r.code});
 assert.ok(r.dispatched!==false&&r.window?.status==='success'&&r.window.hooksReleased&&r.window.minimized&&!r.window.blockingDialog,'CHECK_WINDOW');return r;
}
async function call(action,input,id){
 const plan={action,input,return:'summary',...(id?{operationId:op(id)}:{}),...(action.startsWith('pr.')?{target}:{})};
 let r=record(await invoke('execute',plan));
 for(let k=0;r.status==='pending'&&k<18;k++)r=record(await invoke('operations',{action:'wait',waitMs:9000,id:plan.operationId,projectPath}));
 log('step',{action,id,status:r.status,code:r.code,replayed:r.replayed,changed:r.last?.changed,count:r.last?.keyCount,checkpoint:r.last?.checkpointId,warning:r.last?.warning});
 assert.equal(r.status,'success',r.code||action);return r;
}
async function shut(){
 const v=await raw('project',{action:'status'});
 assert.equal(v.projectPath,projectPath);assert.equal(v.documentId,target.documentId);
 const r=await bound('close',()=>raw('project',{action:'close',projectPath,documentId:target.documentId}));
 assert.ok(r.closed);assert.equal(r.saveEvidence.after.sha256,snapshot(projectPath).sha256);
 const s=await tr.state('pr');assert.ok(s.connected&&s.uxpReady&&!s.projectPath&&s.sessionId===session.id);
 return r.saveEvidence.after.sha256;
}
function db(file,at){
 const x=execFileSync(ff,['-hide_banner','-nostdin','-v','error','-xerror','-ss',String(at),'-i',file,'-map','0:a:0',
  '-t','0.1','-vn','-ac','1','-ar','48000','-f','f32le','-'],opts);
 assert.equal(x.length,4*4800);let sq=0;
 for(let i=0;i<x.length;i+=4)sq+=x.readFloatLE(i)**2;
 const v=10*Math.log10(sq/4800);assert.ok(Number.isFinite(v));return v;
}
function compareAutomation(expected,actual){
 // Some builds serialize volume as decimal and load the adjacent Float32.
 // There is no tolerance in key count or time. Allow one adjacent positive
 // float only, and independently cap the level difference at .000001 dB.
 assert.equal(actual.length,expected.length);
 let adjacent=0,maxDb=0;
 const bits=value=>{
  assert.ok(Number.isFinite(value)&&value>0&&Math.fround(value)===value);
  const bytes=Buffer.alloc(4);bytes.writeFloatLE(value);return bytes.readUInt32LE();
 };
 for(let i=0;i<expected.length;i++){
  const x=expected[i],y=actual[i];
  assert.equal(y.ticks,x.ticks);
  assert.ok(Math.abs(bits(x.value)-bits(y.value))<=1,'VOLUME_FLOAT_DRIFT');
  const drift=Math.abs(20*Math.log10(x.value/y.value));
  assert.ok(drift<=1e-6,'VOLUME_DB_DRIFT');
  if(drift)adjacent++;
  maxDb=Math.max(maxDb,drift);
 }
 log('reopened-levels',{keys:actual.length,exactTimes:true,adjacent,maxDb});
}
async function finishReopened(s,presetPath){
 assert.equal(fs.realpathSync.native(dir),dir);
 for(const file of [sourcePath,projectPath,'saved-before-mix.prproj','receipts.ndjson','events.ndjson'].map(f=>path.resolve(dir,f)))assert.equal(fs.realpathSync.native(file),file);
 const parse=f=>fs.readFileSync(path.join(dir,f+'.ndjson'),'utf8').trim().split('\n').map(JSON.parse);
 const rows=parse('receipts'),events=parse('events'),first=events[0];
 assert.ok(first.dir===dir&&first.build===s.editorBuild&&first.pid===s.editorPid);
 const tail=events.slice(events.findIndex(e=>e.event==='window'&&e.task==='reopen')+1);
 assert.ok(tail[0]?.message?.includes('deep-equal')&&tail.every(e=>e.event==='failed'),'UNEXPECTED_OPERATION');
 // A read-only resume may have appended another project status receipt.
 assert.ok(rows.slice(12).every(x=>x.status==='success'&&x.documentId===s.documentId&&x.projectPath===projectPath&&x.activeSequenceId===s.sequenceId&&!x.operationId&&!x.saveEvidence&&!x.closed));
 assert.ok(rows[5].replayed&&rows[9].closed&&rows[10].documentId===s.documentId&&rows[10].activeSequenceId===s.sequenceId);
 const sha=rows[9].saveEvidence.after.sha256;
 assert.equal(snapshot(projectPath).sha256,sha);
 assert.equal(s.projectPath,projectPath);assert.equal(rows[1].target.sequenceId,s.sequenceId);
 const original=shafile(sourcePath),saved=path.join(dir,'saved-before-mix.prproj'),previous=snapshot(saved).sha256;
 assert.equal(original,process.env.SK_TEST_ORIGIN_SHA);assert.equal(previous,process.env.SK_TEST_BEFORE_SHA);
 target.documentId=s.documentId;target.sequenceId=s.sequenceId;
 const seq=rows[1].target;
 assert.equal(seq.projectPath,projectPath);
 const {keyCount,groupCount,batchCount,nodeId,verified,saved:committed}=rows[4].last;
 assert.ok(rows[4].operationId===op('duck')&&keyCount===644&&groupCount===161&&batchCount===1&&verified&&committed);
 const check=await raw('precision',{action:'inspect-keys',target:seq,nodeId,componentIndex:0,propertyIndex:1,propertyName:'Level',expectedMatchName:'Internal Volume Stereo'});
 compareAutomation(rows[6].keys,check.keys);
 assert.deepEqual(check.keys,rows[11].keys);
 const again=await raw('timeline',{target:seq,limit:20});
 assert.equal(again.totalItems,2);assert.deepEqual(again.items,rows[7].items);
 log('reopened',{sha,keys:keyCount,unchangedVideo:true,resumed:true,exactSource:true});
 return deliver({presetPath,keyCount,groupCount,batchCount,original,saved,previous});
}
async function main(){
 const s=await tr.state('pr');assert.ok(s.connected&&s.uxpReady&&(finishing?s.projectPath===projectPath:!s.projectPath)&&s.dirty!==true&&s.editorPid===+expectedPid,'OPEN_EDITOR_REQUIRED');
 session=tr.session('pr');assert.equal(session.id,s.sessionId);
 const live=await tr.request('pr','/project',{action:'status'},session.id);
 assert.ok(live.status==='success'&&!live.unsavedDocument);
 if(!finishing)record(live);
 else assert.ok(live.projectPath===projectPath&&live.documentId===s.documentId&&live.activeSequenceId===s.sequenceId&&live.dirty!==true);
 if(!finishing){fs.mkdirSync(dir);log('begin',{dir,build:s.editorBuild,pid:s.editorPid})}
 assert.equal(fs.realpathSync.native(dir),dir);target.sessionId=s.sessionId;
 const presetPath=path.join(path.dirname(session.owner.exePath),'MediaIO/systempresets/4E49434B_48323634/00 - Match Source - High bitrate.epr');
 assert.ok(fs.existsSync(presetPath));
 if(finishing)return finishReopened(s,presetPath);
 execFileSync(ff,['-nostdin','-n','-v','error','-filter_threads','2','-f','lavfi','-i','color=c=navy:s=640x360:r=30:d=86',
  '-f','lavfi','-i','sine=f=997:r=48000:d=86','-map','0:v','-map','1:a','-c:v','libx264','-preset','ultrafast','-threads','2','-pix_fmt','yuv420p',
  '-ac','2','-c:a','aac','-b:a','256k',sourcePath],opts);
 const original=shafile(sourcePath);
 const created=await bound('new',()=>raw('project',{action:'create',projectPath,testOnly:true}));
 target.documentId=created.documentId;assert.ok(target.documentId);
 const made=await bound('tracks',()=>raw('tracks-fixture',{projectPath,testOnly:true,sourcePath}));
 target.sequenceId=made.target.sequenceId;
 const seq={projectPath,sequenceId:target.sequenceId};
 const clips=()=>raw('timeline',{target:seq,limit:20});
 const tl=await clips();assert.equal(tl.totalItems,2);
 const bg=tl.items.find(c=>c.type==='audio');assert.ok(bg);
 const nodeId=bg.nodeId,video=tl.items.find(c=>c.type==='video');
 const saved=path.join(dir,'saved-before-mix.prproj');fs.copyFileSync(projectPath,saved,fs.constants.COPYFILE_EXCL);
 const previous=snapshot(saved).sha256;assert.equal(snapshot(projectPath).sha256,previous);
 const intervals=[range(1000,1500),range(1560,2100),...Array.from({length:160},(_,i)=>range(5000+500*i,5200+500*i))];
 const edit={nodeId,intervals,attackMs:80,holdMs:30,releaseMs:100,mergeGapMs:100,reductionDb:12};
 const p=await call('pr.audio.preview-duck',edit);
 const {Client}=use('../Mcp/node_modules/@modelcontextprotocol/sdk/dist/cjs/client/index.js');
 const {StdioClientTransport}=use('../Mcp/node_modules/@modelcontextprotocol/sdk/dist/cjs/client/stdio.js');
 const sdk=new Client({name:'SK-mix-test',version:'1.0.0'});
 const env=Object.fromEntries(['SystemRoot','APPDATA','LOCALAPPDATA','USERPROFILE','TEMP','TMP','Path','ProgramFiles','windir','ComSpec'].filter(k=>process.env[k]).map(k=>[k,process.env[k]]));
 const pipe=new StdioClientTransport({command:process.execPath,args:[path.join(box,'The bridge/Mcp/server.cjs')],env,stderr:'pipe'});
 try{
  await sdk.connect(pipe);
  const answer=await sdk.callTool({name:'adobe_execute',arguments:{action:'pr.audio.preview-duck',target,input:edit,return:'summary'}});
  const view=JSON.parse(answer.content[0].text);assert.equal(view.status,'success',view.code);
  assert.equal(view.last.previewRevision,p.last.previewRevision);assert.equal(view.last.keyCount,644);
  log('mcp',{keys:view.last.keyCount,revisionMatches:true,bytes:Buffer.byteLength(answer.content[0].text)});
 }finally{await sdk.close()}
 const {keyCount,groupCount,batchCount,previewRevision}=p.last;
 assert.equal(keyCount,644);assert.equal(groupCount,161);assert.equal(batchCount,1);assert.ok(previewRevision);
 const apply={...edit,previewRevision};
 const a=await call('pr.audio.duck-audio',apply,'duck');
 assert.ok(a.last.minimized&&a.last.hooksReleased&&!a.last.blockingDialog,'AUTOMATION_GUARD_REQUIRED');
 assert.ok(a.last.saved&&a.last.verified&&a.last.checkpointId);
 assert.equal((await call('pr.audio.duck-audio',apply,'duck')).replayed,true);
 const inspect=()=>raw('precision',{action:'inspect-keys',target:seq,nodeId,componentIndex:0,propertyIndex:1,propertyName:'Level',expectedMatchName:'Internal Volume Stereo'});
 const keys=await inspect();assert.equal(keys.keys.length,keyCount);
 assert.deepEqual((await clips()).items.find(c=>c.type==='video'),video);
 const sha=await shut();
 const reopened=await bound('reopen',()=>raw('project',{action:'open',projectPath}));
 assert.equal(reopened.documentId,target.documentId);assert.equal(reopened.activeSequenceId,seq.sequenceId);
 const again=await inspect();compareAutomation(keys.keys,again.keys);
 const recheck=await clips();assert.equal(recheck.totalItems,2);
 assert.deepEqual(recheck.items.find(c=>c.type==='video'),video);
 assert.equal(recheck.items.find(c=>c.nodeId===nodeId).endTicks,bg.endTicks);
 log('reopened',{sha,keys:keyCount,unchangedVideo:true});

 return deliver({presetPath,keyCount,groupCount,batchCount,original,saved,previous});
}
async function deliver({presetPath,keyCount,groupCount,batchCount,original,saved,previous}){
 folder=fs.mkdtempSync(path.join(parent,'mix-'));policy.grant(folder,['export']);
 const outputPath=path.join(folder,'Calibration.mp4');
 const result=await call('pr.export.start',{presetPath,outputPath,range:{kind:'full'},expect:{width:640,height:360,fps:30,audioChannels:2,videoStreams:1,audioStreams:1}},'delivery');
 const meta=JSON.parse(execFileSync(fp,['-v','error','-show_streams','-of','json',outputPath],opts));
 assert.equal(+meta.streams.find(x=>x.codec_type==='video').nb_frames,86*30);
 const mix=await call('local.media.inspect-mix',{sourcePath:outputPath,expect:{channels:2,sampleRate:48000}});
 assert.equal(mix.last.matches,true);assert.ok(Number.isFinite(mix.last.integratedLufs)&&Number.isFinite(mix.last.truePeakDbtp));
 const points=[.5,1.12,1.49,1.8,2.7,5.05,84.55,85.6];
 const delta=points.map(t=>Math.round((db(outputPath,t)-db(sourcePath,t))*100)/100);
 log('measure',{outputPath,points,delta,lufs:mix.last.integratedLufs,peak:mix.last.truePeakDbtp});
 [0,-12,-12,-12,0,-12,-12,0].forEach((want,i)=>assert.ok(Math.abs(delta[i]-want)<.8,'CALIBRATION_MISMATCH_'+i));
 assert.equal(shafile(sourcePath),original);assert.equal(snapshot(saved).sha256,previous);
 const last=await shut();
 log('complete',{keyCount,groupCount,batchCount,last,outputPath,delta,sha256:shafile(outputPath),saved:true,
  sourceUnchanged:true,frames:2580,verified:result.status==='success'});
}
main().catch(e=>{log('failed',{message:e.message.slice(0,320),atLine:e.stack.split('\n').find(v=>v.includes('live-mix'))});process.exitCode=1})
 .finally(()=>{if(folder)policy.grant(folder,[],true);tr.close()});
