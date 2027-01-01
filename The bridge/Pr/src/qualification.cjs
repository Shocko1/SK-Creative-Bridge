'use strict';
// Scope a developer qualification to one new, disposable project, owner,
// adapter generation and build. There is no client request field for this.
const fs=require('fs'),path=require('path');
const {hash}=require('./store.cjs');
function receipt(server,project,now=Date.now()){
 try{
  const s=server?.session,editor=s?.owner;
  if(!server?.store?.useJobPaths||!editor||typeof project!=='string'||!path.isAbsolute(project))return null;
  const root=fs.realpathSync(server.store.root);
  const scratch=path.join(root,'One time use things'),dir=path.dirname(project);
  if(path.dirname(dir)!==scratch||!/^build-check-[a-f0-9]{24}$/.test(path.basename(dir))||
     project!==path.join(dir,'Qualification.prproj')||fs.realpathSync(dir)!==dir||fs.lstatSync(dir).isSymbolicLink())return null;
  const file=path.join(path.dirname(server.sessionFile),'qualify-'+path.basename(dir)+'.json');
  const st=fs.lstatSync(file);
  if(!st.isFile()||st.size>1300||fs.realpathSync(file)!==file||
     Math.abs(now-st.mtimeMs)>900000||fs.existsSync(project)&&
      (!fs.lstatSync(project).isFile()||fs.realpathSync(project)!==project||fs.lstatSync(project).nlink!==1))return null;
  const t=JSON.parse(fs.readFileSync(file,'utf8'));
  if(!Number.isSafeInteger(t.issued)||t.issued>now+1500||now-t.issued>900000||t.project!==project||
     t.session!==hash([server.token,s.port]).slice(0,24)||t.adapter!==process.pid||
     t.pid!==editor.pid||t.build!==editor.build||!/^\d+\.\d+\.\d+\.\d+$/.test(t.build))return null;
  return {build:t.build,file:project,until:t.issued+900000,compareHome:t.compareHome===true};
 }catch{return null}
}
module.exports={receipt};
