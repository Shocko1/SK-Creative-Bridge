'use strict';
const fs=require('node:fs'),path=require('node:path'),{user}=require('./transport.cjs');
const {atomic,read}=require('../Pr/src/store.cjs');
const root=path.resolve(__dirname,'../..'), scratch=path.join(root,'One time use things');
const file=path.join(user,'access.json');
function inside(base,child){
  const r=path.relative(base,child);
  return !path.isAbsolute(r)&&r!=='..'&&!r.startsWith('..'+path.sep);
}
function canonical(p,create=false){
  if(typeof p!=='string'||!path.isAbsolute(p)||/^[\\/]{2}/.test(p)||/[\x00-\x1f]|[:*?"<>|]/.test(p.slice(2))||
    p.split(/[\\/]/).some(s=>/[. ]$/.test(s)||/^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(s)))throw Error('UNSAFE_PATH');
  if(fs.existsSync(p))return fs.realpathSync.native(p);
  if(create)return path.join(fs.realpathSync.native(path.dirname(p)),path.basename(p));
  throw Error('MISSING_INPUT');
}
function grants(){
  const cfg=read(file)||{roots:[]};
  const result=cfg.roots.slice();
  if(fs.existsSync(scratch)&&!fs.lstatSync(scratch).isSymbolicLink())result.push({dir:canonical(scratch),permissions:['read','edit','export']});
  return result;
}
function allowed(p,access,create=false){
  const actual=canonical(p,create);
  if(!grants().some(g=>g.permissions.includes(access)&&inside(g.dir,actual)))throw Error('PROJECT_SCOPE_REQUIRED');
  return actual;
}
function grant(directory,permissions,remove=false){
  const dir=canonical(directory);
  if(!fs.statSync(dir).isDirectory()||dir===path.parse(dir).root)throw Error('INVALID_PROJECT_ROOT');
  const library=read(path.join(root,'Tools','tools.json'))?.sharedToolsRoot;
  for(const p of [root,user,library,process.env.WINDIR,process.env.ProgramFiles,process.env.APPDATA,process.env.LOCALAPPDATA].filter(Boolean)){
    if(!remove&&(inside(p,dir)||inside(dir,p)))throw Error('PROTECTED_ROOT');
  }
  if(!remove&&(!permissions.length||permissions.some(p=>!['read','edit','export'].includes(p))))throw Error('INVALID_PERMISSIONS');
  const roots=(read(file)?.roots||[]).filter(g=>path.relative(g.dir,dir)!=='');
  if(!remove)roots.push({dir,permissions:[...new Set(['read',...permissions])]});
  atomic(file,{schemaVersion:1,roots});
  return {status:'success',dir,removed:remove};
}
function authorize(def,t,input,{plannedSource=false}={}){
  const copy={...input};
  if(!['none','local','launch'].includes(def.scope)){
    t.projectPath=allowed(t.projectPath,def.access,def.verb==='create'&&def.route==='/project');
    const aeMedia=['me.export.transcode','me.export.composition','me.export.status'].includes(def.action)&&/^AE-COMP-[1-9][0-9]*$/.test(t.sequenceId||'');
    const afterEffects=def.app==='ae'||def.action==='local.media.pack-frames'||aeMedia;
    if(!(afterEffects?/\.aep$/i:/\.prproj$/i).test(t.projectPath))throw Error('INVALID_PROJECT_PATH');
  }
  for(const k of ['sourcePath','reviewPath','presetPath','solutionPath'])if(copy[k]) {
    if(k==='presetPath'&&/\.(?:epr|sqpreset|ffx)$/i.test(copy[k])){
      const actual=canonical(copy[k]);
      if(inside(path.join(process.env.ProgramFiles,'Adobe'),actual)){copy[k]=actual;continue;}
      const installed=require('./adobe-discovery.cjs').discover();
      if(installed.some(row=>row.eligible&&['MediaIO/systempresets','Settings/SequencePresets','Presets'].some(dir=>
        inside(path.join(path.dirname(row.path),dir),actual)))){copy[k]=actual;continue;}
    }
    copy[k]=allowed(copy[k],'read',plannedSource&&def.action==='me.export.transcode'&&k==='sourcePath');
  }
  if(copy.layers)copy.layers=copy.layers.map(layer=>layer?.sourcePath?{...layer,sourcePath:allowed(layer.sourcePath,'read')}:layer);
  if(copy.surfacesPath)copy.surfacesPath=allowed(copy.surfacesPath,'export',true);
  if(copy.sources)copy.sources=copy.sources.map(s=>allowed(s,'read'));
  if(copy.clips)copy.clips=copy.clips.map(c=>c?.sourcePath?{...c,sourcePath:allowed(c.sourcePath,'read')}:c);
  if(copy.outputRoot)copy.outputRoot=allowed(copy.outputRoot,'export');
  if(copy.outputPath)copy.outputPath=allowed(copy.outputPath,'export',true);
  if(Array.isArray(copy.frames))copy.frames=copy.frames.map(f=>({...f,outputPath:allowed(f.outputPath,'export',true)}));
  return copy;
}
module.exports={root,scratch,allowed,grant,inside,authorize};
