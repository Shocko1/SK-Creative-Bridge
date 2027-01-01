'use strict';
const {schemas}=require('./schemas/catalog.cjs'),{hash}=require('../Pr/src/store.cjs');
const version=require('../Mcp/package.json').version;
const catalog=hash(schemas).slice(0,12);
const descriptions={
 advanced:'Review trims, media proxies and effect chains before applying an edit.',
 project:'Create, open, save and inspect a project or bin.',timeline:'Read clips, edit timing and place media.',markers:'Locate, add or preview and change specific sequence markers.',
 audio:'Preview or apply background level automation under approved dialogue.',
 frames:'Decode PNGs at selected timeline positions.',linked:'Inspect or cut a linked picture and sound group.',
 property:'Inspect or change exact property paths.',batch:'Preflight or insert approved source ranges.',history:'Pin or restore a saved copy.',
 host:'Explicit app startup and attach.',export:'Submit one output and check its result.',queue:'Inspect the encoder adapter and installed presets.',
 render:'Run, check or cancel an owned render.',effects:'Find effects and inspect parameters.',media:'Check timing, sync and mix levels, or package verified render frames.',analysis:'Process media locally.',
 control:'Inspect track locks, playback position and workspace.',sequence:'Create or switch a sequence.',parameters:'Read clip parameters.',
 items:'Inspect, clone, remove or ripple a scoped selection.',precision:'Inspect or change keys, transitions and source timing.',
 library:'Manage media, proxies, settings and multiple project tabs.',camera:'Recover a camera path from footage.',motion:'Estimate a 2D stabilization path.',
 geometry:'Adjust source and timeline bounds.',edit:'Apply checked property values.','audio-transition':'Preview or change Constant Power.',
 preview:'Render a selected frame.',composition:'Read and change compositions.',layer:'Inspect and edit native layers.',tracks:'Read track state or plan moves.',
 captions:'Apply reviewed subtitles.',transfer:'Plan linked footage handoff.',text:'Edit native text.',mask:'Create an editable path.',shape:'Create native artwork.'
};
const evidence=require('./action-evidence.cjs'),liveHelp=require('./live-help.cjs');
const {example}=require('./operation-examples.cjs');
const examples=new Map();
function template(d,build){
 const key=JSON.stringify([version,catalog,d.app,build||null,d.action]);
 if(!examples.has(key)){
  if(examples.size>=512)examples.delete(examples.keys().next().value);
  examples.set(key,JSON.stringify(example(d)));
 }
 // No mutable template, permission, job identity or current target enters the cache.
 return JSON.parse(examples.get(key));
}
function describe(p){
 const defs=Object.values(schemas).filter(d=>(!p.app||p.app==='all'||d.app===p.app)&&(!p.topic||d.topic===p.topic||d.app+'.'+d.topic===p.topic));
 const offset=p.offset||0,limit=p.limit||30,base={status:'success',version,catalog};
 const page=(key,items)=>({...base,total:items.length,[key]:items.slice(offset,offset+limit),nextOffset:offset+limit<items.length?offset+limit:null});
 if(!p.action){
  if(p.topic){
   const result=page('actions',defs.map(d=>d.action));
   // Keep the compact name list stable. Add only useful descriptions and the access for each matching action.
   result.usage=defs.slice(offset,offset+limit).map(d=>d.access+(d.description!==d.action?' — '+d.description:''));
   return result;
  }
  const counts=new Map();
  for(const d of defs){
   const name=d.app+'.'+d.topic;
   counts.set(name,(counts.get(name)||0)+1);
  }
  return page('topics',Array.from(counts,([name,count])=>({name,count,description:descriptions[name.split('.')[1]]||'Request this topic to list its actions.'})));
 }
 const d=defs.find(v=>p.action===v.action);
 if(!d)throw Error('CAPABILITY_UNSUPPORTED');
 const constraints=d.scope==='launch'?'May surface startup dialogs. Reuse running editors.':d.app==='me'?'Queue control affects other users. Only per-job submission and observation are supported.':d.action==='pr.batch.insert'?'500 clips per native request. Oversize plans split before dispatch.':d.app==='ae'?'Resolve IDs and the live revision before writes. Save explicitly.':'Use the current project, sequence and revision when required.';
 return {...base,...d,...liveHelp.flags(d),...evidence.traits(d),...evidence.describe(d.action),
  limitations:constraints,template:template(d,null)};
}
async function actionHelp(io,p){
 const help=describe(p);
 if(!p.action||p.live===false)return help;
 const answer=await liveHelp.lookup(io,help);
 const build=answer.availability?.build||null;
 const sample=template(help,build);
 if(answer.availability?.input)Object.assign(sample.input,answer.availability.input);
 return {...answer,...evidence.describe(help.action,build),template:sample,
  appBuild:build,currentBlockReason:answer.availability?.state==='blocked'?answer.availability.reason:null};
}
function short(d){
 const {action,adapter,access,appBuild,canRead,canWrite,canKeyframe,requiresProject,requiresSelection,
  requiresActiveViewer,viewerModes,mayOpenDialog,undoable,mutatesDisk,historyCapture,previewMethod,availability,
  currentBlockReason,evidenceTier,lastVerifiedBuild,lastVerifiedAt,dateBasis}=d;
 return {action,adapter,access,appBuild:appBuild||null,canRead,canWrite,canKeyframe,requiresProject,requiresSelection,
  requiresActiveViewer,viewerModes,mayOpenDialog,undoable,mutatesDisk,historyCapture,previewMethod,
  availability:availability?.state||'offline',currentBlockReason:currentBlockReason||null,
  reason:availability?.reason,evidenceTier,lastVerifiedBuild,lastVerifiedAt,dateBasis};
}
async function capabilityPage(io,p={}){
 const limit=p.limit??30,offset=p.offset??0;
 if(!Number.isSafeInteger(limit)||limit<1||limit>100||!Number.isSafeInteger(offset)||offset<0)throw Error('INVALID_PAGE');
 const defs=Object.values(schemas).filter(d=>(!p.app||p.app==='all'||p.app===d.app)&&
  (!p.action||d.action===p.action)&&(!p.topic||d.topic===p.topic||d.app+'.'+d.topic===p.topic));
 if(p.action&&!defs.length)throw Error('CAPABILITY_UNSUPPORTED');
 const states=new Map();
 const live={state(app){
  if(!states.has(app))states.set(app,Promise.resolve().then(()=>io.state(app)));
  return states.get(app);
 }};
 // Share one read per host across this page. Never cache a live blocker between calls.
 if(io.discovery)live.discovery=io.discovery;
 else if(io===require('./transport.cjs'))live.discovery=discoveryCache();
 const actions=[];
 for(const d of defs.slice(offset,offset+limit))actions.push(short(await actionHelp(live,{action:d.action,live:p.live})));
 return {status:'success',version,catalog,app:p.app||'all',offset,total:defs.length,actions,
  nextOffset:offset+limit<defs.length?offset+limit:null};
}
function discoveryCache(){
 const source=require('./adobe-discovery.cjs');
 let data;
 return {discover(){return data??=source.discover()},select:source.select};
}
async function nativePage(p,app,state){
 if(!['pr','ae','me'].includes(app))throw Error('INVALID_APP');
 const io={state:key=>key===app?state:{connected:false,code:'OTHER_HOST_PREFLIGHT_REQUIRED'}};
 if(app==='me')io.discovery=discoveryCache();
 return capabilityPage(io,{app,topic:p?.topic,offset:p?.offset,limit:p?.limit,action:p?.actionId});
}
module.exports={describe,catalog,actionHelp,capabilityPage,nativePage};
