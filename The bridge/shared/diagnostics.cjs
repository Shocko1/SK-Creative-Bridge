'use strict';
const fs=require('node:fs'),path=require('node:path');
const {promisify}=require('node:util');
const exec=promisify(require('node:child_process').execFile);
const {diagnose}=require('./doctor.cjs'),{root,allowed}=require('./policy.cjs');
const io=require('./transport.cjs'),{schemas}=require('./schemas/catalog.cjs');
const apps=['pr','ae','me'];
const buildPolicy=require('./build-matrix.cjs');
function parse(argv){
 const o={app:'all'};
 for(let i=0;i<argv.length;i++){
  const name=argv[i].replace(/^--/,'');
  if(argv[i]!==('--'+name)||!['app','summary','details','json','memory','verify-host','test-quiet-launch','audit','media','font','preset'].includes(name))
   throw Error('INVALID_ARGUMENT');
  if(['app','font','media','preset'].includes(name)){
   const value=argv[++i];
   if(!value||value.startsWith('--')||value.length>2048)throw Error('MISSING_VALUE');
   o[name]=value;
  }else o[name]=true;
 }
 if(!['all',...apps].includes(o.app)||o.details&&o.summary)throw Error('INVALID_DIAGNOSTIC_OPTIONS');
 return o;
}
const normalized=buildPolicy.normalizeBuild;
function checkRuntime(rows,app,v){
 const live=rows.filter(r=>r.app===app&&r.eligible&&r.sessions?.some(x=>!x.helper&&x.roleKnown));
 const version=live.length===1?buildPolicy.fullBuild(live[0].version):null,reported=normalized(v.appVersion);
 const same=version&&reported?version===reported?'exact':version.startsWith(reported+'.')?'prefixOnly':'mismatch':'unknown';
 const isReady=!!v.connected&&!!v.readiness&&!['busy','unavailable','requiresReview','needsFileAccess','hostUnavailable'].includes(v.readiness);
 const candidates=live.flatMap(r=>r.sessions.filter(s=>!s.helper&&s.roleKnown));
 const owner=v.editorPid===undefined?'legacy':candidates.length===1&&candidates[0].pid===v.editorPid&&
  candidates[0].startedAtMs===v.editorStartedAtMs&&version===v.editorBuild?'verified':'mismatch';
 const ready=owner!=='mismatch'&&buildPolicy.eligible(version)&&isReady&&same!=='unknown'&&same!=='mismatch'&&(app!=='pr'||v.uxpReady===true)&&(app!=='ae'||v.fileAccess===true);
 return {app,connected:!!v.connected,ready,adapterConnected:!!(v.adapterConnected||v.connected),
  runtimeVersion:reported,rawVersion:typeof v.appVersion==='string'&&normalized(v.appVersion)?v.appVersion:undefined,
  fileVersion:version,versionEvidence:same,editorIdentity:owner,uxpReady:v.uxpReady,fileAccess:v.fileAccess,
  readiness:/^[a-zA-Z0-9_ -]{1,50}$/.test(v.readiness||'')?v.readiness:'unknown',
  ...(v.code?{code:/^[A-Z0-9_]+$/.test(v.code)?v.code:'HOST_ERROR'}:{})};
}
// state() deliberately omits the worker version. Bind the extra read to the
// same live session. Neither the manifest nor installed files prove its version.
async function connection(rows,app,verify,transport=io){
 const state=await transport.state(app),v=checkRuntime(rows,app,state);
 if(!verify||app!=='pr')return v;
 let h;
 if(v.connected&&state.sessionId&&v.uxpReady){
  try{h=await transport.request('pr','/health',undefined,state.sessionId,3500);}catch{}
 }
 const live=h?.status==='success'&&h.uxpReady===true&&Number.isSafeInteger(h.uxpStartedAt)&&h.uxpStartedAt>0;
 const worker=live&&typeof h.uxpVersion==='string'&&/^\d{1,5}\.\d{1,5}\.\d{1,5}$/.test(h.uxpVersion)?h.uxpVersion:null;
 const channel=live&&['websocket-v3','file-v2'].includes(h.uxpTransport)?h.uxpTransport:null;
 const busy=live&&typeof h.uxpBusy==='boolean'?h.uxpBusy:null;
 const empty=state.workspace==='empty'&&!state.projectPath&&!state.documentId&&!state.openProjects?.length;
 return {...v,worker,channel,workerBusy:busy,emptyWorkspace:empty,
  ready:!!(v.ready&&worker&&channel&&busy===false&&!h.dispatch?.fault&&!h.dispatch?.hostIssue&&!h.dispatch?.busy)};
}
// These are historical matches for the running files. Even a positive match
// says nothing about a current project, the state of a queue or a new edit.
function buildEvidence(active,matrix=require('./compatibility-matrix.json')){
 const hosts={};
 for(const v of active){
  const build=buildPolicy.fullBuild(v.fileVersion);
  const rows=(matrix.evidence||[]).filter(r=>build&&r.app===v.app&&r.fileVersion===build);
  const row=rows.length===1?rows[0]:null;
  const item=hosts[v.app]={build,eligible:buildPolicy.eligible(build,matrix),recordedActions:row?.actions?.length??null,
   coldLaunchFocusFree:typeof row?.coldLaunchFocusFree==='boolean'?row.coldLaunchFocusFree:null};
  if(v.app!=='pr')continue;
  const rules=matrix.premiere||{},worker=v.worker||null;
  const match=key=>build?rules[key]?.verifiedBuilds?.includes(build)===true:null;
  const identified=!!(build&&worker&&v.connected&&v.editorIdentity==='verified'&&
   ['exact','prefixOnly'].includes(v.versionEvidence)&&v.channel==='websocket-v3');
  const close=buildPolicy.verifiedPair('uxpLastClose',build,worker,matrix);
  const speed=buildPolicy.verifiedPair('linkedSpeed',build,worker,matrix);
  const local=identified?require('./qualification.cjs').qualifiedScopes('qeLinkedSpeed',{pr:build},worker).map(s=>s.mode):[];
  const modes=[...new Set([...(speed?.modes||[]),...local])].filter(m=>typeof m==='string'&&/^[A-Za-z0-9_. ×-]{1,64}$/.test(m));
  Object.assign(item,{worker,booleanSave:match('booleanSave'),qeLinkedRazor:build?buildPolicy.razorSupported(build,matrix):null,
   nativeLinkedRazor:match('nativeLinkedRazor'),uxpLastClose:identified?!!close:null,
   linkedSpeed:identified?modes:null,clockVerified:identified?local:null});
 }
 if(hosts.ae&&hosts.me){
  const a=hosts.ae.build,m=hosts.me.build,p=hosts.pr?.build;
  const rules=matrix.afterEffects||{};
  hosts.ae.queueInAME=a&&m?(rules.queueInAME?.verifiedPairs||[]).some(x=>x.afterEffects===a&&x.mediaEncoder===m):null;
  const t=buildPolicy.directTuple({aeBuild:a,meBuild:m,prBuild:p},matrix);
  const scopes=buildPolicy.directEvidence(t,matrix);
  hosts.me.directComposition=a&&m&&p?scopes.length>0:null;
  hosts.me.verifiedFormats=[...new Set(scopes.map(s=>s.format+' / '+s.codec+' / '+s.mode))];
 }
 return hosts;
}
function qualificationGuide(active,evidence,uxp){
 const v=active.find(s=>s.app==='pr'),pr=evidence.pr;
 if(!v||!pr)return;
 if(!pr.build||pr.uxpLastClose===null||!v.ready||!v.registeredHere||
    !v.worker||v.worker!==uxp.installedVersion||v.worker!==uxp.sourceVersion)
  return {status:'verify-live-premiere-and-worker'};
 if(pr.recordedActions&&pr.booleanSave&&(pr.qeLinkedRazor||pr.nativeLinkedRazor)&&pr.uxpLastClose)
  return {status:'baseline-recorded',note:'Linked speed needs separate evidence for each mode.'};
 if(!v.emptyWorkspace)return {status:'defer-until-premiere-is-empty'};
 return {status:'developer-fixture-required',scope:'Premiere baseline only. Review the actual close and razor adapters. Speed and cross-application exports require separate tests.',
  conditions:'Run only with permission in an idle, empty, minimized Premiere on the latest installed stable build. Use PowerShell at the toolbox root. Choose an existing external writable folder outside the toolbox and drive root. This creates and edits a disposable project and exports a file.',
  powershell:[
   '$install = (Get-Location).ProviderPath',
   '$outputParent = Read-Host "Authorized external test output directory"',
   '& "$install/Tools/In use/Node/node.exe" "$install/Development/tests/live-build.cjs" --run $install '+pr.build+' $outputParent'
  ],
  review:'A successful isolated QE cut, reopen and decoded delivery records only a linked razor receipt. Speed, UXP close and direct compositions use separate evidence.'};
}
// Explicit allowlist. A shareable result never includes paths, file names or session keys.
function summary(d){
 return {status:d.status,node:d.node,installed:d.hosts.map(i=>({app:i.app,version:i.version,eligible:i.eligible,
   running:i.sessions?.some(x=>!x.helper),startup:i.startup,renderer:i.app==='ae'?!!i.aerender:undefined})),
  adapters:Object.fromEntries(Object.entries(d.panels).map(([k,v])=>[k,{correctRoot:v.correctRoot,
    matchingIdentity:v.matchingIdentity,background:v.background,...(v.legacyJournal?{legacyJournal:v.legacyJournal}:{})}])),
  uxp:{status:d.uxp.status,source:d.uxp.sourceVersion,enabled:d.uxp.installedVersion,packageSha256:d.uxp.packageSha256},
  registeredActions:d.registeredActions,missingTools:Object.keys(d.registered).filter(k=>!d.registered[k]),
  connections:d.connections,checks:d.checks,fonts:d.fonts&&{installed:d.fonts.installed,matched:d.fonts.matched,status:d.fonts.status},
  presets:d.presets&&{files:d.presets.files,matched:d.presets.matched,status:d.presets.status},
  media:d.media,memory:d.memory,launch:d.launch?.map(s=>({app:s.app,status:s.status,coldLaunchFocusFree:s.coldLaunchFocusFree,
    minimized:s.minimized,blockingDialog:s.blockingDialog,hooksReleased:s.hooksReleased}))};
}
async function fonts(filter,details){
 const shell=path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
 const script='[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false);'+
  "$names=foreach($key in 'HKCU:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Fonts','HKLM:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Fonts'){"+
  "$f=Get-Item -LiteralPath $key -ErrorAction SilentlyContinue; if($f){$f.GetValueNames()}};ConvertTo-Json -Compress -InputObject @($names|Sort-Object -Unique)";
 const {stdout}=await exec(shell,['-NoProfile','-NonInteractive','-Command',script],{windowsHide:true,timeout:12000,encoding:'utf8'});
 const names=JSON.parse(stdout),matches=filter?names.filter(n=>n.toLowerCase().includes(filter.toLowerCase())):names;
 return {status:matches.length?'available':'missing',installed:names.length,matched:filter?matches.length:undefined,
  names:details?matches:undefined,scope:'Windows registry only. Confirm the exact face in the host.'};
}
async function presets(rows,filter,details){
 const api=require('../Me/presets.cjs'),paths=await api.installed(rows);
 let files=0;
 for(const {dir} of paths)if(fs.existsSync(dir)&&!fs.lstatSync(dir).isSymbolicLink()){
  const walk=(here,depth=0)=>{
   if(depth>12||files>20000)throw Error('PRESET_SCAN_LIMIT');
   for(const item of fs.readdirSync(here,{withFileTypes:true})){
    if(item.isSymbolicLink())continue;
    if(item.isFile()&&/\.epr$/i.test(item.name))files++;
    else if(item.isDirectory())walk(path.join(here,item.name),depth+1);
   }
  };
  walk(dir);
 }
 const matches=filter?await api.presets({name:filter,limit:25},paths):null;
 return {status:(matches?matches.total:files)?'available':'missing',files,matched:matches?.total,
  roots:details?paths:undefined,items:details?matches?.items:undefined};
}
async function inspectMedia(file){
 try{
  const source=allowed(file,'read');
  const value=await require('../Pr/src/media.cjs').probeFile(root,source);
  return {status:'available',streams:value.streams.map(s=>({type:s.codec_type,codec:s.codec_name,width:s.width,height:s.height,
   channels:s.channels,sampleRate:s.sample_rate})),durationSeconds:Number(value.format.duration)||null};
 }catch(e){return {status:'error',code:/^[A-Z_]+$/.test(e.message)?e.message:'MEDIA_UNREADABLE'};}
}
async function launch(app,inspect=false){
 const tools=JSON.parse(fs.readFileSync(path.join(root,'Tools','tools.json'),'utf8').replace(/^\uFEFF/,''));
 const {stdout}=await exec(path.resolve(root,tools.python),['-I','-B',path.join(__dirname,'quiet_launch.py'),app,...(inspect?['--inspect']:[])],
  {windowsHide:true,timeout:125000,encoding:'utf8'});
 return JSON.parse(stdout);
}
function verifySession(result,view,panel,uxp){
 const display=view?{minimized:view.minimized===true,blockingDialog:view.blockingDialog===true,foreground:view.foreground===true}:null;
 const registration=!!panel?.matchingIdentity&&!!panel?.correctRoot&&(result.app!=='pr'||uxp.status==='enabled');
 const ready=result.ready&&registration&&view?.status==='success'&&!display.blockingDialog;
 return {...result,registeredHere:registration,display,apiReady:result.ready,ready:!!ready,
  canEditQuietly:!!ready&&display.minimized&&!display.foreground};
}
async function memoryStatus(base=root){
 const p=JSON.parse(fs.readFileSync(path.join(base,'Tools/tools.json'),'utf8').replace(/^\uFEFF/,''));
 const {stdout}=await exec(path.resolve(base,p.python),['-I','-B',path.join(__dirname,'memory_status.py')],
  {windowsHide:true,timeout:10000,maxBuffer:32000});
 const m=JSON.parse(stdout);
 if(!['PhysicalTotal','PhysicalAvailable','CommitTotal','CommitLimit','CommitAvailable'].every(k=>Number.isSafeInteger(m[k])))throw Error('MEMORY_SAMPLE_INCOMPLETE');
 return m;
}
async function run(argv=[]){
 const o=parse(argv),selected=o.app==='all'?apps:[o.app];
 const launches=[];
 if(o['test-quiet-launch'])for(const name of selected){
  try{launches.push(await launch(name));}catch{launches.push({app:name,status:'error'});}
 }
 const rows=require('./adobe-discovery.cjs').discover(),d=diagnose({app:o.app,includeAudit:o.audit,hosts:rows});
 if(launches.length)d.launch=launches;
 const [active,names,eprs]=await Promise.all([
  Promise.all(selected.map(app=>connection(rows,app,o['verify-host']))),
  fonts(o.font,o.details).catch(()=>({status:'unavailable'})),
  presets(rows,o.preset,o.details).catch(()=>({status:'unavailable'}))
 ]);
 d.connections=active; d.fonts=names;d.presets=eprs;
 if(o.memory)d.memory=await memoryStatus().catch(()=>({status:'unavailable'}));
 if(o.media)d.media=await inspectMedia(o.media);
 if(o.details)d.actions=Object.keys(schemas).filter(k=>o.app==='all'||k.startsWith(o.app+'.'));
 if(o['verify-host']){
  for(let i=0;i<active.length;i++){
   const v=active[i],panel=d.panels[v.app==='ae'?'Ae':'Pr'];
   const view=v.connected?await launch(v.app,true).catch(()=>null):null;
   active[i]=verifySession(v,view,panel,d.uxp);
  }
  const evidence=buildEvidence(active),guide=qualificationGuide(active,evidence,d.uxp);
  d.checks={scope:'live readback and window state',ready:active.every(v=>v.ready),editingQualification:'separate fixture required',
   evidenceScope:'Recorded build matches only. Null means unknown. No edits were tested.',evidence,
   ...(guide?{premiereBaseline:guide.status}:{}),...(guide?.powershell?{instructions:'doctor --app pr --verify-host --details'}:{})};
  if(o.details&&guide)d.premiereQualification=guide;
  if(!d.checks.ready)d.status='unverified';
 }
 if(launches.some(s=>s.status!=='success'||s.coldLaunchFocusFree===false))d.status='unverified';
 return o.details?d:summary(d);
}
module.exports={run,parse,checkRuntime,normalized,summary,verifySession,memoryStatus,connection,buildEvidence,qualificationGuide};
