'use strict';
// Opt-in only. Generates its own synthetic assets and guards against an already open document.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),{execFileSync}=require('node:child_process');
const {createRequire}=require('node:module');
if(process.argv[2]!=='--run')throw Error('PASS_RUN_AND_INSTALLATION');
const box=fs.realpathSync(process.argv[3]),scratch=path.join(box,'One time use things');
const use=createRequire(path.join(box,'The bridge','shared','cli.cjs'));
const transport=use('./transport.cjs'),policy=use('./policy.cjs'),{invoke}=use('./bridge-client.cjs');
const {Client}=use('../Mcp/node_modules/@modelcontextprotocol/sdk/dist/cjs/client/index.js');
const {StdioClientTransport}=use('../Mcp/node_modules/@modelcontextprotocol/sdk/dist/cjs/client/stdio.js');
const {snapshot}=use('../Pr/src/persistence.cjs'),{atomic}=use('../Pr/src/store.cjs');
let dir,client,projectPath,fixture,session;const delay=ms=>new Promise(r=>setTimeout(r,ms));
const log=(event,data={})=>{
 const row={time:new Date().toISOString(),event,...data};
 console.log(JSON.stringify(row));if(dir)fs.appendFileSync(path.join(dir,'evidence.ndjson'),JSON.stringify(row)+'\n');
};
async function native(route,request){
 const result=await transport.request('pr',route,request,session);
 if(result.status==='error'||result.ok===false){log(route,{code:result.code});throw Error(result.code||'HOST_ERROR')}
 return result;
}
async function mcp(tool,args){
 const reply=await client.callTool({name:'adobe_'+tool,arguments:args},undefined,{timeout:160000});
 const v=JSON.parse(reply.content[0].text);
 if(reply.isError){log('error',{tool,action:args.action,code:v.code,stage:v.stage,problem:v.problem});throw Error(v.code||'MCP_FAILED')}
 return v;
}
async function main(){
 assert.equal(policy.scratch,scratch);assert.equal(fs.realpathSync(scratch),scratch);
 const status=await transport.state('pr');
 if(!status.connected||!status.uxpReady)throw Error('PREMIERE_AND_UXP_REQUIRED');
 session=status.sessionId;
 const current=await native('/project',{action:'status'});
 if(current.projectPath||current.unsavedDocument)throw Error('EXISTING_PROJECT');
 dir=fs.mkdtempSync(path.join(scratch,'vertical-'));fixture=path.basename(dir);
 projectPath=path.join(dir,'Vertical.prproj');
 const conf=JSON.parse(fs.readFileSync(path.join(box,'Tools','tools.json'),'utf8').replace(/^\uFEFF/,''));
 const ffmpeg=path.resolve(box,conf.ffmpeg);
 function generate(file,args){
  const out=path.join(dir,file);
  execFileSync(ffmpeg,['-nostdin','-n','-loglevel','error','-filter_threads','2',...args,'-threads','3',out],{windowsHide:true,timeout:90000});
  return out;
 }
 log('fixture',{dir,host:status.appVersion,uxp:status.uxpReady});
 const source=generate('SK-60.mp4',['-f','lavfi','-i','testsrc2=size=1080x1920:rate=60:duration=4',
  '-f','lavfi','-i','sine=f=440:r=48000:d=4','-c:v','libx264','-preset','ultrafast','-crf','26','-pix_fmt','yuv420p','-c:a','aac','-ac','2']);
 const mono=generate('mono.wav',['-f','lavfi','-i','sine=f=880:r=48000:d=4','-c:a','pcm_s16le','-ac','1']);
 const stereo=generate('stereo.wav',['-f','lavfi','-i','anullsrc=r=48000:cl=stereo','-t','4','-c:a','pcm_s16le']);
 const silent=generate('silent.mp4',['-f','lavfi','-i','color=c=navy:s=320x180:r=30:d=3','-c:v','libx264','-pix_fmt','yuv420p']);
 const still=generate('still.png',['-f','lavfi','-i','color=c=gold:s=256x144:r=1:d=1','-frames:v','1']);
 const sources=[source,mono,stereo,silent,still];
 client=new Client({name:'sk-vertical',version:'1.0.0'});
 const env=Object.fromEntries(['APPDATA','LOCALAPPDATA','SystemRoot','ProgramFiles','USERPROFILE','TEMP','TMP','Path'].filter(k=>process.env[k]).map(k=>[k,process.env[k]]));
 await client.connect(new StdioClientTransport({command:process.execPath,args:[path.join(box,'The bridge/Mcp/server.cjs')],env}));
 const list=await client.listTools();
 assert.equal(list.tools.length,4);
 const s=(await mcp('state',{app:'pr'})).hosts[0];
 assert.equal(s.sessionId,session);
 const target={projectPath,sessionId:session};
 const op=name=>fixture+'-'+name;
 async function action(name,input,label){
  const r=await mcp('execute',{operationId:op(label),action:name,input,target,return:'details'});
  log(label,{status:r.status,action:name,verified:r.last?.verified});
  return r.result;
 }
 const me=await mcp('execute',{action:'me.queue.capabilities',input:{},return:'details'});
 log('adapter',{me:me.result?.integration,bridgeTalk:me.result?.bridgeTalk,encoderTarget:me.result?.encoderTarget,canStartShared:me.result?.queueStartSupported});
 const project=await action('pr.project.create',{},'create');
 assert.equal(project.sequenceCount,0);assert.equal(project.activeSequenceId,null);
 target.documentId=project.documentId;
 target.expectedRevision=(await action('pr.project.tree',{},'tree')).revision;
 const bin=await action('pr.project.create-bin',{name:'SK Media'},'bin');
 target.expectedRevision=(await action('pr.project.tree',{},'read-bin')).revision;
 const imported=await action('pr.project.import-media',{sources,binId:bin.item.id},'import');
 assert.equal(imported.items.length,sources.length);
 delete target.expectedRevision;
 const sequence=await action('pr.sequence.create-empty',{name:'SK Vertical',binId:bin.item.id,sourcePath:source,expectedSettings:{width:1080,height:1920,timebase:'4233600000'}},'sequence');
 target.sequenceId=sequence.sequence.sequenceId;
 atomic(path.join(dir,'fixture.json'),{projectPath,sequenceId:target.sequenceId,sources});
 const timeline=await action('pr.timeline.inspect',{},'empty-timeline');
 assert.equal(timeline.totalItems,0);
 await action('pr.timeline.place',{revision:timeline.revision,kind:'media',sourcePath:source,in:0,start:0,duration:3,videoTrack:0,audioTrack:0},'place');
 const before=await action('pr.timeline.inspect',{},'before');
 assert.equal(before.items.filter(v=>v.type==='video').length,1);
 assert.equal(before.items.filter(v=>v.type==='audio').length,1);
 atomic(path.join(dir,'timeline-initial.json'),before);
 const video=before.items.find(v=>v.type==='video');
 await action('pr.history.create',{},'checkpoint');
 const marker=await action('pr.markers.add',{name:'Intro',startTicks:'127008000000'},'intro');
 assert.equal(marker.startTicks,'127008000000');
 const plan={operationId:op('frame'),target,steps:[
  {id:'intro',action:'pr.markers.findOne',input:{scope:'sequence',name:'Intro'}},
  {id:'picture',action:'pr.frames.preview',input:{width:360,height:640,timeTicks:{fromStep:'intro',field:'startTicks'}}}
 ]};
 const preview=await mcp('execute',{...plan,phase:'preview'});
 assert.equal(preview.last.dispatched,false);
 const applied=await mcp('execute',plan);
 assert.equal(applied.last.decoded,1);
 assert.ok(fs.statSync(applied.last.outputPath).size>100);
 const viaCli=await invoke('operations',{id:plan.operationId,action:'status'});
 assert.equal(viaCli.count,2);
 log('marker-frame',{decoded:applied.last.decoded,outputPath:applied.last.outputPath,cliSteps:viaCli.count});
 const split={nodeId:video.nodeId,ticks:'254016000000'};
 const razor=await action('pr.linked.preview',split,'razor-preview');
 const request={operationId:op('razor'),action:'pr.linked.cut',input:{...split,previewRevision:razor.previewRevision},target};
 const cut=await mcp('execute',request);
 assert.equal(cut.last.verified,true);
 const duplicate=await invoke('execute',request);
 assert.equal(duplicate.replayed,true);
 log('one-cut',{verified:true,method:razor.adapter,replayed:duplicate.replayed});
 const after=await action('pr.timeline.inspect',{},'after');
 assert.equal(after.totalItems,4);atomic(path.join(dir,'timeline-after.json'),after);
 const file=snapshot(projectPath);
 const close=async()=>{const result=await native('/project',{action:'close',projectPath,documentId:target.documentId});assert.equal(result.closed,true)};
 await close();await delay(500);
 const opened=await native('/project',{action:'open',projectPath});target.documentId=opened.documentId;
 const reopened=await action('pr.timeline.inspect',{},'reopened');
 assert.equal(reopened.totalItems,4);
 for(const type of ['video','audio']){
  const clips=reopened.items.filter(v=>v.type===type).sort((a,b)=>a.start-b.start);
  assert.equal(clips.length,2);
  assert.equal(clips[0].endTicks,split.ticks);assert.equal(clips[1].startTicks,split.ticks);
 }
 const mark=await action('pr.markers.findOne',{name:'Intro'},'marker-after');
 assert.equal(mark.startTicks,marker.startTicks);
 log('reopened',{sha256:file.sha256,items:reopened.totalItems,cutTicks:split.ticks,markerTicks:mark.startTicks});
 await close();log('complete');
}
main().catch(e=>{log('failed',{message:e.message,where:e.stack?.split('\n').slice(1,3)});process.exitCode=1})
 .finally(async()=>{if(client)await client.close();transport.close()});
