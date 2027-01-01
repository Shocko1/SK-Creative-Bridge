'use strict';
const {locate,transaction,describe,norm}=require('./operations.js');
const {projectFor,lookup}=require('./library.js');
function check(v,c){if(!v)throw Error(c);}
const eq=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const stamp=v=>String(v.ticks);
function tick(api,v){check(/^\d{1,18}$/.test(v),'INVALID_TIME');return api.TickTime.createWithTicks(String(v))}
async function clipInfo(api,c){
 const f=await describe(api,c.item);
 return {...f,speed:await c.item.getSpeed(),reversed:!!await c.item.isSpeedReversed(),disabled:await c.item.isDisabled(),
  startTicks:stamp(await c.item.getStartTime()),endTicks:stamp(await c.item.getEndTime()),
  inTicks:stamp(await c.item.getInPoint()),outTicks:stamp(await c.item.getOutPoint())};
}
async function present(api,p,s){
 const out=[];
 for(let i=0;i<await s.getCaptionTrackCount();i++){
  const t=await s.getCaptionTrack(i);
  for(const item of await t.getTrackItems(api.Constants.TrackItemType.CLIP,false)){
   check(out.length<5000,'CAPTION_PAGE_REQUIRED');
   out.push({track:i,startTicks:stamp(await item.getStartTime()),endTicks:stamp(await item.getEndTime()),
    name:typeof item.getName==='function'?String(await item.getName()).slice(0,200):null});
  }
 }
 return {count:out.length,items:out.slice(p.offset||0,(p.offset||0)+(p.limit||100))};
}
async function keyData(api,prop){
 const varying=!!await prop.isTimeVarying();
 const keys=[];
 if(varying){
  const times=await prop.getKeyframeListAsTickTimes();
  check(times&&times.length<=4000,'KEYFRAME_LIMIT');
  for(const time of times){
   const v=await prop.getValueAtTime(time);
   keys.push({ticks:stamp(time),value:v.value});
  }
 }
 const sample=(await prop.getValueAtTime(api.TickTime.createWithSeconds(0))).value;
 return {varying,keys,sample};
}
async function keys(api,p,project,s,c){
 const chain=await c.item.getComponentChain();
 check(p.componentIndex<chain.getComponentCount(),'COMPONENT_NOT_FOUND');
 const component=chain.getComponentAtIndex(p.componentIndex);
 check(await component.getMatchName()===p.expectedMatchName&&p.propertyIndex<component.getParamCount(),'EFFECT_CHANGED');
 const prop=component.getParam(p.propertyIndex);
 check(prop&&prop.displayName===p.propertyName,'PARAMETER_CHANGED');
 const supported=!!await prop.areKeyframesSupported(),before=await keyData(api,prop);
 if(p.action==='inspect-keys')return {...before,supported};
 check(supported&&eq(before,p.guard),'KEY_STATE_CHANGED');
 check(typeof before.sample==='number'&&p.keys.every(k=>typeof k.value==='number'&&Number.isFinite(k.value)),'NUMERIC_KEYS_REQUIRED');
 const inserting=p.keys.map(k=>({ticks:String(k.ticks),value:k.value}));
 const normalize=x=>x.replace(/^0+(?=\d)/,'');
 const cmp=(x,y)=>normalize(x).length-normalize(y).length||normalize(x).localeCompare(normalize(y));
 const removed=before.keys.filter(k=>p.range?cmp(k.ticks,p.range.startTicks)>=0&&cmp(k.ticks,p.range.endTicks)<0:inserting.some(x=>x.ticks===k.ticks));
 const keeping=before.keys.filter(k=>!removed.includes(k));
 const actions=[];
 if(!before.varying)actions.push(()=>prop.createSetTimeVaryingAction(true));
 for(const k of removed)actions.push(()=>prop.createRemoveKeyframeAction(tick(api,k.ticks),false));
 for(const k of inserting)actions.push(()=>{const value=prop.createKeyframe(k.value);value.position=tick(api,k.ticks);return prop.createAddKeyframeAction(value)});
 check(actions.length>0,'NO_KEY_CHANGES');
 await locate(api,s,p.clip);
 transaction(project,()=>actions.map(fn=>fn()),'SK Edit Keyframes');
 const after=await keyData(api,prop);
 const expected=keeping.concat(inserting);
 check(after.varying&&after.keys.length===expected.length&&expected.every(k=>after.keys.some(x=>x.ticks===k.ticks&&
   (eq(k.value,x.value)||Math.abs(x.value-k.value)<.00001))),'KEY_EDIT_UNVERIFIED');
 return {...after,retained:keeping.length,changed:inserting.length,removed:removed.length};
}
async function transitionInventory(api,track){
 const kind=api.Constants.TrackItemType.TRANSITION;
 check(kind!=null,'TRANSITION_ENUM_MISSING');
 const list=[];
 for(const it of await track.getTrackItems(kind,false)){
  // 27.0.1 can return a null entry for a real transition. Keep its slot for the
  // count guard. The second adapter has to independently read the actual edge.
  if(!it||typeof it.getStartTime!=='function'||typeof it.getEndTime!=='function'){list.push(null);continue}
  list.push({startTicks:stamp(await it.getStartTime()),endTicks:stamp(await it.getEndTime()),
   name:typeof it.getName==='function'?String(await it.getName()):null,
   matchName:typeof it.getMatchName==='function'?String(await it.getMatchName()):null});
 }
 return list;
}
async function transitions(api,p,project,s,c){
 const old=await transitionInventory(api,c.track),clip=await clipInfo(api,c);
 if(p.action==='inspect-transitions')return {items:old,clip};
 check(eq(p.guard,{items:old,clip}),'TRANSITION_STATE_CHANGED');
 const start=p.edge==='start';
 const pos=api.Constants.TransitionPosition||{};
 const side=start?(pos.START??pos.AT_START??pos.BEGIN):(pos.END??pos.AT_END);
 const removing=p.action!=='add-transition',adding=p.action!=='remove-transition';
 if(removing)check(side!=null,'TRANSITION_POSITION_UNAVAILABLE');
 const actions=[];
 if(removing)actions.push(()=>c.item.createRemoveVideoTransitionAction(side));
 if(adding){
  const factory=api.TransitionFactory;
  check((await factory.getVideoTransitionMatchNames()).includes(p.matchName),'VIDEO_TRANSITION_NOT_FOUND');
  const fx=factory.createVideoTransition(p.matchName),opts=new api.AddTransitionOptions();
  opts.setApplyToStart(start);opts.setDuration(tick(api,p.durationTicks));
  opts.setForceSingleSided(p.singleSided);opts.setTransitionAlignment(p.alignment);
  actions.push(()=>c.item.createAddVideoTransitionAction(fx,opts));
 }
 await locate(api,s,p.clip);
 transaction(project,()=>actions.map(f=>f()),'SK Change Video Transition');
 const current=await locate(api,s,p.clip),after=await transitionInventory(api,current.track);
 check(after.length===old.length+(adding?1:0)-(removing?1:0),'TRANSITION_COUNT_CHANGED');
 check(eq(clip,await clipInfo(api,current)),'TRANSITION_MOVED_CUT');
 return {before:old,items:after,clip};
}
async function execute(api,p){
 const project=await projectFor(api,{projectPath:p.target.projectPath,projectGuid:p.projectGuid});
 const s=await lookup(api,project,p.target.sequenceId);
 if(p.action==='capabilities'){
  const flag=(x,name)=>!!(x&&typeof x[name]==='function');
  return {transitionPositions:Object.keys(api.Constants.TransitionPosition||{}),trackItemTypes:Object.keys(api.Constants.TrackItemType||{}),
   mogrtText:!!api.MogrtText,captionTracks:await s.getCaptionTrackCount(),transcript:flag(api.Transcript,'exportToJSON'),
   supportedLanguages:flag(api.Transcript,'querySupportedLanguages')?await api.Transcript.querySupportedLanguages():[],
   transitions:flag(api.TransitionFactory,'getVideoTransitionMatchNames'),projectLookup:true};
 }
 if(p.action==='discover-transitions'){
  const names=await api.TransitionFactory.getVideoTransitionMatchNames(),query=String(p.query||'').toLowerCase();
  const list=names.filter(name=>String(name).toLowerCase().includes(query));return {items:list.slice(p.offset||0,(p.offset||0)+(p.limit||100)),total:list.length};
 }
 if(p.action==='captions')return present(api,p,s);
 const c=await locate(api,s,p.clip),item=c.item;
 if(p.action==='inspect-speed'){
  const chain=await item.getComponentChain(),timeRemap=[];
  for(let i=0;i<chain.getComponentCount();i++){
   const component=chain.getComponentAtIndex(i);
   if(!/time[ ]?remap/i.test(await component.getMatchName()))continue;
   for(let j=0;j<component.getParamCount();j++){
    const slot=component.getParam(j);
    const row={componentIndex:i,propertyIndex:j,name:slot.displayName};
    try{row.supportsKeys=!!await slot.areKeyframesSupported();row.animated=!!await slot.isTimeVarying();}
    catch{row.detailsUnavailable=true;}
    timeRemap.push(row);
   }
  }
  const clipSpeed=require('./advanced.js').speedCapabilities(api),supported=Object.values(clipSpeed).every(Boolean);
  return {clip:await clipInfo(api,c),clipSpeed,readSpeed:typeof item.getSpeed==='function',readReverse:typeof item.isSpeedReversed==='function',
   timeRemap,angleSwitch:typeof item.createSetMulticamAngleAction==='function',writeSpeed:supported||typeof item.createSetSpeedAction==='function',
   reverseSpeed:supported||typeof item.createSetSpeedReversedAction==='function',canSlip:typeof item.createMoveAction==='function'&&typeof item.createSetInPointAction==='function'&&typeof item.createSetOutPointAction==='function'};
 }
 if(p.action==='transcript'){
  const source=api.ClipProjectItem.cast(await item.getProjectItem()),hasTranscript=await api.Transcript.hasTranscript(source);
  if(!hasTranscript)return {hasTranscript:false,items:[]};
  const value=JSON.parse(await api.Transcript.exportToJSON(source));
  const parts=Array.isArray(value.segments)?value.segments:[];
  check(parts.length||!Object.keys(value).length,'TRANSCRIPT_FORMAT_UNVERIFIED');
  const q=String(p.query||'').toLowerCase(),rows=[];
  for(const part of parts)for(const w of part.words||[])if(!q||String(w.text||'').toLowerCase().includes(q))rows.push(w);
  return {hasTranscript:true,total:rows.length,items:rows.slice(p.offset||0,(p.offset||0)+(p.limit||100))};
 }
 if(p.action==='slip-video'){
  const before=await clipInfo(api,c);
  check(eq(p.guard,before)&&before.speed===1&&!before.reversed,'SLIP_SOURCE_CHANGED');
  const a=()=>item.createSetInPointAction(tick(api,p.inTicks)),b=()=>item.createSetOutPointAction(tick(api,p.outTicks));
  // On Premiere 27 these two trims move the timeline edges as well as the source edges.
  // Move the picture only, by the exact inverse signed offset in the same undo transaction.
  check(typeof item.createMoveAction==='function'&&/^-?\d{1,18}$/.test(p.returnTicks),'SLIP_ACTION_UNAVAILABLE');
  const shift=api.TickTime.createWithTicks(p.returnTicks);
  transaction(project,()=>[...(p.forward?[b(),a()]:[a(),b()]),item.createMoveAction(shift)],'SK Slip Linked Picture');
  const actual=await clipInfo(api,c);
  check(actual.inTicks===p.inTicks&&actual.outTicks===p.outTicks&&actual.startTicks===before.startTicks&&actual.endTicks===before.endTicks&&
    norm(actual.sourcePath)===norm(before.sourcePath),'SLIP_UNVERIFIED');
  return {before,clip:actual};
 }
 if(['inspect-keys','set-keys'].includes(p.action))return keys(api,p,project,s,c);
 if(['inspect-transitions','add-transition','remove-transition','update-transition'].includes(p.action))return transitions(api,p,project,s,c);
 throw Error('INVALID_EDITOR_ACTION');
}
module.exports={execute,keys,transitions,clipInfo};
