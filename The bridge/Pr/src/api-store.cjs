'use strict';const fs=require('fs'),path=require('path');
function name(s){if(typeof s!=='string'||!/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(s))throw Error('Use a name with English letters, numbers, dash or underscore');return s;}
const {execFileSync}=require('child_process'),crypto=require('crypto');
function fileFor(root,n){return path.join(root,'Tools','APIs',name(n)+'.json');}
function vault(id){
 if(!/^[a-f0-9]{40}$/.test(id)||!process.env.LOCALAPPDATA)throw Error('Invalid DPAPI reference');
 return path.join(process.env.LOCALAPPDATA,'EditWithAI','secrets',id+'.bin');
}
function transform(mode,bytes){
 try{
  const executable=path.join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe');
  const output=execFileSync(executable,['-NoProfile','-NonInteractive','-ExecutionPolicy','RemoteSigned','-File',path.join(__dirname,'protect.ps1'),'-Mode',mode],
   {windowsHide:true,timeout:15000,input:bytes.toString('base64'),stdio:['pipe','pipe','ignore'],encoding:'ascii'});
  if(!output)throw Error();
  return Buffer.from(output,'base64');
 }catch{throw Error('DPAPI operation failed for this Windows account')}
}
function seal(p){
 name(p.name);
 if(!['gemini','other'].includes(p.provider)||typeof p.key!=='string'||!p.key.trim()||p.key.length>4096||/[\r\n]/.test(p.key))throw Error('Invalid API entry');
 const secretId=crypto.randomBytes(20).toString('hex'),file=vault(secretId);
 fs.mkdirSync(path.dirname(file),{recursive:true});
 const bytes=Buffer.from(p.key.trim(),'utf8');
 try{
  fs.writeFileSync(file,transform('seal',bytes),{flag:'wx',mode:0o600});
  if(!transform('open',fs.readFileSync(file)).equals(bytes))throw Error('DPAPI verification failed');
 }finally{bytes.fill(0)}
 return {schemaVersion:2,name:p.name,provider:p.provider,secretId};
}
function save(root,p){
 const file=fileFor(root,p.name);
 fs.mkdirSync(path.dirname(file),{recursive:true});
 if(fs.existsSync(file))throw Object.assign(Error('Already exists'),{code:'EEXIST'});
 const ref=seal(p);
 fs.writeFileSync(file,JSON.stringify(ref,null,2),{flag:'wx',mode:0o600});
 return {name:ref.name,provider:ref.provider};
}
function list(root){const dir=path.join(root,'Tools','APIs');if(!fs.existsSync(dir))return [];return fs.readdirSync(dir).filter(x=>/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}\.json$/.test(x)).map(x=>({name:x.slice(0,-5)}));}
function load(root,n){
 const file=fileFor(root,n);
 if(!fs.lstatSync(file).isFile()) throw Error('Invalid record');
 const v=JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,''));
 if(v.name!==n)throw Error('Invalid API record');
 if(v.schemaVersion===2)return {...v,key:transform('open',fs.readFileSync(vault(v.secretId))).toString('utf8')};
 if(typeof v.key!=='string'||!v.key)throw Error('Invalid legacy record');
 return v;
}
function upgrade(root,n){
 const p=load(root,n);
 if(p.schemaVersion===2)return;
 const ref=seal(p),file=fileFor(root,n);
 require('./store.cjs').atomic(file,ref);
}
module.exports={save,list,load,upgrade};
