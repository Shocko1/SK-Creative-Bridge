'use strict';
const {locate,transaction,readStart,parameterValue}=require('./operations.js');
const {projectFor,lookup,sequenceInfo}=require('./library.js');
const eq=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
function check(ok,code){if(!ok)throw Error(code);}
function pack(value){
 if(typeof value==='number'&&Number.isFinite(value)||['boolean','string'].includes(typeof value))return value;
 if(Array.isArray(value)&&value.length===2&&value.every(Number.isFinite))return {point:value.slice()};
 if(value&&[value.x,value.y].every(Number.isFinite))return {point:[value.x,value.y]};
 if(value&&[value.red,value.green,value.blue,value.alpha].every(Number.isFinite))return {rgba:[value.red,value.green,value.blue,value.alpha]};
 throw Error('NONPORTABLE_CONTROL');
}
function unpack(api,v){
 if(v&&Array.isArray(v.point)&&v.point.length===2&&v.point.every(Number.isFinite))return new api.PointF(...v.point);
 if(v&&Array.isArray(v.rgba)&&v.rgba.length===4&&v.rgba.every(a=>Number.isFinite(a)&&a>=0&&a<=1))return new api.Color(...v.rgba);
 check(['number','string','boolean'].includes(typeof v),'INVALID_EFFECT_VALUE');return pack(v);
}
function numberTicks(v){
 const n=Number(v.ticks);
 check(Number.isSafeInteger(n),'KEY_TIME_TOO_LARGE');return n;
}
function near(a,b){
 if(typeof a==='number'&&typeof b==='number')return Math.abs(a-b)<.00001;
 if(!a||!b||typeof a!=='object'||typeof b!=='object')return eq(a,b);
 return Object.keys(a).length===Object.keys(b).length&&Object.keys(a).every(k=>near(a[k],b[k]));
}
async function readText(value){
 check(value&&typeof value.getText==='function','MOGRT_TEXT_CONTROL_REQUIRED');
 const data={uniform:typeof value.isUniformStyling==='function'?await value.isUniformStyling():null};
 for(const [key,method] of Object.entries({text:'getText',fontName:'getFontName',fontSize:'getFontSize',bold:'getFauxBold',italic:'getFauxItalic',allCaps:'getAllCaps',smallCaps:'getSmallCaps',fontNameEditable:'isFontNameEditable',fontSizeEditable:'isFontSizeEditable',styleEditable:'isFauxStylesEditable'})){
  // Premiere throws if the styling getters are used on a multi-run text value.
  if(data.uniform!==true&&['fontName','fontSize','bold','italic','allCaps','smallCaps'].includes(key)){data[key]=null;continue;}
  data[key]=typeof value[method]==='function'?await value[method]():null;
 }
 return data;
}
async function textTarget(api,sequence,clip){
 if(clip.expected?.sourcePath!=='')return (await locate(api,sequence,clip)).item;
 check(clip.type==='video','NATIVE_GRAPHICS_VIDEO_REQUIRED');
 const lane=await sequence.getVideoTrack(clip.track),items=await lane.getTrackItems(api.Constants.TrackItemType.CLIP,false);
 const item=items[clip.index];
 check(item,'TEXT_ITEM_MISSING');
 for(const [k,fn] of Object.entries({startTicks:'getStartTime',endTicks:'getEndTime',inPointTicks:'getInPoint',outPointTicks:'getOutPoint'}))
  check(String((await item[fn]()).ticks)===clip.expected[k],'TEXT_GRAPHIC_CHANGED');
 return item;
}
async function text(api,sequence,project,{clip,edit:e,write,guard}){
 const resolve=async()=>{
  const item=await textTarget(api,sequence,clip),chain=await item.getComponentChain();
  const fx=chain.getComponentAtIndex(e.componentIndex),prop=fx&&fx.getParam(e.propertyIndex);
  check(prop,'TEXT_PARAMETER_MISSING');
  return {prop,identity:{matchName:await fx.getMatchName(),property:prop.displayName,animated:!!await prop.isTimeVarying()}};
 };
 const {prop,identity}=await resolve(),value=await readStart(prop);
 const state={...identity,...await readText(value)};
 if(!write)return state;
 const flatten=state.uniform===false&&e.collapseStyles===true&&typeof e.text==='string'&&['fontName','fontSize','bold','italic','smallCaps','allCaps'].every(k=>e[k]===undefined);
 check(eq(state,guard)&&!state.animated&&(state.uniform===true||flatten),'TEXT_STYLING_OR_VALUE_CHANGED');
 const updates={text:'setText',fontName:'setFontName',fontSize:'setFontSize',bold:'setFauxBold',italic:'setFauxItalic',allCaps:'setAllCaps',smallCaps:'setSmallCaps'};
 const keys=Object.keys(updates).filter(k=>e[k]!==undefined);
 check(keys.length,'TEXT_UPDATE_REQUIRED');
 for(const k of keys){
  check(k==='text'||(k==='fontName'?state.fontNameEditable:k==='fontSize'?state.fontSizeEditable:state.styleEditable),'TEXT_CONTROL_LOCKED');
  check(typeof value[updates[k]]==='function','TEXT_CONTROL_UNAVAILABLE');
 }
 for(const k of keys)check(await value[updates[k]](e[k])!==false,'TEXT_CONTROL_REJECTED');
 transaction(project,()=>[prop.createSetValueAction(prop.createKeyframe(value),true)],'SK Edit Text');
 // A graphics refresh can invalidate every handle, including the edited value.
 // Retry only reads. A changed target must fail immediately, without another edit.
 let failure;
 for(const delay of [0,100,300,600]){
  if(delay)await new Promise(resolve=>setTimeout(resolve,delay));
  const current=await resolve();
  check(eq(current.identity,identity),'TEXT_PARAMETER_CHANGED');
  try{
   const after={...identity,...await readText(await readStart(current.prop))};
   check(after.uniform===true,flatten?'TEXT_COLLAPSE_READBACK_FAILED':'TEXT_READBACK_FAILED');
   for(const k of Object.keys(updates)){
    if(flatten&&k!=='text')continue;
    check(near(after[k],e[k]===undefined?state[k]:e[k]),'TEXT_READBACK_FAILED');
   }
   return after;
  }catch(err){failure=err;}
 }
 throw failure;
}
function transcriptWords(data){
 check(Array.isArray(data.segments),'INVALID_TRANSCRIPT');
 const words=[];
 for(const s of data.segments){
  check(Array.isArray(s.words),'INVALID_SEGMENT');
  for(const w of s.words){
   check(w&&typeof w.text==='string'&&Number.isFinite(w.start)&&Number.isFinite(w.duration)&&w.duration>=0,'INVALID_TRANSCRIPT_WORD');
   words.push({text:w.text,start:w.start,duration:w.duration});
  }
 }
 return words;
}
async function transcript(api,item,e,project,write,guard,data){
 const t=api.Transcript,source=await api.ClipProjectItem.cast(await item.getProjectItem());
 check(source&&t&&typeof t.hasTranscript==='function','TRANSCRIPT_API_MISSING');
 const decode=api.TextSegments&&api.TextSegments.exportToJSON;
 const read=async()=>{
  const current=await api.ClipProjectItem.cast(await item.getProjectItem());
  check(current,'TRANSCRIPT_MASTER_UNAVAILABLE');
  const present=!!await t.hasTranscript(current),v=present?JSON.parse(await t.exportToJSON(current)):null;
  return {hasTranscript:present,words:v?transcriptWords(v):[],languagePack:e.locale?!!await t.isLanguagePackAvailable(e.locale):null,
   canReplace:typeof decode==='function',canImport:typeof t.importFromJSON==='function'&&typeof t.createImportTextSegmentsAction==='function'};
 };
 const state=await read();
 if(!write)return state;
 check(eq(state,guard)&&state.canImport,'TRANSCRIPT_CHANGED');
 check(!state.hasTranscript||e.replaceTranscript===true,'TRANSCRIPT_REPLACEMENT_NOT_AUTHORIZED');
 check(!state.hasTranscript||state.canReplace,'TRANSCRIPT_REPLACEMENT_PROOF_UNAVAILABLE');
 const expected=transcriptWords(data);
 check(expected.length>0,'EMPTY_TRANSCRIPT');
 const serialized=JSON.stringify(data);
 // Keep the Adobe text-segment object inside the locked synchronous callback.
 // Some builds report success for empty segment imports, even on replacement.
 transaction(project,()=>{
  const input=t.importFromJSON(serialized);
  check(input&&typeof input.then!=='function','TRANSCRIPT_PARSE_REJECTED');
  if(state.hasTranscript){
   const exported=api.TextSegments.exportToJSON(input);
   check(typeof exported==='string'&&near(expected,transcriptWords(JSON.parse(exported))),'TRANSCRIPT_REPLACEMENT_PROOF_UNAVAILABLE');
  }
  const action=t.createImportTextSegmentsAction(input,source);
  check(action,'TRANSCRIPT_ACTION_UNAVAILABLE');
  return [action];
 },'SK Import Transcript');
 let after;
 for(const delay of [0,120,480,1200]){
  if(delay)await new Promise(resolve=>setTimeout(resolve,delay));
  after=await read();
  if(after.hasTranscript&&near(expected,after.words))return after;
 }
 throw Error(after.hasTranscript?'TRANSCRIPT_READBACK_FAILED':'TRANSCRIPT_IMPORT_NOT_COMMITTED');
}
async function effectState(api,item,sequence){
 const chain=await item.getComponentChain(),first=await item.getInPoint(),end=await item.getOutPoint();
 const fx=[],settings=await sequenceInfo(sequence);
 for(let i=0;i<chain.getComponentCount();i++){
  const c=chain.getComponentAtIndex(i),parameters=[];
  for(let j=0;j<c.getParamCount();j++){
   const prop=c.getParam(j),slot={index:j,name:prop.displayName,units:null};
   try{
    slot.animated=!!await prop.isTimeVarying();
    if(slot.animated){
     const times=await prop.getKeyframeListAsTickTimes();
     check(times&&times.length&&times.length<=2000,'KEYS_NOT_PORTABLE');
     slot.keys=[];
     for(const t of times){
      const k=await prop.getKeyframePtr(t),mode=k&&typeof k.getTemporalInterpolationMode==='function'?await k.getTemporalInterpolationMode():null;
      check(Number.isInteger(mode),'KEY_INTERPOLATION_UNAVAILABLE');
      slot.keys.push({offsetTicks:String(numberTicks(t)-numberTicks(first)),value:pack(await parameterValue(prop,t,true)),interpolation:mode});
     }
    }else slot.value=pack(await parameterValue(prop,first));
   }catch{slot.unreadable=true;delete slot.keys;delete slot.value;}
   parameters.push(slot);
  }
  const matchName=await c.getMatchName(),name=await c.getDisplayName();
  fx.push({index:i,matchName,name,version:null,intrinsic:/^(?:AE\.)?(?:ADBE )?(?:Motion|Opacity|Time Remapping|Volume|Panner|Channel Volume)$|^Internal |^Graphic Parameters|^AE\.ADBE Text/i.test(matchName)||/^(?:Motion|Opacity|Time Remapping|Volume|Panner|Channel Volume)$/i.test(name),parameters});
 }
 return {effects:fx,geometry:{width:settings.width,height:settings.height,fps:settings.fps,durationTicks:String(numberTicks(end)-numberTicks(first))}};
}
async function applyValue(api,prop,data,start){
 if(data.animated){
  const actions=[()=>prop.createSetTimeVaryingAction(true)];
  for(const row of data.keys){
   const t=start+Number(row.offsetTicks);
   check(Number.isSafeInteger(t)&&t>=0,'EFFECT_KEY_OUT_OF_RANGE');
   const key=prop.createKeyframe(unpack(api,row.value));
   key.position=api.TickTime.createWithTicks(String(t));
   check(typeof key.setTemporalInterpolationMode==='function'&&await key.setTemporalInterpolationMode(row.interpolation)!==false,'INTERPOLATION_UNAVAILABLE');
   actions.push(()=>prop.createAddKeyframeAction(key));
  }
  return actions;
 }
 return [()=>prop.createSetValueAction(prop.createKeyframe(unpack(api,data.value)),true)];
}
async function changeEffects(api,item,sequence,project,p){
 const e=p.edit,chain=await item.getComponentChain(),before=await effectState(api,item,sequence);
 if(!p.write)return before;
 check(eq(before,p.guard),'EFFECTS_CHANGED');
 const actions=[],list=before.effects.slice(),base=list.length;
 if(e.mode==='reorder-effects'){
  const first=Math.min(...e.order),last=first+e.order.length-1;
  check(first>=0&&last<base&&e.order.every(i=>i>=first&&i<=last)&&new Set(e.order).size===e.order.length&&!list.slice(first,last+1).some(v=>v.intrinsic),'ONLY_CONTIGUOUS_NONINTRINSIC_EFFECTS_MAY_MOVE');
  const tail=last===base-1;
  check(tail||typeof chain.createInsertComponentAction==='function','MID_CHAIN_INSERT_UNAVAILABLE');
  const refs=list.map((_,i)=>chain.getComponentAtIndex(i));
  for(let i=last;i>=first;i--)actions.push(()=>chain.createRemoveComponentAction(refs[i]));
  for(const [offset,j] of e.order.entries())actions.push(()=>tail?chain.createAppendComponentAction(refs[j]):chain.createInsertComponentAction(refs[j],first+offset));
  list.splice(first,e.order.length,...e.order.map((j,index)=>({...list[j],index:first+index})));
 }else if(e.mode==='bypass-effect'){
  const fx=list[e.componentIndex],bypass=fx&&fx.parameters.find(p=>/^bypass$/i.test(p.name));
  check(fx&&!fx.intrinsic&&bypass&&!bypass.animated&&[true,false,0,1].includes(bypass.value),'BYPASS_NOT_EXPOSED');
  bypass.value=typeof bypass.value==='number'?Number(e.bypass):e.bypass;
  actions.push(...await applyValue(api,chain.getComponentAtIndex(fx.index).getParam(bypass.index),bypass,0));
 }else{
  check(e.mode==='apply-chain'&&p.data?.format==='sk-effects-v1'&&p.data.type===p.clip.type,'EFFECT_RECIPE_REQUIRED');
  const start=numberTicks(await item.getInPoint()),filters=[];
  // A factory produces VideoFilterComponent/AudioFilterComponent handles.
  // Only the mounted Component exposes match names and parameter access.
  for(const fx of p.data.effects){
   check(!fx.intrinsic,'INTRINSIC_EFFECT_PROTECTED');
   const filter=p.clip.type==='video'?await api.VideoFilterFactory.createComponent(fx.matchName):await api.AudioFilterFactory.createComponentByDisplayName(fx.name,item);
   check(filter,'EFFECT_NOT_FOUND');filters.push(filter);
  }
  check(filters.length>0&&filters.length<=32,'EFFECT_ACTION_COUNT');
  const beforeMount=await locate(api,sequence,p.clip);
  check(eq(await effectState(api,beforeMount.item,sequence),p.guard),'EFFECTS_CHANGED');
  const install=await beforeMount.item.getComponentChain();
  transaction(project,()=>filters.map(filter=>install.createAppendComponentAction(filter)),'SK Append Effect Chain');
  item=(await locate(api,sequence,p.clip)).item;
  const mounted=await item.getComponentChain();
  check(mounted.getComponentCount()===base+filters.length,'EFFECT_COUNT_CHANGED');
  for(const [i,fx] of p.data.effects.entries()){
   const c=mounted.getComponentAtIndex(base+i);
   check(c&&await c.getMatchName()===fx.matchName&&c.getParamCount()===fx.parameters.length,'EFFECT_VERSION_MISMATCH');
   for(const row of fx.parameters){
    const prop=c.getParam(row.index);
    check(prop&&prop.displayName===row.name,'EFFECT_PARAMETER_CHANGED');
    if(row.unreadable){check(e.allowMissingControls,'UNREADABLE_CONTROL');continue;}
    if(row.animated)check(await prop.areKeyframesSupported(),'KEYFRAMES_UNSUPPORTED');
    else if(!await prop.isTimeVarying()&&near(pack(await parameterValue(prop,await item.getInPoint())),row.value))continue;
    actions.push(...await applyValue(api,prop,row,start));
   }
   list.push({...fx,index:list.length});
  }
 }
 check((actions.length>0||e.mode==='apply-chain')&&actions.length<5000,'EFFECT_ACTION_COUNT');
 if(actions.length)transaction(project,()=>actions.map(fn=>fn()),'SK Edit Effect Chain');
 const result=await effectState(api,(await locate(api,sequence,p.clip)).item,sequence);
 check(result.effects.length===list.length,'EFFECT_COUNT_CHANGED');
 for(let i=0;i<list.length;i++){
  const expected=list[i],actual=result.effects[i];
  check(expected.matchName===actual.matchName&&actual.parameters.length===expected.parameters.length,'EFFECT_ORDER_CHANGED');
  for(const row of expected.parameters)if(!row.unreadable)check(near(row,actual.parameters[row.index]),'EFFECT_VALUE_UNVERIFIED');
 }
 return result;
}
function speedCapabilities(api){
 const found={selection:false,options:false,speedAction:false};
 try{found.selection=typeof api.TrackItemSelection.createWithTrackItems==='function';}catch{}
 try{found.options=typeof api.ClipSpeedOptions==='function';}catch{}
 try{found.speedAction=typeof api.ClipSpeed.createSetClipSpeedAction==='function';}catch{}
 return found;
}
async function changeSpeed(api,project,sequence,p){
 const caps=speedCapabilities(api);
 if(!caps.selection||!caps.options||!caps.speedAction){
  check(!p.write,'CLIP_SPEED_API_UNAVAILABLE');
  return {supported:false,capabilities:caps,reason:'CLIP_SPEED_API_UNAVAILABLE'};
 }
 const w=p.work;
 check(w.rate>=.01&&w.rate<=100&&typeof w.reversed==='boolean'&&w.rippleEdit===false&&p.clips.length>=1&&p.clips.length<=32,'SPEED_REQUEST_INVALID');
 const items=[],rows=[],frameRate=await (await sequence.getSettings()).getVideoFrameRate();
 let duration;
 for(const clip of p.clips){
  const {item}=await locate(api,sequence,clip),oldDuration=await item.getDuration();
  const speed=await item.getSpeed(),reversed=!!await item.isSpeedReversed();
  check(Number.isFinite(speed)&&speed>0&&oldDuration.seconds>0,'SPEED_SOURCE_INVALID');
  const target=oldDuration.multiply(speed/w.rate).alignToNearestFrame(frameRate);
  check(String(target.ticks)===w.durationTicks,'SPEED_DURATION_CHANGED');
  duration=target;
  const chain=await item.getComponentChain();
  for(let i=0;i<chain.getComponentCount();i++){
   const c=chain.getComponentAtIndex(i);
   if(!/time[ ]?remap/i.test(await c.getMatchName()))continue;
   for(let j=0;j<c.getParamCount();j++){
    const prop=c.getParam(j);
    if(await prop.isTimeVarying())check((await prop.getKeyframeListAsTickTimes()).length===0,'EXISTING_TIME_REMAP_KEYS');
   }
  }
  items.push(item);rows.push({speed,reversed,durationTicks:String(oldDuration.ticks),startTicks:String((await item.getStartTime()).ticks),
   endTicks:String((await item.getEndTime()).ticks),inTicks:String((await item.getInPoint()).ticks),outTicks:String((await item.getOutPoint()).ticks)});
 }
 const guard={supported:true,capabilities:caps,rows};
 if(!p.write)return guard;
 check(eq(p.guard,guard),'SPEED_TARGET_CHANGED');
 // One selection and one non-ripple native action for the complete aligned group.
 transaction(project,()=>{
  const group=api.TrackItemSelection.createWithTrackItems(items);
  const options=new api.ClipSpeedOptions().setSpeed(w.rate).setDuration(duration)
   .setReverseSpeed(w.reversed).setMaintainAudioPitch(w.maintainAudioPitch).setRippleEdit(false);
  const action=api.ClipSpeed.createSetClipSpeedAction(group,options);
  check(action,'SPEED_ACTION_UNAVAILABLE');return [action];
 },'SK Change Clip Speed');
 const readback=[];
 for(const [k,clip] of p.clips.entries()){
  const expected={...clip.expected,end:Number(w.endTicks)/254016000000};
  const {item}=await locate(api,sequence,{...clip,expected});
  const result={rate:await item.getSpeed(),reversed:!!await item.isSpeedReversed(),
   durationTicks:String((await item.getDuration()).ticks),startTicks:String((await item.getStartTime()).ticks),
   endTicks:String((await item.getEndTime()).ticks),inTicks:String((await item.getInPoint()).ticks),outTicks:String((await item.getOutPoint()).ticks)};
  check(Math.abs(result.rate-w.rate)<1e-6&&result.reversed===w.reversed&&result.startTicks===w.startTicks&&result.endTicks===w.endTicks&&
   result.durationTicks===w.durationTicks&&result.inTicks===rows[k].inTicks&&result.outTicks===rows[k].outTicks,'SPEED_READBACK_MISMATCH');
  readback.push(result);
 }
 return {rate:w.rate,reversed:w.reversed,readback,maintainAudioPitchRequested:w.maintainAudioPitch};
}
async function execute(api,p){
 const e=p.edit,project=await projectFor(api,{projectPath:p.target.projectPath}),sequence=await lookup(api,project,p.target.sequenceId);
 const active=await project.getActiveSequence();
 check(active&&String(active.guid).toLowerCase()===String(sequence.guid).toLowerCase(),'ACTIVE_SEQUENCE_CHANGED');
 if(e.mode==='speed')return changeSpeed(api,project,sequence,p);
 if(e.mode==='track-name'){
  const track=e.type==='video'?await sequence.getVideoTrack(e.track):await sequence.getAudioTrack(e.track);
  check(track&&typeof track.createSetNameAction==='function','TRACK_NAME_UNAVAILABLE');
  const before={name:track.name};
  if(!p.write)return before;
  check(eq(before,p.guard),'TRACK_CHANGED');
  transaction(project,()=>[track.createSetNameAction(e.name)],'SK Rename Track');
  check(track.name===e.name,'TRACK_NAME_UNVERIFIED');
  return {name:track.name};
 }
 if(e.mode==='text')return text(api,sequence,project,p);
 const {item}=await locate(api,sequence,p.clip);
 if(e.mode==='transcript')return transcript(api,item,e,project,p.write,p.guard,p.data);
 if(e.mode==='label'){
  const source=await item.getProjectItem(),before={label:await source.getColorLabelIndex(),sourceName:source.name};
  if(!p.write)return before;
  check(eq(before,p.guard),'LABEL_CHANGED');
  transaction(project,()=>[source.createSetColorLabelAction(e.label)],'SK Change Source Label');
  check(await source.getColorLabelIndex()===e.label,'LABEL_UNVERIFIED');
  return {...before,label:e.label};
 }
 check(['effects','apply-chain','bypass-effect','reorder-effects'].includes(e.mode),'UNKNOWN_ADVANCED_ACTION');
 return changeEffects(api,item,sequence,project,p);
}
module.exports={execute,readText,transcriptWords,pack,unpack,effectState,near,speedCapabilities,changeSpeed,transcript};
