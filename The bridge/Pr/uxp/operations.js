'use strict';
// Typed official-UXP operations. No arbitrary JavaScript endpoint.
const norm=s=>{let v=String(s).replace(/\\/g,'/');if(v.startsWith('//?/UNC/'))v='//'+v.slice(8);else if(v.startsWith('//?/'))v=v.slice(4);return v.toLowerCase();};
const near=(a,b)=>Math.abs(a-b)<0.000001;
const equal=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
function assert(ok,code){if(!ok)throw Error(code);}
// Color, MogrtText and MogrtComment are returned directly, not as a Keyframe.
// getValueAtTime is illegal on them. Never mask getStartValue errors with it.
function typedValue(v){
 return !!v&&(typeof v.getText==='function'||typeof v.getComment==='function'||
  [v.red,v.green,v.blue,v.alpha].every(Number.isFinite));
}
async function readStart(prop){
 assert(typeof prop.getStartValue==='function','START_VALUE_UNAVAILABLE');
 const raw=await prop.getStartValue();
 if(!raw||typeof raw!=='object'||typedValue(raw)||raw.value===undefined)return raw;
 return raw.value;
}
async function parameterValue(prop,time,animated=false){
 if(typeof prop.getStartValue==='function'){
  const value=await readStart(prop);
  if(!animated)return value;
  assert(!typedValue(value),'TYPED_KEYFRAMES_UNSUPPORTED');
 }
 return (await prop.getValueAtTime(time)).value;
}
async function context(api,p){
 const project=await api.Project.getActiveProject();
 assert(project&&norm(await project.path)===norm(p.target.projectPath),'PROJECT_TARGET_MISMATCH: '+String(project&&await project.path));
 const sequences=await project.getSequences();
 let sequence=null;for(const s of sequences)if(String(await s.guid).replace(/[{}]/g,'').toLowerCase()===String(p.target.sequenceId).replace(/[{}]/g,'').toLowerCase())sequence=s;
 assert(sequence,'SEQUENCE_TARGET_MISMATCH');return {project,sequence};
}
async function describe(api,item){
 const projectItem=await item.getProjectItem(),clip=await api.ClipProjectItem.cast(projectItem);
 return {sourcePath:await clip.getMediaFilePath(),start:(await item.getStartTime()).seconds,end:(await item.getEndTime()).seconds,inPoint:(await item.getInPoint()).seconds,outPoint:(await item.getOutPoint()).seconds};
}
function matches(actual,expected){return expected&&norm(actual.sourcePath)===norm(expected.sourcePath)&&['start','end','inPoint','outPoint'].every(k=>Number.isFinite(expected[k])&&near(actual[k],expected[k]));}
async function locate(api,sequence,selector){
 assert(selector&&['video','audio'].includes(selector.type)&&Number.isInteger(selector.track)&&selector.track>=0&&Number.isInteger(selector.index)&&selector.index>=0,'INVALID_CLIP_SELECTOR');
 const track=selector.type==='video'?await sequence.getVideoTrack(selector.track):await sequence.getAudioTrack(selector.track);
 assert(track,'TRACK_NOT_FOUND');const items=await track.getTrackItems(api.Constants.TrackItemType.CLIP,false),item=items[selector.index];
 assert(item,'CLIP_NOT_FOUND');const before=await describe(api,item);assert(matches(before,selector.expected),'CLIP_CHANGED');return {item,track,before};
}
function transaction(project,actions,label){let result=false;project.lockedAccess(()=>{result=project.executeTransaction(c=>{for(const action of (typeof actions==='function'?actions():actions))c.addAction(action);},label);});assert(result,'TRANSACTION_FAILED');}
async function components(chain){const out=[];for(let i=0;i<chain.getComponentCount();i++){const c=chain.getComponentAtIndex(i);out.push({index:i,matchName:await c.getMatchName(),name:await c.getDisplayName()});}return out;}
async function effect(api,p){
 if(p.action==='catalog'){
  assert(['video','audio'].includes(p.mediaType)&&typeof p.query==='string'&&p.query.length>0,'FILTER_REQUIRED');
  const names=p.mediaType==='video'?await api.VideoFilterFactory.getMatchNames():await api.AudioFilterFactory.getDisplayNames();
  const filtered=names.filter(n=>n.toLowerCase().includes(p.query.toLowerCase())),offset=p.offset||0,limit=Math.min(p.limit||20,100);
  return {items:filtered.slice(offset,offset+limit),total:filtered.length,nextOffset:offset+limit<filtered.length?offset+limit:null};
 }
 const {project,sequence}=await context(api,p),{item}=await locate(api,sequence,p.clip),chain=await item.getComponentChain(),before=await components(chain);
 if(p.action==='inspect')return {components:before};
 assert(['add','remove','parameters','set'].includes(p.action),'UNKNOWN_EFFECT_ACTION');
 if(p.action==='add'){
  let component;
  if(p.clip.type==='video'){assert((await api.VideoFilterFactory.getMatchNames()).includes(p.matchName),'EFFECT_NOT_FOUND');component=await api.VideoFilterFactory.createComponent(p.matchName);}
  else{assert((await api.AudioFilterFactory.getDisplayNames()).includes(p.displayName),'EFFECT_NOT_FOUND');component=await api.AudioFilterFactory.createComponentByDisplayName(p.displayName,item);}
  const matchName=p.clip.type==='video'?p.matchName:null;
  try{transaction(project,()=>[chain.createAppendComponentAction(component)],'SK Add Effect');}catch(e){throw Error('ADD_TRANSACTION: '+e.message);}
  const refreshed=await locate(api,sequence,p.clip);const after=await components(await refreshed.item.getComponentChain());assert(after.length===before.length+1&&(matchName?after[after.length-1].matchName===matchName:after[after.length-1].name===p.displayName),'EFFECT_INSERT_VERIFY_FAILED');
  if(!p.deferHostSave)assert(await project.save(),'SAVE_FAILED');return {components:after,added:after[after.length-1]};
 }
 assert(Number.isInteger(p.componentIndex)&&p.componentIndex>=0&&p.componentIndex<before.length,'COMPONENT_NOT_FOUND');
 assert(before[p.componentIndex].matchName===p.expectedMatchName,'COMPONENT_CHANGED');const component=chain.getComponentAtIndex(p.componentIndex);
 if(p.action==='remove'){
  assert(p.componentIndex>=2&&!/Motion|Opacity|Time Remap|Volume|Panner/i.test(p.expectedMatchName),'INTRINSIC_EFFECT_PROTECTED');
  transaction(project,()=>[chain.createRemoveComponentAction(component)],'SK Remove Effect');
  const refreshed=await locate(api,sequence,p.clip);const after=await components(await refreshed.item.getComponentChain());assert(after.length===before.length-1,'EFFECT_REMOVE_VERIFY_FAILED');if(!p.deferHostSave)assert(await project.save(),'SAVE_FAILED');return {components:after};
 }
 const params=[];
 for(let i=0;i<component.getParamCount();i++){
  const prop=component.getParam(i),animated=!!await prop.isTimeVarying();
  let value=null;
  try{
   const v=await parameterValue(prop,api.TickTime.createWithSeconds(0),animated);
   if(['number','string','boolean'].includes(typeof v)||Array.isArray(v))value=v;
   else if(v&&[v.red,v.green,v.blue,v.alpha].every(Number.isFinite))value={rgba:[v.red,v.green,v.blue,v.alpha]};
   else if(v&&[v.x,v.y].every(Number.isFinite))value=[v.x,v.y];
  }catch(ignore){}
  params.push({index:i,name:prop.displayName,value,animated});
 }
 if(p.action==='parameters')return {parameters:params};
 assert(Array.isArray(p.parameters)&&p.parameters.length>0&&p.parameters.length<=100,'INVALID_PARAMETERS');const actions=[],seen=new Set();
 for(const change of p.parameters){const prop=component.getParam(change.index),previous=params[change.index];assert(previous&&previous.name===change.name&&!seen.has(change.index),'PARAMETER_CHANGED');seen.add(change.index);assert(!previous.animated,'EXISTING_KEYFRAMES_PROTECTED');assert(['number','boolean','string'].includes(typeof previous.value),'SCALAR_CONTROL_REQUIRED');assert(equal(previous.value,change.expected),'PARAMETER_CHANGED');assert(['number','boolean','string'].includes(typeof change.value)&&(typeof change.value!=='number'||Number.isFinite(change.value)),'UNSUPPORTED_VALUE_TYPE');actions.push(()=>prop.createSetValueAction(prop.createKeyframe(change.value),true));}
 transaction(project,()=>actions.map(make=>make()),'SK Set Effect Parameters');
 const afterChain=await (await locate(api,sequence,p.clip)).item.getComponentChain(),current=afterChain.getComponentAtIndex(p.componentIndex);
 assert(current&&await current.getMatchName()===p.expectedMatchName,'COMPONENT_CHANGED');
 for(const change of p.parameters){const value=await parameterValue(current.getParam(change.index),api.TickTime.createWithSeconds(0));assert(equal(value,change.value),'PARAMETER_VERIFY_FAILED');}
 if(!p.deferHostSave)assert(await project.save(),'SAVE_FAILED');return {changed:p.parameters.length};
}
async function verifyEffect(api,p,receipt){
 const {sequence}=await context(api,p),{item}=await locate(api,sequence,p.clip),chain=await item.getComponentChain();
 if(receipt.components)assert(equal(await components(chain),receipt.components),'EFFECTS_CHANGED');
 if(p.action==='set'){const component=chain.getComponentAtIndex(p.componentIndex);assert(await component.getMatchName()===p.expectedMatchName,'COMPONENT_CHANGED');for(const v of p.parameters)assert(equal(await parameterValue(component.getParam(v.index),api.TickTime.createWithSeconds(0)),v.value),'PARAMETER_CHANGED');}
 return {verified:true};
}
async function exportFrames(api,p){
 const {sequence}=await context(api,p),before=await sequence.getPlayerPosition(),frames=[];
 try{for(const f of p.frames){const file=String(f.outputPath).split('/').join(String.fromCharCode(92)),separator=file.lastIndexOf(String.fromCharCode(92)),directory=file.slice(0,separator);
  assert(await api.Exporter.exportSequenceFrame(sequence,api.TickTime.createWithSeconds(f.seconds),file.slice(separator+1),directory,p.width,p.height),'FRAME_EXPORT_FAILED');
  frames.push({seconds:f.seconds,outputPath:f.outputPath});
 }
 }finally{
  const pos=await sequence.getPlayerPosition();
  if(pos.seconds!==before.seconds){
   assert(typeof sequence.setPlayerPosition==='function','FRAME_PLAYHEAD_CHANGED');
   await sequence.setPlayerPosition(before);
   assert((await sequence.getPlayerPosition()).seconds===before.seconds,'FRAME_PLAYHEAD_RESTORE_FAILED');
  }
 }
 const after=await sequence.getPlayerPosition();return {frames,playheadBefore:before.seconds,playheadAfter:after.seconds};
}
async function activateSequence(api,p){const {project,sequence}=await context(api,p),active=await project.getActiveSequence(),id=active?String(await active.guid).replace(/[{}]/g,'').toLowerCase():'';assert(id===p.expectedActiveSequenceId.replace(/[{}]/g,'').toLowerCase(),'ACTIVE_SEQUENCE_CHANGED');assert(await project.openSequence(sequence),'SEQUENCE_OPEN_FAILED');const after=await project.getActiveSequence();assert(after&&String(await after.guid).replace(/[{}]/g,'').toLowerCase()===p.target.sequenceId.replace(/[{}]/g,'').toLowerCase(),'SEQUENCE_ACTIVATION_VERIFY_FAILED');return {sequenceId:p.target.sequenceId,previousSequenceId:id,screenControl:false};}
module.exports={typedValue,readStart,parameterValue,activateSequence,exportFrames,effect,verifyEffect,context,locate,describe,matches,transaction,norm};
