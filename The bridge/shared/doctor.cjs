'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {discover}=require('./adobe-discovery.cjs'), {root}=require('./policy.cjs');
const {schemas}=require('./schemas/catalog.cjs');
const load=f=>{try{return JSON.parse(fs.readFileSync(f,'utf8').replace(/^\uFEFF/,''))}catch{return null}};
const digest=f=>fs.existsSync(f)?crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex'):null;
function audit(base){
  const totals={files:0,statuses:{},pending:0,invalid:0};
  function walk(folder){
    if(!fs.existsSync(folder))return;
    for(const f of fs.readdirSync(folder,{withFileTypes:true})){
      const file=path.join(folder,f.name);
      if(f.isDirectory()&&!f.isSymbolicLink())walk(file);
      if(!f.isFile()||!f.name.endsWith('.json'))continue;
      totals.files++;
      const item=load(file);
      if(!item){totals.invalid++;continue}
      const status=/^[a-zA-Z_-]{1,30}$/.test(item.status)?item.status:'unknown';
      totals.statuses[status]=(totals.statuses[status]||0)+1;
      if(['applying','pending','running'].includes(status))totals.pending++;
    }
  }
  walk(path.join(base,'runtime','operations'));return totals;
}
function extensionStatus(home,id,dirs){
 const plugins=load(path.join(home,'Adobe/UXP/PluginsInfo/v1/premierepro.json'))?.plugins;
 const matching=Array.isArray(plugins)?plugins.filter(v=>v.pluginId===id&&v.type==='uxp'):[];
 const enabled=matching.filter(v=>v.status==='enabled');
 const matches=enabled.filter(v=>dirs.includes(v.versionString));
 return {installedVersion:matches.length===1&&enabled.length===1?matches[0].versionString:null,
  status:!Array.isArray(plugins)?'unverified':!matching.length?'missing':!enabled.length?'disabled':
  enabled.length!==1?'ambiguous':matches.length!==1?'filesMissing':'enabled'};
}
function diagnose({app='all',includeAudit=false,hosts}={}){
  const appData=process.env.APPDATA,tools=load(path.join(root,'Tools','tools.json'));
  const items=(hosts||discover()).filter(i=>app==='all'||i.app===app);
  const panels={};
  for(const [name,dir] of [['Pr','PremiereLocalBridge'],['Ae','SKAfterEffects']]){
    const reg=path.join(appData,'Adobe/CEP/extensions',dir,'registration.json'),regData=load(reg);
    if(app!=='all'&&(app==='ae')!==(name==='Ae'))continue;
    const id='local.editwithai.'+(name==='Ae'?'aftereffects':'premiere')+'.bridge';
    const xml=path.join(path.dirname(reg),'CSXS','manifest.xml');
    const manifest=fs.existsSync(xml)?fs.readFileSync(xml,'utf8'):'';
    panels[name]={registration:reg,source:regData?.source||null,bridgeId:id,
      correctRoot:!!regData?.source&&path.relative(regData.source,path.join(__dirname,'..',name))==='',
      matchingIdentity:regData?.bridgeId===id&&manifest.includes('ExtensionBundleId="'+id+'"'),
      background:regData?.mode==='background'||regData?.backgroundStartup===true,
      ...(includeAudit?{legacyJournal:audit(path.join(__dirname,'..',name))}:{})};
  }
  for(const i of items)if(i.app==='ae'){
    i.startup=fs.existsSync(path.join(appData,'Adobe/After Effects',i.version.split('.').slice(0,2).join('.'),'Scripts/Startup/SKAfterEffectsStartup.jsx'));
  }
  const registered={};
  for(const k of ['node','python','ffmpeg','ffprobe']){
    registered[k]=!!tools?.[k]&&fs.existsSync(path.resolve(root,tools[k]));
  }
  const ext=load(path.join(__dirname,'../Pr/uxp/manifest.json'));
  const pkg=path.join(__dirname,'../Pr/packages',ext.id+'_'+ext.version+'_premierepro.ccx');
  const external=path.join(appData,'Adobe/UXP/Plugins/External');
  const versions=fs.existsSync(external)?fs.readdirSync(external).filter(name=>name.startsWith(ext.id+'_')).map(name=>load(path.join(external,name,'manifest.json'))?.version).filter(Boolean):[];
  return {status:'success',root,node:process.version,hosts:items,panels,registered,registeredActions:Object.keys(schemas).length,
    uxp:{id:ext.id,sourceVersion:ext.version,packageSha256:digest(pkg),...extensionStatus(appData,ext.id,versions),versions},
    coldLaunchFocusFree:null,liveValidation:'Use an isolated project. This command is read-only.'};
}
module.exports={diagnose,audit,extensionStatus};
if(require.main===module)require('./diagnostics.cjs').run(process.argv.slice(2)).then(v=>{
 console.log(JSON.stringify(v,null,process.argv.includes('--json')?0:2));
 if(v.status==='error')process.exitCode=1;
}).catch(e=>{console.log(JSON.stringify({status:'error',code:/^[A-Z_]+$/.test(e.message)?e.message:'DIAGNOSIS_FAILED'}));process.exitCode=1;});
