'use strict';
const fs = require('node:fs'), path = require('node:path');
const {execFileSync} = require('node:child_process');
function numeric(version) {
  if (!/^\d+\.\d+(?:\.\d+){0,2}(?:x\d+)?$/.test(version)) return [0,0,0,0];
  return version.split(/[.x]/).map(Number);
}
function compare(a,b) {
  const x=numeric(a), y=numeric(b);
  for(let i=0;i<4;i++) if ((x[i]||0)!==(y[i]||0)) return (x[i]||0)-(y[i]||0);
  return 0;
}
function discover(){
  const data=execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-ExecutionPolicy','RemoteSigned','-File',path.join(__dirname,'discover.ps1')],
    {encoding:'utf8',windowsHide:true,timeout:25000,stdio:['ignore','pipe','pipe']});
  return JSON.parse(data.replace(/^\uFEFF/,'')).map(item=>{
    const renderer=path.join(path.dirname(item.path),'aerender.exe');
    if(item.app==='ae' && fs.existsSync(renderer)) item.aerender=renderer;
    return {...item,eligible:stable(item)};
  });
}
function stable(item) {
  return compare(item.version,'26.5')>=0 && !item.prerelease &&
    !/beta|preview|pre[- ]?release/i.test([item.path,item.raw,item.product].join(' ')) &&
    /Adobe/i.test(item.company||'') && ({pr:/Premiere/i,ae:/After Effects/i,me:/Media Encoder/i})[item.app]?.test(item.product);
}
function select(all,app,year){
  const group=all.filter(i=>i.app===app), editors=[];
  for(const item of group) {
    if(item.unidentified) throw Error('EDITOR_UNIDENTIFIED');
    for(const s of item.sessions||[]) {
      if(!s.roleKnown && item.app==='ae') throw Error('EDITOR_ROLE_UNKNOWN');
      if(!s.helper) editors.push({...item,pid:s.pid,started:s.started});
    }
  }
  if(editors.length>1) throw Error('MULTIPLE_EDITORS');
  const valid=item=>stable(item)&&(!year||numeric(item.version)[0]===Number(year)%2000);
  if(editors.length&&!valid(editors[0])) throw Error('INCOMPATIBLE_RUNNING_EDITOR');
  const newest=group.filter(valid).sort((a,b)=>compare(b.version,a.version))[0];
  // Never start a second editor or silently attach to an older installation.
  // A developer may pin a supported major for an isolated compatibility test.
  if(editors.length&&newest&&compare(editors[0].version,newest.version)<0)
    throw Error('OLDER_EDITOR_RUNNING');
  const chosen=editors[0]||newest;
  if(!chosen) throw Error('NO_SUPPORTED_HOST');
  return chosen;
}
module.exports={discover,numeric,compare,select,stable};
if(require.main===module){
  const args=process.argv.slice(2), get=k=>args.includes(k)?args[args.indexOf(k)+1]:undefined;
  try{
    const app=get('--app'),rows=discover().filter(r=>!app||r.app===app);
    console.log(JSON.stringify(args.includes('--select')?select(rows,app,get('--version')):rows));
  }catch(error){console.error(JSON.stringify({code:/^[A-Z_]+$/.test(error.message)?error.message:'DISCOVERY_FAILED'}));process.exitCode=1;}
}
