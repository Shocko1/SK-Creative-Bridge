'use strict';
// Opt-in. Four copies of a synthetic, independently verified linked-cut fixture.
// node live-hybrid.cjs --run <installation> <vertical-... folder> <test output parent> [mode]
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const {execFileSync}=require('node:child_process');
if(process.argv[2]!=='--run')throw Error('EXPLICIT_RUN_REQUIRED');
const box=fs.realpathSync(process.argv[3]),folder=fs.realpathSync(process.argv[4]),parent=fs.realpathSync(process.argv[5]);
const cliFile=path.join(box,'The bridge/shared/cli.cjs');
const use=require('node:module').createRequire(cliFile);
const tr=use('./transport.cjs'),pol=use('./policy.cjs'),{resolve}=use('./bridge-client.cjs'),{snapshot}=use('../Pr/src/persistence.cjs');
const {Client}=use('../Mcp/node_modules/@modelcontextprotocol/sdk/dist/cjs/client/index.js');
const {StdioClientTransport}=use('../Mcp/node_modules/@modelcontextprotocol/sdk/dist/cjs/client/stdio.js');
const conf=JSON.parse(fs.readFileSync(path.join(box,'Tools/tools.json'),'utf8').replace(/^\uFEFF/,''));
const probe=path.resolve(box,conf.ffprobe),ffmpeg=path.resolve(box,conf.ffmpeg);
const presetPath=path.join(path.dirname(tr.session('pr').owner.exePath),'MediaIO/systempresets/4E49434B_48323634/00 - Match Source - High bitrate.epr');
const sleep=ms=>new Promise(done=>setTimeout(done,ms));
const bytes=item=>Buffer.byteLength(JSON.stringify(item)),sha=b=>crypto.createHash('sha256').update(b).digest('hex');
let session,dir,projectPath,sdk,trial,reference;
function report(event,data={}){
 const row={event,time:new Date().toISOString(),...data};
 console.log(JSON.stringify(row));if(dir)fs.appendFileSync(path.join(dir,'evidence.ndjson'),JSON.stringify(row)+'\n');
}
async function native(route,p){
 const r=await tr.request('pr',route,p,session,65000);
 if(r.ok===false||r.status==='error')throw Error(r.code||'HOST_ERROR');
 return r;
}
async function close(file){
 const active=await native('/project',{action:'status'});
 assert.equal(active.projectPath,file);assert.notEqual(active.dirty,true);
 const result=await native('/project',{action:'close',projectPath:file,documentId:active.documentId});
 assert.ok(result.closed);
 await sleep(1100);
 const state=await native('/project',{action:'status'});
 assert.ok(!state.projectPath&&!state.unsavedDocument);
}
async function open(file){
 const a=await native('/project',{action:'status'});assert.ok(!a.projectPath&&!a.unsavedDocument);
 const r=await native('/project',{action:'open',projectPath:file});assert.equal(r.projectPath,file);
 return r;
}
function cli(action,req,measure){
 const args=[cliFile,action,'--stdin'];
 let result;
 try{result=execFileSync(process.execPath,args,{input:JSON.stringify(req),encoding:'utf8',windowsHide:true,timeout:160000})}
 catch(e){if(!e.stdout)throw e;result=e.stdout.toString()}
 const v=JSON.parse(result);
 if(measure){trial.calls++;trial.inputBytes+=bytes(req);trial.outputBytes+=bytes(v)}
 return v;
}
function verifyStatus(value,allowed=['success']){
 if(!allowed.includes(value?.status))throw Error(JSON.stringify({code:value.code,stage:value.stage,problem:value.problem,status:value.status,count:value.count,last:value.last?.step,reason:value.reason}));
 return value;
}
async function mcp(request,lost=false){
 const env=Object.fromEntries(['APPDATA','LOCALAPPDATA','SystemRoot','ProgramFiles','USERPROFILE','TEMP','TMP','Path'].filter(k=>process.env[k]).map(k=>[k,process.env[k]]));
 const args=[path.join(box,'The bridge/Mcp/server.cjs')];
 if(lost){
  env.SK_TEST_HANDOFF_ID=trial.operationId;
  args.unshift('--require',path.join(__dirname,'fixture-disconnect.cjs'));
 }
 sdk=new Client({name:'sk-test-hybrid',version:'1.0.0'});
 const adapter=new StdioClientTransport({command:process.execPath,args,env});
 const started=Date.now();
 await sdk.connect(adapter);
 const listing=await sdk.listTools();assert.equal(listing.tools.length,4);
 trial.discoveryBytes=bytes(listing);trial.startupMs=Date.now()-started;
 trial.calls++;trial.inputBytes+=bytes(request);
 try{
  const r=await sdk.callTool({name:'adobe_execute',arguments:request},undefined,{timeout:240000});
  const result=JSON.parse(r.content[0].text);trial.outputBytes+=bytes(result);
  return result;
 }catch(e){if(!lost||!/closed/i.test(e.message))throw e;return null}
 finally{await sdk.close();sdk=undefined}
}
function checkFile(file){
 const info=JSON.parse(execFileSync(probe,['-v','error','-show_streams','-show_format','-of','json',file],{windowsHide:true,encoding:'utf8',timeout:30000}));
 const video=info.streams.find(t=>t.codec_type==='video'),audio=info.streams.find(t=>t.codec_type==='audio');
 assert.equal(video.width,1080);assert.equal(video.height,1920);assert.equal(video.codec_name,'h264');assert.equal(audio.channels,2);
 assert.ok(Math.abs(Number(video.duration)-3)<=1/60);
 execFileSync(ffmpeg,['-v','error','-nostdin','-xerror','-threads','2','-i',file,'-f','null','-'],{windowsHide:true,timeout:60000});
 return {width:video.width,height:video.height,fps:video.avg_frame_rate,frames:video.nb_frames,channels:audio.channels,decoded:true};
}
async function run(mode,base,sequenceId){
 const work=path.join(dir,mode);fs.mkdirSync(work);
 projectPath=path.join(work,mode+'.prproj');
 fs.copyFileSync(base,projectPath,fs.constants.COPYFILE_EXCL);
 assert.equal(snapshot(projectPath).sha256,snapshot(base).sha256);
 pol.grant(work,['edit','export']);
 const project=await open(projectPath);
 const target={projectPath,sequenceId,sessionId:session,documentId:project.documentId};
 const before=await native('/timeline',{target:{projectPath,sequenceId}});
 assert.equal(before.totalItems,4);
 const nodeId=before.items.find(x=>x.type==='video'&&x.startTicks==='254016000000').nodeId;
 const input={nodeId,ticks:'508032000000'};
 const outputPath=path.join(work,'Verified.mp4');
 const labels=[1,3,4,5,6,7,8,9,10,11].map(n=>({id:'mark-'+n,action:'pr.markers.add',input:{name:'SK '+n,startTicks:String(n*63504000000)}}));
 const steps=[...labels,
 {id:'at',action:'pr.markers.findOne',input:{name:'SK 3'}},
 {id:'frame',action:'pr.frames.preview',input:{timeTicks:{fromStep:'at',field:'startTicks'},width:180,height:320}},
 {id:'check',action:'pr.linked.preview',input},
 {id:'cut',action:'pr.linked.cut',input:{...input,previewRevision:{fromStep:'check',field:'previewRevision'}}},
 {id:'export',action:'pr.export.start',input:{range:{kind:'full'},presetPath,outputPath,expect:{width:1080,height:1920,fps:60,audioChannels:2,videoStreams:1,audioStreams:1}}}];
 assert.equal(steps.length,15);
 const operationId=path.basename(dir)+'-'+mode,plan={operationId,steps,target,return:'summary'};
 const planFile=path.join(work,'plan.json');
 fs.writeFileSync(planFile,JSON.stringify(plan),{flag:'wx'});
 trial={operationId,mode,calls:0,inputBytes:0,outputBytes:0,planBytes:bytes(plan)};
 report('begin',{mode});
 const start=Date.now();
 let result,id=operationId;
 if(mode==='single'){
  const prior=new Map();
  for(const step of steps){
   id=operationId+'-'+step.id;
   const req={operationId:id,target,return:'summary',action:step.action,input:resolve(step.input,prior)};
   result=verifyStatus(cli('execute',req,true),['success','pending']);
   prior.set(step.id,result.last);
  }
 }else if(mode==='batch')result=await cli('execute',plan,true);
 else if(mode==='mcp')result=await mcp(plan);
 else{
  const ref={planFile,planSha256:sha(fs.readFileSync(planFile))};
  const lost=await mcp(ref,true);
  if(lost)throw Error('DISCONNECT_NOT_TRIGGERED '+JSON.stringify(lost));
  const recon=verifyStatus(cli('operations',{id,projectPath,action:'reconcile'},true),['partial']);
  assert.equal(recon.progress.cuts,1);assert.equal(recon.progress.lastSavedStep,'cut');assert.equal(recon.count,14);
  assert.ok(!fs.existsSync(outputPath));report('reconciled',{last:recon.last.step,count:recon.count,cuts:recon.progress.cuts});
  result=cli('execute',{...ref,resume:true},true);
 }
 verifyStatus(result,['success','pending']);
 trial.dispatchMs=Date.now()-start;
 if(result.status==='pending'){
  for(let i=0;i<30;i++){
   const r=cli('operations',{action:'wait',waitMs:12000,id,projectPath},true);
   verifyStatus(r,['success','pending']);
   if(r.status==='success'){result=r;break}
  }
 }
 verifyStatus(result);trial.throughExportMs=Date.now()-start;
 if(mode!=='single'){
  assert.equal(result.count,15);assert.equal(result.progress.cuts,1);
  assert.ok(cli('execute',plan,false).replayed);
 }
 const output=checkFile(outputPath);
 await close(projectPath);await open(projectPath);
 const t={projectPath,sequenceId};
 const timeline=await native('/timeline',{target:t});
 const markers=await native('/markers',{action:'list',target:t,limit:100});
 assert.equal(timeline.totalItems,6);assert.equal(markers.total,11);
 for(const action of labels)assert.equal(markers.items.find(i=>i.name===action.input.name)?.startTicks,action.input.startTicks);
 const fields=['track','type','sourcePath','inPointTicks','outPointTicks','startTicks','endTicks','disabled'];
 const cuts=timeline.items.map(i=>fields.map(k=>i[k])).sort();
 for(const kind of ['audio','video']){
  const clips=timeline.items.filter(i=>i.type===kind).sort((a,b)=>a.start-b.start);
  assert.deepEqual(clips.map(i=>i.startTicks),['0','254016000000','508032000000']);
  for(let i=1;i<3;i++)assert.equal(clips[i].inPointTicks,clips[i-1].outPointTicks);
 }
 const digest=sha(JSON.stringify({cuts,markers:markers.items.map(m=>[m.name,m.startTicks]),output}));
 reference??=digest;assert.equal(digest,reference);
 await close(projectPath);
 pol.grant(work,[],true);
 report('passed',{...trial,digest,output});
}
async function main(){
 if(!/^vertical-[a-zA-Z0-9]+$/.test(path.basename(folder))||path.dirname(folder)!==pol.scratch)throw Error('VERTICAL_FIXTURE_REQUIRED');
 const {projectPath:base,sequenceId}=JSON.parse(fs.readFileSync(path.join(folder,'fixture.json'),'utf8'));
 assert.equal(base,path.join(folder,'Vertical.prproj'));assert.equal(base,fs.realpathSync(base));
 assert.ok(fs.existsSync(presetPath));
 const status=await tr.state('pr');
 assert.ok(status.connected&&status.uxpReady);session=status.sessionId;
 if(status.projectPath){
  assert.equal(status.projectPath,base);assert.equal(sequenceId,status.sequenceId);
  const before=await native('/timeline',{target:{projectPath:base,sequenceId}});
  assert.equal(before.totalItems,4);
  assert.equal((await native('/markers',{action:'list',target:{projectPath:base,sequenceId}})).total,1);
  await close(base);
 }
 dir=fs.mkdtempSync(path.join(parent,'hybrid-'));
 report('setup',{baseSha256:snapshot(base).sha256,host:status.appVersion,run:dir});
 const modes=['single','batch','mcp','handoff'];
 for(const mode of process.argv[6]?[process.argv[6]]:modes){
  assert.ok(modes.includes(mode));await run(mode,base,sequenceId);
 }
 report('complete',{digest:reference});
}
main().catch(e=>{report('failure',{error:e.message.slice(0,540),at:e.stack?.split('\n').slice(1,4),mode:trial?.mode});process.exitCode=1})
.finally(async()=>{if(sdk)await sdk.close();tr.close()});
