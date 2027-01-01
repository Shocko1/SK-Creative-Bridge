'use strict';
// The helper can only watch one Adobe PID. It receives no command or media path.
const {spawn}=require('node:child_process'),path=require('node:path'),fs=require('node:fs');
const {createInterface}=require('node:readline');
async function guarded(app,invoke,{requireQuiet=false,expected=null,short=false,insideProject=false,root=path.resolve(__dirname,'../..'),start=spawn}={}){
 if(!['pr','ae','me'].includes(app))throw Error('INVALID_WINDOW_GUARD_HOST');
 const python=path.join(root,'Tools/In use/Python/python.exe');
 const helper=path.join(root,'The bridge/shared/quiet_boundary.py');
 const fallback=async report=>{
  if(requireQuiet)throw Error(report?.code||'QUIET_WINDOW_REQUIRED');
  const code=report?.code||'QUIET_WINDOW_REQUIRED';
  return {status:'partial',dispatched:false,code,window:{...report,code,dispatched:false}};
 };
 if(start===spawn&&(!fs.existsSync(helper)||!fs.existsSync(python)||process.platform!=='win32'))
  return fallback({status:'unverified',code:'QUIET_HELPER_UNAVAILABLE'});
 const args=['-I','-B',helper,app];
 if(expected){
  if(expected.app!==app||!Number.isSafeInteger(expected.pid)||expected.pid<=0||!Number.isSafeInteger(expected.startedAtMs)||
      expected.startedAtMs<=0||!/^\d+\.\d+(?:\.\d+){0,2}$/.test(expected.build||''))return fallback({code:'EDITOR_IDENTITY_MISMATCH'});
  args.push(String(expected.pid),expected.build,String(expected.startedAtMs));
 }
 if(short)args.push('--short');
 if(insideProject)args.push('--inside-project');
 const proc=start(python,args,{windowsHide:true,stdio:['pipe','pipe','ignore']});
 proc.stdin.on('error',()=>{});
 const lines=createInterface({input:proc.stdout,crlfDelay:Infinity});
 const failure={status:'unverified',code:'QUIET_HELPER_INCOMPLETE'};
 let ready,done,latest=failure;
 const armed=new Promise(r=>{ready=r}),closed=new Promise(r=>{done=r});
 lines.on('line',line=>{try{latest=JSON.parse(line);ready(latest)}catch{ready(failure)}});
 proc.once('error',()=>{ready(failure);done(failure)});
 proc.once('close',()=>{ready(failure);done(latest.status==='armed'?failure:latest)});
 // Only this private guard is bounded. Never terminate the host or retry an operation.
 const cap=setTimeout(()=>{if(proc.exitCode===null)proc.kill()},120000);
 cap.unref?.();
 try{
  const pre=await armed;
  if(pre.status==='armed'&&expected&&(pre.pid!==expected.pid||pre.version!==expected.build)){
   proc.stdin.end();await closed;return fallback({code:'EDITOR_IDENTITY_MISMATCH'});
  }
  if(pre.status!=='armed'){
   proc.stdin.end();await closed;
   return fallback(pre);
  }
  let result,window;
  try{result=await invoke()}
  finally{proc.stdin.end('1');window=await closed}
  return {...result,window};
 }finally{clearTimeout(cap);lines.close()}
}
function changesWindow(def){
 return def.app==='me'&&def.route==='/media-encoder'&&['enqueue','transcode','composition'].includes(def.verb)||
  def.route==='/project'&&['pr','ae'].includes(def.app)&&['open','close','create','importProject','importMedia','manageFootage','importSequence'].includes(def.verb)||
  def.app==='ae'&&(def.route==='/composition'&&['exportTemplate','probeRenderTemplates'].includes(def.verb)||def.route==='/layer'&&['stabilizeLayer','applyPreset','layerAction','cameraRig','trackCamera','trackerOverlay'].includes(def.verb))||
  def.app==='pr'&&(
   def.route==='/advanced'&&['apply','set-proxy'].includes(def.verb)||
   def.route==='/advanced'&&def.access==='edit'||def.route==='/library'&&['open-library','focus-project','save-as','create-preset','duplicate-sequence','import-sequences','extract-range','relink','attach-proxy'].includes(def.verb)||
   def.route==='/export'&&def.verb==='start'||def.route==='/captions'||def.route==='/control'&&def.verb==='apply'||
   def.route==='/sequence'&&['create-empty','activate'].includes(def.verb)||def.route==='/timeline-items'&&def.verb==='linked-razor'||
   def.route==='/batch'||def.route==='/effects'&&['add','remove','set'].includes(def.verb)||
   def.route==='/precision'&&['set-keys','duck-audio','slip-video'].includes(def.verb)||
   def.access==='edit'&&['/edit','/geometry','/transitions','/tracks','/audio-transition','/timeline-items'].includes(def.route)||
   def.route==='/place'||def.route==='/project'&&['import-comp','import-media'].includes(def.verb));
}

