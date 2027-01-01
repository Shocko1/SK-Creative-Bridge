'use strict';
const fs=require('fs'),path=require('path'),cp=require('child_process');
function validateOwner(v,app,adapterId,version){
 if(!v||v.app!==app||v.adapterId!==adapterId||!Number.isSafeInteger(v.pid)||v.pid<=0||
    !Number.isSafeInteger(v.startedAtMs)||v.startedAtMs<=0||!Number.isSafeInteger(v.adapterStartedAtMs)||
    v.adapterStartedAtMs<v.startedAtMs||!Number.isSafeInteger(v.windowsSession)||
    !/^\d+\.\d+(?:\.\d+){0,2}$/.test(v.build||'')||
    typeof v.adapterPath!=='string'||typeof v.exePath!=='string'||
    !path.win32.isAbsolute(v.exePath)||!path.win32.isAbsolute(v.adapterPath)||
    path.win32.basename(v.exePath).toLowerCase()!==({pr:'adobe premiere pro.exe',ae:'afterfx.exe'})[app]||
    path.win32.basename(v.adapterPath).toLowerCase()!=='cephtmlengine.exe'||
    !v.adapterPath.toLowerCase().startsWith(path.win32.dirname(v.exePath).toLowerCase()+'\\'))
   throw Error('EDITOR_IDENTITY_MISMATCH');
 if(version){
  const expected=String(version).replace(/x/g,'.');
  if(expected!==v.build&&!v.build.startsWith(expected+'.'))throw Error('EDITOR_VERSION_MISMATCH');
 }
 return v;
}
function link(app,action,session){
 if(!['pr','ae'].includes(app)||!['publish','release'].includes(action)||session?.pid!==process.pid)
  return Promise.reject(Error('INVALID_SESSION_OPERATION'));
 const shell=path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
 const script=path.join(__dirname,'editor-owner.ps1');
 if(!fs.existsSync(script))return Promise.reject(Error('OWNER_HELPER_MISSING'));
 return new Promise((resolve,reject)=>{
  const proc=cp.execFile(shell,['-NoProfile','-NonInteractive','-ExecutionPolicy','RemoteSigned','-File',script,
   '-App',app,'-Action',action,'-AdapterId',String(process.pid)],
   {timeout:18000,windowsHide:true,encoding:'utf8',maxBuffer:8192},(error,stdout)=>{
    try{
     if(error)throw Error('SESSION_REGISTRATION_UNAVAILABLE');
     const r=JSON.parse(stdout.replace(/^\uFEFF/,''));
     if(!r.ok)throw Error(/^[A-Z_]+$/.test(r.code)?r.code:'SESSION_REGISTRATION_FAILED');
     if(action==='publish')validateOwner(r.owner,app,process.pid,session.appVersion);
     resolve(r);
    }catch(e){reject(Error(/^[A-Z_]+$/.test(e.message)?e.message:'SESSION_REGISTRATION_UNAVAILABLE'))}
   });
  proc.stdin.on('error',()=>{});
  const {owner,...payload}=session;
  proc.stdin.end(JSON.stringify(payload));
 });
}
module.exports={link,validateOwner};
