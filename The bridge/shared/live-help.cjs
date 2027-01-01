'use strict';
const builds=require('./compatibility-matrix.json'),preview=require('./preview.cjs'),history=require('./operation-history.cjs');
const policy=require('./build-matrix.cjs');
function interfaceFor(d){
 if(d.scope==='launch')return 'Windows';
 if(d.app==='local')return 'local';
 if(d.app==='me')return 'CEP + BridgeTalk';
 if(d.app==='ae')return d.topic==='render'?'CEP + aerender':'CEP + ExtendScript';
 if(d.action==='pr.linked.cut')return 'CEP + QE razor';
 if(['/effects','/frames','/library','/precision','/transitions','/advanced'].includes(d.route)||d.action==='pr.sequence.activate')
  return 'CEP + UXP';
 return 'CEP + ExtendScript';
}
function flags(d){
 return {adapter:interfaceFor(d),previewMethod:preview.description(d),
  undoable:d.undoable,mutatesDisk:d.mutatesDisk,
  historyCapture:history.eligible(d)};
}
// The dedicated path can only acquire a NEW encoder. Discovery here is read-only.
// Me/dedicated.py rechecks window identity and user activity at the actual start.
function closedEncoder(discovery=require('./adobe-discovery.cjs')){
 try{
  const host=discovery.select(discovery.discover(),'me');
  if(!host.processCheck)return {code:'AME_DISCOVERY_UNVERIFIED'};
  if(host.pid)return {code:'AME_DEDICATED_SESSION_REQUIRED'};
  if(!policy.encoderEligible(host.version,builds))
   return {code:'DIRECT_COMPOSITION_BUILD_UNVERIFIED'};
  return {build:policy.fullBuild(host.version)};
 }catch(e){return {code:/^[A-Z_]+$/.test(e.message)?e.message:'AME_DISCOVERY_UNVERIFIED'};}
}
async function lookup(io,help,discovery=io.discovery){
 if(!help.action)return help;
 if(help.scope==='launch'||help.app==='local')return {...help,availability:{state:'local',requiresPreflight:true}};
 if(typeof io.state!=='function')return {...help,availability:{state:'unknown',reason:'PROBE_UNAVAILABLE'}};
 let live;
 try{live=await io.state(help.app)}catch{return {...help,availability:{state:'unknown',reason:'STATE_UNAVAILABLE'}}}
 const pair=builds.afterEffects.directComposition;
 const direct=help.action===pair.action;
 const cold=direct&&live?.connected===false&&live.code==='AME_NOT_RUNNING';
 let build=live?.editorBuild||live?.appVersion||null;
 if(help.app==='me'&&(cold||live?.connected)&&(discovery||io===require('./transport.cjs'))){
  if(cold){
   const check=closedEncoder(discovery);
   if(check.code)return {...help,availability:{state:'blocked',reason:check.code}};
   build=check.build;
  }else if(!live.editorBuild){
   try{build=require('../Me/media.cjs').resolveEncoder(live,discovery);}
   catch{return {...help,availability:{state:'unknown',reason:'AME_VERSION_UNVERIFIED'}};}
  }
 }
 build=policy.fullBuild(build);
 const eligible=policy.eligible(build,builds);
 let verified=!direct&&eligible&&help.verifiedBuilds.includes(build);
 const denied=reason=>({...help,availability:{state:'blocked',reason,build,eligible,verified}});
 if(!live?.connected&&!cold)return denied(live?.code||'HOST_OFFLINE');
 if(live.readiness==='busy')return denied('HOST_BUSY');
 if(help.requiresProject&&!direct&&help.app!=='me'&&(live.projectOpen===false||live.workspace==='empty'||
     Object.hasOwn(live,'projectPath')&&!live.projectPath))return denied('PROJECT_REQUIRED');
 if(help.adapter.includes('UXP')&&live.uxpReady===false)return denied('UXP_PANEL_NOT_CONNECTED');
 if(help.action==='pr.linked.cut'){
  verified=eligible&&(policy.razorSupported(build,builds)||builds.premiere.nativeLinkedRazor.verifiedBuilds.includes(build));
  if(!verified)return denied('LINKED_RAZOR_HOST_BUILD_UNVERIFIED');
 }
 if(help.app==='ae'&&live.fileAccess===false&&help.mutatesDisk)return denied('ENABLE_AE_SCRIPT_FILE_ACCESS');
 if(help.scope==='sequence'&&help.app==='pr'&&!live.sequenceId)return denied('SEQUENCE_REQUIRED');
 if(direct){
  let ae,pr;
  try{[ae,pr]=await Promise.all([io.state('ae'),io.state('pr')]);}
  catch{return denied('DIRECT_COMPOSITION_HOSTS_REQUIRED');}
  if(ae?.code==='OTHER_HOST_PREFLIGHT_REQUIRED'||pr?.code==='OTHER_HOST_PREFLIGHT_REQUIRED')
   return {...help,availability:{state:'preflight-required',build,verified,reason:'OTHER_HOST_PREFLIGHT_REQUIRED'}};
  if(!ae?.connected||!pr?.connected)return denied('DIRECT_COMPOSITION_HOSTS_REQUIRED');
  if(ae.readiness==='busy'||pr.readiness==='busy')return denied('HOST_BUSY');
  const tuple=policy.directTuple({aeBuild:ae.editorBuild,prBuild:pr.editorBuild,meBuild:build},builds);
  if(!tuple)return denied('DIRECT_COMPOSITION_BUILD_UNVERIFIED');
  const mode=cold?'dedicated':'enqueue-only';
  const scopes=policy.directEvidence(tuple,builds).filter(s=>s.mode===mode);
  // This query has no selected preset. Only the listed scopes have evidence.
  const verifiedFormats=[...new Set(scopes.map(s=>s.format+' / '+s.codec))];
  const input=cold?{dedicated:true,enqueueOnly:false}:{enqueueOnly:true};
  return {...help,template:{...help.template,input:{...help.template?.input,...input}},
   availability:{state:'preflight-required',build,eligible,verified:false,verifiedFormats,
   mode,input,presetCheckRequired:true,
   reason:!scopes.length?'DIRECT_FIXTURE_REQUIRED':cold?'VERIFY_EMPTY_QUEUE_AND_ISOLATED_START':'EXISTING_ENCODER_NO_AUTOSTART'}};
 }
 return {...help,availability:{state:verified?'verified-build':'preflight-required',build,eligible,verified,
  ...(verified?{}:{reason:'ACTION_NOT_TESTED_ON_THIS_BUILD'})}};
}
module.exports={flags,lookup,closedEncoder};
