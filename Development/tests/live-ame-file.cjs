'use strict';
// One opt-in disposable export. No host mutation is attempted on import or --help.
// https://ame-scripting.docsforadobe.dev/reference/ (Exporter and EncoderWrapper)
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {spawn,execFileSync}=require('node:child_process'),{once}=require('node:events');
const {setTimeout:delay}=require('node:timers/promises');
const {target,documents,consolePath}=require('./live-ame-console.cjs');
const jobs=require('../../The bridge/shared/workspace.cjs');
const discovery=require('../../The bridge/shared/adobe-discovery.cjs');
const proof=require('../../The bridge/Me/queue-proof.cjs');
const {fingerprint}=require('../../The bridge/Me/presets.cjs');
const {checkMedia,sha}=require('../../The bridge/Me/delivery.cjs');
const {probeFile}=require('../../The bridge/Pr/src/media.cjs');
const presetSha256='8e146441a78703d87cae8ef02f874fd7e1313a07d51257da6703961dca13893c';
const check=(ok,code)=>{if(!ok)throw Error(code)};
const emit=row=>console.log(JSON.stringify(row));
// Use a discovered install and keep the stock preset fingerprint requirement.
function fixturePreset(rows,verify=fingerprint){
 for(const host of rows){
  if(!host.eligible||!['pr','me'].includes(host.app)||!path.isAbsolute(host.path))continue;
  const presetPath=path.join(path.dirname(host.path),'MediaIO/systempresets/4E49434B_48323634/00 - Match Source - High bitrate.epr');
  try{if(verify({presetPath,presetSha256})===presetSha256)return presetPath;}catch{}
 }
 throw Error('VERIFIED_MATCH_SOURCE_PRESET_REQUIRED');
}
function destination(p){
 consolePath(p);
 check(/^[a-z]:[\\/][a-z0-9._/\\-]+$/i.test(p)&&!p.slice(3).split(/[\\/]/).some(s=>!s||s.endsWith('.'))&&
  p.length<=170,'REQUIRE_NEW_ABSOLUTE_FIXTURE_DIRECTORY');
 return path.win32.normalize(p);
}
function fixture(p){
 if(p===undefined){
  const temp=jobs.physical(consolePath(path.resolve(os.tmpdir())));
  return fs.mkdtempSync(path.join(temp,'sk-ame-file-'));
 }
 const dir=destination(p),parent=jobs.physical(path.dirname(dir));
 const temp=path.resolve(os.tmpdir());
 check((!jobs.protectedRoot(dir)||jobs.within(temp,dir))&&!fs.existsSync(jobs.safe(parent,path.basename(dir))),
  'REQUIRE_NEW_PRIVATE_DIRECTORY');
 fs.mkdirSync(dir);
 return jobs.physical(dir);
}
function assertOwner(rows,host,pid,jsx,previous){
 const [p]=rows;
 const expected='"'+host.path+'" --console es.processFile '+jsx;
 check(rows.length===1&&p.pid===pid&&p.path===host.path&&p.args===expected&&Number.isSafeInteger(p.started)&&
  p.started>0&&(previous===undefined||previous===p.started),'AME_PROCESS_OR_STARTUP_ARGS_CHANGED');
 return p.started;
}
function assertLive(rows,host,pid,started){
 const chosen=discovery.select(rows,'me');
 const encoders=rows.filter(row=>row.app==='me');
 const sessions=encoders.flatMap(row=>row.sessions||[]);
 check(chosen.pid===pid&&chosen.path===host.path&&chosen.version===host.version&&chosen.eligible&&
  encoders.every(row=>row.processCheck&&!row.unidentified)&&sessions.length===1&&sessions[0].roleKnown&&
  !sessions[0].helper&&sessions[0].startedAtMs===started,'AME_LIVE_DISCOVERY_CHANGED');
}
function owner(host,pid,jsx,previous){
 const ps=path.join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe');
 const command=[
  '$ErrorActionPreference="Stop"',
  '[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)',
  '$items=@(Get-CimInstance Win32_Process -Filter "Name=\'Adobe Media Encoder.exe\'" | ForEach-Object {',
  '[pscustomobject]@{path=$_.ExecutablePath;pid=$_.ProcessId;args=$_.CommandLine;started=([DateTimeOffset]$_.CreationDate.ToUniversalTime()).ToUnixTimeMilliseconds()}})',
  'ConvertTo-Json -InputObject $items -Compress'
 ].join('\n');
 return assertOwner(JSON.parse(execFileSync(ps,['-NoProfile','-NonInteractive','-Command',command],
  {windowsHide:true,timeout:10000,encoding:'utf8'})),host,pid,jsx,previous);
}
function quiet(supervised){
 const script='import sys;sys.path.insert(0,sys.argv[1]);import quiet_launch as q;print(q.ready_for_change(limit=15,gap_ms=5500) or "clear")';
 const value=execFileSync(path.join(jobs.toolbox,'Tools/In use/Python/python.exe'),
  ['-I','-B','-c',script,path.join(jobs.toolbox,'The bridge/shared')],{windowsHide:true,timeout:22000,encoding:'utf8'}).trim();
 if(supervised&&['DESKTOP_IN_USE','DESKTOP_FULLSCREEN_OR_PRESENTING'].includes(value)){
  emit({event:'supervised',reason:value});return;
 }
 check(value==='clear',value||'DESKTOP_UNVERIFIED');
}
// ES3 only. The exporter listeners precede exportItem. Only the returned wrapper
// can prove completion. Keep Adobe's raw event fields for the observed sequence.
function encoder(input,output,preset,receipt,permit,nonce,expires){
 var root=$.global,key='skFile_'+nonce,api,wrapper,started=false,done=false;
 function write(name,a,b,c){
  var f=new File(receipt),row=[nonce,name],i;
  for(i=1;i<arguments.length;i++)row.push(encodeURIComponent(String(arguments[i])));
  f.encoding='UTF-8';
  if(!f.open(f.exists?'a':'w'))throw Error('RECEIPT_OPEN_FAILED');
  try{if(!f.writeln(row.join('|')))throw Error('RECEIPT_WRITE_FAILED');}finally{f.close();}
 }
 function detach(){
  if(done)return;
  done=true;
  try{api.removeEventListener('onEncodeComplete',complete,false);}catch(ignore1){}
  try{api.removeEventListener('onError',failed,false);}catch(ignore2){}
  try{delete root[key];}catch(ignore3){}
 }
 function active(){
  if(done||!started)return false;
  if(new Date().getTime()>expires+90000){detach();return false;}
  return true;
 }
 function complete(e){if(active())write('onEncodeComplete',e.encodeCompleteStatus,e.encodeCompleteTime);}
 function failed(e){if(active()){write('onError',e.result);detach();}}
 function finished(e){
  if(!active())return;
  var files=wrapper.outputFiles;
  write('onEncodeFinished',e.result,files?files.length:0,files&&files.length?files[0]:'');
  detach();
 }
 try{
  if(root[key]||new File(receipt).exists)return;
  var h=app.getEncoderHost(),dir=new Folder(output),go=new File(permit),i,src=new File(input),profile=new File(preset);
  function idle(){return String(h.getBatchEncoderStatus())==='stopped'&&String(h.isBatchRunning())==='false';}
  function nativePath(item,expected){
   var value=String(item.fsName);
   if(value.toLowerCase()!==expected.replace(/\//g,'\\').toLowerCase())throw Error('AME_NATIVE_PATH_CHANGED');
   return value;
  }
  if(!idle()||String(app.buildNumber)!=='6')throw Error('AME_NOT_IDLE_OR_WRONG_BUILD');
  api=app.getExporter();
  if(!api||typeof api.exportItem!=='function'||!app.getFrontend())throw Error('AME_EXPORTER_UNAVAILABLE');
  write('ready',app.buildNumber,h.getBatchEncoderStatus(),h.isBatchRunning());
  for(i=0;i<400&&!go.exists&&new Date().getTime()<expires;i++)app.wait(100);
  if(!go.exists||!go.open('r'))throw Error('NO_PERMIT');
  var ok=go.read()===nonce;
  go.close();
  if(!ok||!src.exists||!profile.exists||!dir.exists||dir.getFiles().length!==0)throw Error('FIXTURE_CHANGED');
  input=nativePath(src,input);
  output=nativePath(dir,output);
  preset=nativePath(profile,preset);
  var info=api.getSourceMediaInfo(input);
  write('source',info&&info.width,info&&info.height,info&&info.frameRate);
  if(!info||Number(info.width)!==640||Number(info.height)!==360)throw Error('AME_SOURCE_NOT_READY');
  api.addEventListener('onEncodeComplete',complete,false);
  api.addEventListener('onError',failed,false);
  if(!idle()||dir.getFiles().length!==0||new Date().getTime()>=expires)throw Error('AME_BUSY_OR_EXPIRED');
  write('submit',input,output,preset);
  started=true;
  wrapper=api.exportItem(input,output,preset,false,false);
  if(!wrapper)throw Error('AME_NO_WRAPPER');
  if(done)throw Error('AME_EXPORT_FAILED');
  root[key]=wrapper;
  wrapper.addEventListener('onEncodeFinished',finished,false);
  write('accepted',api.encodeID);
 }catch(e){
  detach();
  write('error',e.number,e.message);
 }
}
function script(paths,nonce,expires){
 check(/^[0-9a-f]{32}$/.test(nonce)&&Number.isSafeInteger(expires),'INVALID_SCRIPT_ID');
 const args=[paths.input,paths.output,paths.presetPath,paths.receipt,paths.permit,nonce].map(p=>
  JSON.stringify(p.replace(/\\/g,'/')).replace(/[^\x20-\x7e]/g,c=>'\\u'+c.charCodeAt(0).toString(16).padStart(4,'0')));
 // Let the startup script return to AME before accessing importers/exporters.
 // Schedule the entire closure once so it doesn't depend on a retained engine.
 const body='('+encoder.toString()+')('+args.join(',')+','+expires+');';
 return 'app.scheduleTask('+JSON.stringify(body)+',3500,false);';
}
function parse(raw,nonce){
 return raw.split(/\r\n|\n|\r/).slice(0,-1).filter(Boolean).map(line=>{
  const [id,event,...fields]=line.replace(/^\uFEFF/,'').split('|').map(decodeURIComponent);
  check(id===nonce,'AME_RECEIPT_MISMATCH');
  return {event,fields};
 });
}
function result(events,paths){
 check(!events.some(x=>['error','onError'].includes(x.event)),'AME_SCRIPT_OR_EXPORT_FAILED');
 const only=name=>{
  const list=events.filter(x=>x.event===name);
  check(list.length===1,'AME_MISSING_OR_DUPLICATE_EVENT');
  return list[0];
 };
 const ready=only('ready'),info=only('source'),submit=only('submit'),accepted=only('accepted'),end=only('onEncodeFinished');
 check(ready.fields.join('|')==='6|stopped|false'&&events.indexOf(ready)<events.indexOf(info)&&
  Number(info.fields[0])===640&&Number(info.fields[1])===360&&events.indexOf(info)<events.indexOf(submit)&&
  events.indexOf(submit)<events.indexOf(accepted)&&events.indexOf(submit)<events.indexOf(end),'AME_INVALID_SEQUENCE');
 const [source,dir,preset]=submit.fields;
 const native=p=>p.replace(/\//g,'\\').toLowerCase();
 check(source.toLowerCase()===native(paths.input)&&dir.toLowerCase()===native(paths.output)&&
  preset.toLowerCase()===native(paths.presetPath),'AME_WRONG_SUBMISSION');
 const [status,count,file]=end.fields;
 check(status==='Done!'&&count==='1'&&file&&path.win32.isAbsolute(file)&&
  native(path.win32.dirname(file))===native(dir)&&
  path.win32.basename(file).toLowerCase()===path.win32.basename(source).toLowerCase(),'AME_UNVERIFIED_OUTPUT');
 return file;
}
function ffmpeg(args){
 const bin=path.join(jobs.toolbox,'Tools/In use/FFmpeg/bin/ffmpeg.exe');
 return execFileSync(bin,['-nostdin','-hide_banner','-loglevel','error','-xerror','-threads','1',...args],
  {windowsHide:true,timeout:15000,maxBuffer:2*1024*1024});
}
function marker(nonce){return parseInt(nonce.slice(0,8),16).toString(2).padStart(32,'0');}
function generate(file,nonce){
 // Give each run a visible 32-cell stripe. Check the same pattern on all decoded frames.
 const stripe=[...marker(nonce)].map((bit,i)=>'drawbox=x='+i*20+':y=0:w=20:h=60:t=fill:c='+(bit==='1'?'white':'black'));
 ffmpeg(['-n','-f','lavfi','-i','testsrc2=size=640x360:rate=30:duration=1','-f','lavfi','-i',
  'sine=frequency=720:sample_rate=48000:duration=1','-vf',stripe.join(','),'-c:v','libx264','-threads:v','1',
  '-pix_fmt','yuv420p','-preset','veryfast','-c:a','aac','-ac','2','-t','1',file]);
}
function decoded(frames,samples,nonce){
 const bits=marker(nonce),stride=32*18;
 check(frames.length===stride*30,'AME_FRAME_COUNT_MISMATCH');
 for(let f=0;f<30;f++)for(let i=0;i<32;i++){
  const v=frames[stride*f+32+i];
  check(bits[i]==='1'?v>190:v<65,'AME_VISIBLE_MARKER_MISMATCH');
 }
 check(samples.length>=46000*2&&samples.length<=52000*2,'AME_AUDIO_LENGTH_MISMATCH');
 let cycles=0;
 for(let i=4800;i<43200;i++)if(samples.readInt16LE(i*2-2)<0&&samples.readInt16LE(i*2)>=0)cycles++;
 check(Math.abs(cycles-576)<12,'AME_AUDIO_TONE_MISMATCH');
 return {frames:30,visibleMarker:bits,audioSamples:samples.length/2,toneHz:cycles/0.8};
}
async function verify(file,nonce){
 const digest=await sha(file),data=await probeFile(jobs.toolbox,file);
 const media=checkMedia(data,{fps:30,duration:1},{width:640,height:360,fps:30,videoStreams:1,audioStreams:1,videoCodec:'h264',audioCodec:'aac'});
 const args=['-err_detect','explode','-i',file];
 const frames=ffmpeg([...args,'-map','0:v:0','-vf','scale=32:18:flags=area','-pix_fmt','gray','-fps_mode','passthrough','-f','rawvideo','-']);
 const samples=ffmpeg([...args,'-map','0:a:0','-ac','1','-ar','48000','-f','s16le','-']);
 const details=decoded(frames,samples,nonce);
 check(await sha(file)===digest,'AME_OUTPUT_CHANGED');
 return {...media,...details,sha256:digest};
}
async function run(directory,supervised){
 check(process.platform==='win32','WINDOWS_REQUIRED');
 const docs=documents(),rows=discovery.discover(),host=target(rows),before=proof.verify(host.version,docs);
 const presetPath=fixturePreset(rows);
 fingerprint({presetPath,presetSha256});
 const dir=fixture(directory),nonce=crypto.randomBytes(16).toString('hex');
 const paths={presetPath,input:jobs.safe(dir,'sample-'+nonce+'.mp4'),output:jobs.safe(dir,'out'),
  permit:jobs.safe(dir,'permit.txt'),receipt:jobs.safe(dir,'events.txt'),jsx:jobs.safe(dir,'submit.jsx')};
 emit({event:'fixture',dir,build:host.version,...paths,presetSha256});
 fs.mkdirSync(paths.output);
 generate(paths.input,nonce);
 const sourceSha256=await sha(paths.input);
 quiet(supervised);
 const next=target(discovery.discover());
 check(jobs.equal(host.path,next.path),'AME_INSTALL_CHANGED');
 const expires=Date.now()+90000,body=script(paths,nonce,expires);
 fs.writeFileSync(paths.jsx,body,{flag:'wx',encoding:'ascii'});
 async function unchanged(){
  check(proof.verify(host.version,docs)===before,'SAVED_QUEUE_CHANGED');
  fingerprint({presetPath,presetSha256});
  check(await sha(jobs.safe(dir,path.basename(paths.input)))===sourceSha256&&
   fs.readFileSync(jobs.safe(dir,'submit.jsx'),'ascii')===body,'FIXTURE_CHANGED');
 }
 await unchanged();
 const args=['--console','es.processFile',paths.jsx];
 const child=spawn(host.path,args,{shell:false,windowsHide:true,detached:true,stdio:'ignore',cwd:path.dirname(host.path)});
 await once(child,'spawn');
 child.unref();
 const pid=child.pid;
 emit({event:'launched',pid,args,sourceSha256,seconds:90});
 let started,permitted=false,events=[],media,file;
 try{
  for(let i=0;i<360&&Date.now()<expires;i++){
   await delay(250);
   check(child.exitCode===null,'AME_PROCESS_EXITED');
   const receipt=jobs.safe(dir,'events.txt');
   if(!fs.existsSync(receipt))continue;
   const st=fs.lstatSync(receipt);
   check(st.isFile()&&st.size<=65536&&st.nlink===1,'INVALID_AME_RECEIPT');
   let raw;
   try{raw=fs.readFileSync(receipt,'utf8');}catch(e){if(['EBUSY','EACCES'].includes(e.code))continue;throw e;}
   const rows=parse(raw,nonce);
   if(!rows.length)continue;
   for(const row of rows.slice(events.length))emit(row);
   events=rows;
   check(!events.some(r=>['onError','error'].includes(r.event)),'AME_SCRIPT_OR_EXPORT_FAILED');
   if(!permitted){
    check(rows.length===1&&rows[0].event==='ready'&&rows[0].fields.join('|')==='6|stopped|false','AME_NOT_IDLE');
    const live=discovery.discover();
    started=owner(host,pid,paths.jsx);
    assertLive(live,host,pid,started);
    await unchanged();
    check(Date.now()<expires&&fs.readdirSync(jobs.physical(paths.output)).length===0,'AME_EXPIRED_OR_DIR_CHANGED');
    fs.writeFileSync(jobs.safe(dir,'permit.txt'),nonce,{flag:'wx',encoding:'ascii'});
    permitted=true;
   }
   if(events.some(r=>r.event==='onEncodeFinished')&&events.some(r=>r.event==='accepted')){
    file=result(events,paths);
    const out=jobs.safe(paths.output,path.basename(file));
    check(fs.readdirSync(paths.output).length===1&&fs.lstatSync(out).nlink===1,'AME_OUTPUT_COUNT_MISMATCH');
    media=await verify(out,nonce);
    check(media.sha256!==sourceSha256,'AME_NO_TRANSCODE');
    break;
   }
  }
  check(media,'AME_INCONCLUSIVE_DO_NOT_RESUBMIT');
 }finally{
  await unchanged();
  owner(host,pid,paths.jsx,started);
 }
 return {status:'success',pid,build:host.version,dir,events,file,sourceSha256,presetSha256,media,
  savedQueueEmpty:true,startupArgsVerified:true,queueControlsUsed:false};
}
if(require.main===module){
 const [flag,dir]=process.argv.slice(2);
 if(!['--run','--supervised'].includes(flag)||process.argv.length>4){
  console.log('node Development/tests/live-ame-file.cjs --run [absolute-new-directory-without-spaces]. Use --supervised instead of --run only with explicit permission to interrupt active use\nRequires a closed AME 27.0.1.6 and an empty saved queue. Uses a new sk-ame-file- directory under TEMP by default. Leaves AME and evidence in place. After an uncertain result, inspect the first receipt before any further submission.');
  if(flag!=='--help')process.exitCode=2;
 }else run(dir,flag==='--supervised').then(emit).catch(e=>{
  emit({status:'error',code:/^[A-Z0-9_]+$/.test(e.message)?e.message:e.code||'AME_FILE_CHECK_FAILED',
   details:e.details,automaticRetry:false});
  process.exitCode=1;
 });
}
module.exports={fixturePreset,destination,assertOwner,assertLive,script,parse,result,decoded,marker};