// An explicit save or a rendered preview may activate a progress window.
function watchStep(def){
 return changesWindow(def)||def.app==='pr'&&def.route==='/frames'||
   def.app==='ae'&&def.route==='/preview'||
   (def.app==='pr'||def.app==='ae')&&def.route==='/project'&&def.verb==='save';
}
function attachedBlock(def){
 if(def.app==='local'||def.access==='read')return false;
 if(def.scope==='launch')return false; // the caller forces strict on the attach route
 return watchStep(def)||def.app==='me'||
   (def.route==='/history'&&def.verb==='restore')||
   (def.app==='pr'&&['/batch','/library'].includes(def.route))||
   (def.app==='ae'&&def.route==='/layer'&&def.verb==='addLayers');
}
function eligible(view,pid){
 return Number.isSafeInteger(pid)&&pid>0&&view?.pid===pid&&view?.status==='success'&&view.minimized===true&&
   view.foreground===false&&view.blockingDialog===false&&view.hooksReleased===true;
}
async function attached(app,owner,{inspect,root=path.resolve(__dirname,'../..')}={}){
 if(!['pr','ae','me'].includes(app)||!owner||!Number.isSafeInteger(owner.pid)||owner.pid<=0)return false;
 try{
  if(!inspect){
   const python=path.join(root,'Tools/In use/Python/python.exe');
   const helper=path.join(root,'The bridge/shared/quiet_launch.py');
   const run=require('node:util').promisify(require('node:child_process').execFile);
   inspect=async()=>{
    const {stdout}=await run(python,['-I','-B',helper,app,'--inspect','--expected-pid',String(owner.pid)],
      {windowsHide:true,timeout:35000,encoding:'utf8'});
    return JSON.parse(stdout);
   };
  }
  const view=await inspect();
  return eligible(view,owner.pid)&&view.version===owner.build&&view.app===app;
 }catch{return false}
}

// For a write that does not need a window hook, check full-screen use once
// per short burst of steps. A new plan always gets a fresh check.
async function desktopCheck({app='pr',expectedPid=null,root=path.resolve(__dirname,'../..'),run=require('node:util').promisify(require('node:child_process').execFile)}={}){
 try{
  const python=path.join(root,'Tools/In use/Python/python.exe');
  const helper=path.join(root,'The bridge/shared/quiet_launch.py');
  const args=['-I','-B',helper,['pr','ae','me'].includes(app)?app:'pr'];
  if(Number.isSafeInteger(expectedPid)&&expectedPid>0)args.push('--expected-pid',String(expectedPid));
  args.push('--desktop-check');
  const {stdout}=await run(python,args,{windowsHide:true,timeout:5000,encoding:'utf8'});
  const check=JSON.parse(stdout);
  if(check.dispatched===false&&check.status==='clear'&&check.code===null)return null;
  if(check.status==='deferred'&&check.code==='DESKTOP_FULLSCREEN_OR_PRESENTING')return check.code;
 }catch{}
 return 'DESKTOP_UNVERIFIED';
}
module.exports={guarded,changesWindow,watchStep,attachedBlock,attached,desktopCheck};
