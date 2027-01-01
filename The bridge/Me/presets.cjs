'use strict';
const fs=require('fs'), path=require('path'), crypto=require('crypto');
const {execFile}=require('child_process');
const {promisify}=require('util');
const run=promisify(execFile);
const digest=data=>crypto.createHash('sha256').update(data).digest('hex');
function dirs(dir){
 try{return fs.readdirSync(dir,{withFileTypes:true}).filter(x=>x.isDirectory()&&!x.isSymbolicLink()).map(x=>x.name).sort();}
 catch(e){if(e.code==='ENOENT')return [];throw e;}
}
function systemRoots(rows){
 const found=new Map();
 for(const r of rows){
  if(!r.eligible||!['pr','me'].includes(r.app)||!path.isAbsolute(r.path))continue;
  const dir=path.join(path.dirname(r.path),'MediaIO','systempresets');
  found.set(dir.toLowerCase(),{source:'system',dir});
 }
 return [...found.values()];
}
async function installed(hosts){
 if(process.platform!=='win32')throw Error('WINDOWS_PRESETS_UNAVAILABLE');
 const roots=systemRoots(hosts||require('../shared/adobe-discovery.cjs').discover());
 // Windows Known Folder resolution includes a redirected Documents directory.
 const ps=path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
 const {stdout}=await run(ps,['-NoProfile','-NonInteractive','-Command',
  '[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; [Environment]::GetFolderPath("MyDocuments")'],
  {windowsHide:true,timeout:10000,encoding:'utf8'});
 const docs=stdout.trim();
 if(!path.isAbsolute(docs))throw Error('DOCUMENTS_FOLDER_UNAVAILABLE');
 const user=path.join(docs,'Adobe','Adobe Media Encoder');
 for(const version of dirs(user).filter(x=>/^\d+(\.\d+)*$/.test(x)))roots.push({source:'user',dir:path.join(user,version,'Presets')});
 const shared=path.join(process.env.APPDATA,'Adobe','Common','AME');
 for(const version of dirs(shared).filter(x=>/^\d+(\.\d+)*$/.test(x)))roots.push({source:'user',dir:path.join(shared,version,'Presets')});
 return roots;
}
function collect(dir,source,out,depth=0){
 if(depth>12||out.length>20000)throw Error('PRESET_SCAN_LIMIT');
 if(!fs.existsSync(dir)||fs.lstatSync(dir).isSymbolicLink())return;
 for(const item of fs.readdirSync(dir,{withFileTypes:true})){
  if(item.isSymbolicLink())continue;
  const file=path.join(dir,item.name);
  if(item.isDirectory())collect(file,source,out,depth+1);
  if(item.isFile()&&/\.epr$/i.test(item.name))out.push({path:file,source});
 }
}
function tag(text,name){
 const m=text.match(new RegExp('<'+name+'>([^<]*)</'+name+'>'));
 return m&&m[1].trim().replace(/&amp;/g,'&').replace(/&quot;/g,'"');
}
function metadata(entry,bytes){
 const xml=bytes.toString('utf8');
 let name=tag(xml,'PresetName');
 if(name&&name.startsWith('($$$/'))name=name.slice(name.lastIndexOf('=')+1).replace(/\)$/,'');
 const props=new Map();
 for(const match of xml.matchAll(/<ExporterParam\b[^>]*>([\s\S]*?)<\/ExporterParam>/g)){
  const part=match[1],id=tag(part,'ParamIdentifier');
  if(!id||tag(part,'ParamIsDisabled')==='true'||(tag(part,'IsOptionalParam')==='true'&&tag(part,'IsOptionalParamEnabled')!=='true'))continue;
  props.set(id,props.has(id)?null:tag(part,'ParamValue'));
 }
 function num(id){const n=Number(props.get(id));return Number.isSafeInteger(n)&&n>0?n:null;}
 const matchSource=/match source/i.test(name||'')||props.has('ADBEVideoMatchSource');
 const ticks=num('ADBEVideoFPS'), fps=ticks&&254016000000/ticks;
 const alpha=props.get('ADBEVideoIncludeAlpha');
 const format=tag(xml,'ExporterName');
 return {...entry,name:name||path.basename(entry.path,path.extname(entry.path)),sha256:digest(bytes),
  format:format||null,matchSource,width:matchSource?null:num('ADBEVideoWidth'),height:matchSource?null:num('ADBEVideoHeight'),
  fps:!matchSource&&fps&&fps<=1000?fps:null,audioChannels:tag(xml,'DoAudio')==='false'?0:num('ADBEAudioNumChannels'),
  hasAlpha:alpha==='true'?true:alpha==='false'?false:null};
}
function readPreset(file){
 if(!path.isAbsolute(file)||path.extname(file).toLowerCase()!=='.epr')throw Error('EXPORT_PRESET_REQUIRED');
 const stat=fs.lstatSync(file);
 if(!stat.isFile()||stat.size<=0||stat.size>16*1024*1024)throw Error('INVALID_PRESET_FILE');
 return fs.readFileSync(file);
}
function fingerprint(p){
 const sha256=digest(readPreset(p.presetPath));
 if(p.presetSha256!==undefined&&p.presetSha256!==sha256)throw Error('EXPORT_PRESET_CHANGED');
 return sha256;
}
async function presets({name,limit=25,offset=0},roots){
 if(!Number.isInteger(limit)||limit<1||limit>200||!Number.isInteger(offset)||offset<0||
    (name!==undefined&&(typeof name!=='string'||!name.trim()||name.length>300)))throw Error('INVALID_PRESET_QUERY');
 const files=[],items=[],warnings=[];
 for(const {dir,source} of roots||await installed())collect(dir,source,files);
 files.sort((a,b)=>a.path.localeCompare(b.path,'en'));
 for(let i=0;i<files.length;i++){
  if(i%16===0)await new Promise(ok=>setImmediate(ok));
  try{
   const item=metadata(files[i],readPreset(files[i].path));
   if(name===undefined||name.toLowerCase()===item.name.toLowerCase()||name.toLowerCase()===path.parse(item.path).name.toLowerCase())items.push(item);
  }catch(e){warnings.push({path:files[i].path,code:e.code||e.message});}
 }
 return {status:'success',total:items.length,ambiguous:!!name&&items.length>1,items:items.slice(offset,offset+limit),
  nextOffset:items.length>offset+limit?offset+limit:null,skipped:warnings.length,warnings:warnings.slice(0,10)};
}
module.exports={systemRoots,presets,fingerprint,metadata,installed};

