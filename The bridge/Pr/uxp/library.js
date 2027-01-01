'use strict';
// Typed project APIs. All matching uses GUIDs and physical paths, never tab order or display names.
const {norm,transaction}=require('./operations.js');
function publicPath(value){
 const s=String(value);
 if(/^\\\\\?\\[A-Za-z]:\\/.test(s))return s.slice(4);
 if(/^\\\\\?\\UNC\\/i.test(s))return '\\\\'+s.slice(8);
 return s;
}
function ensure(ok,code){if(!ok)throw Error(code);}
function id(v){
 const s=String(v).replace(/[{}]/g,'').toLowerCase();
 ensure(/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(s)&&/[1-9a-f]/.test(s),'INVALID_DOCUMENT_GUID');
 return s;
}
async function projectFor(api,p){
 const current=await api.Project.getActiveProject();
 ensure(current&&norm(current.path)===norm(p.projectPath),'PROJECT_TARGET_MISMATCH');
 const key=id(current.guid);
 if(p.projectGuid)ensure(key===id(p.projectGuid),'PROJECT_ID_CHANGED');
 const ref=await api.Project.getProject(current.guid);
 ensure(ref&&norm(ref.path)===norm(p.projectPath)&&key===id(ref.guid),'PROJECT_LOOKUP_FAILED');
 return ref;
}
async function lookup(api,pr,sequenceId){
 const s=await pr.getSequence(api.Guid.fromString(id(sequenceId)));
 ensure(s&&id(s.guid)===id(sequenceId),'SEQUENCE_TARGET_MISMATCH');return s;
}
function tick(t){ensure(t&&/^-?\d+$/.test(String(t.ticks)),'TICKS_UNAVAILABLE');return String(t.ticks)}
const extraSettings=['maximumBitDepth','maxRenderQuality','compositeInLinearColor','editingMode','previewCodec','previewFileFormat','videoFieldType','audioDisplayFormat','videoDisplayFormat'];
const method=(kind,k)=>kind+k[0].toUpperCase()+k.slice(1);
async function readExtra(settings){
 const out={};
 for(const key of [...extraSettings,'audioChannelCount','audioChannelType']){
  const name=method('get',key);
  if(typeof settings[name]==='function')try{const v=await settings[name]();
   if(['audioDisplayFormat','videoDisplayFormat'].includes(key)&&v&&Number.isInteger(v.type))out[key]=v.type;
   else if(['string','boolean','number'].includes(typeof v))out[key]=v;}catch{}
 }
 if(typeof settings.getPreviewFrameRect==='function')try{const r=await settings.getPreviewFrameRect();out.previewWidth=r.width;out.previewHeight=r.height;}catch{}
 return out;
}
function settingsSupport(s,settings,values){
 const names={width:'videoFrameRect',height:'videoFrameRect',audioRate:'audioSampleRate',fps:'videoFrameRate',
  pixelAspect:'videoPixelAspectRatio',previewWidth:'previewFrameRect',previewHeight:'previewFrameRect'};
 const writable=[],unavailable={};
 for(const key of [...Object.keys(names),...extraSettings,'zeroTicks','audioChannelCount','audioChannelType']){
  const name=names[key]||key,owner=key==='zeroTicks'?s:settings;
  const write=key==='zeroTicks'?'createSetZeroPointAction':method('set',name);
  if(values[key]===undefined||values[key]===null)unavailable[key]='readUnavailable';
  else if(['audioChannelCount','audioChannelType'].includes(key)||typeof owner[write]!=='function')unavailable[key]='readOnly';
  else if(key!=='zeroTicks'&&typeof s.createSetSettingsAction!=='function')unavailable[key]='commitUnavailable';
  else writable.push(key);
 }
 return {writable,unavailable,paired:[['width','height'],['previewWidth','previewHeight']],requiresReadback:true};
}
async function sequenceInfo(s){
 const settings=await s.getSettings(),rect=await settings.getVideoFrameRect();
 const fps=await settings.getVideoFrameRate(),rate=await settings.getAudioSampleRate();
 const values={...await readExtra(settings),sequenceId:id(s.guid),name:s.name,width:rect.width,height:rect.height,fps:Number(fps.value),audioRate:Number(rate.value),
  pixelAspect:await settings.getVideoPixelAspectRatio(),videoTracks:await s.getVideoTrackCount(),audioTracks:await s.getAudioTrackCount(),
  captionTracks:await s.getCaptionTrackCount(),zeroTicks:tick(await s.getZeroPoint()),endTicks:tick(await s.getEndTime()),
  ticksPerFrame:String(await s.getTimebase())};
 return {...values,settingsSupport:settingsSupport(s,settings,values)};
}
async function index(api,project){
 const sequences=[],list=await project.getSequences(),active=await project.getActiveSequence();
 for(const s of list){
  ensure(sequences.length<2000,'TOO_MANY_SEQUENCES');
  sequences.push({sequenceId:id(s.guid),name:s.name});
 }
 return {projectPath:publicPath(project.path),projectGuid:id(project.guid),activeSequenceId:active?id(active.guid):null,sequences};
}
async function restoreTab(api,project,previous,allowed){
 if(!previous)return true;
 const now=await project.getActiveSequence(),ref=now?id(now.guid):null;
 if(ref===previous)return true;
 if(!ref||!allowed.includes(ref))return false;
 const previousItem=await lookup(api,project,previous);
 if(!await project.setActiveSequence(previousItem))return false;
 return id((await project.getActiveSequence()).guid)===previous;
}
async function settingsActions(api,s,p){
 const fields=p.settings,settings=await s.getSettings(),out=[];
 for(const key of extraSettings)if(fields[key]!==undefined){
  const fn=method('set',key),get=method('get',key);
  ensure(typeof settings[fn]==='function'&&typeof settings[get]==='function','SETTING_UNAVAILABLE_'+key);
  const current=await settings[get]();
  let input=fields[key];
  if(['audioDisplayFormat','videoDisplayFormat'].includes(key)&&current&&Number.isInteger(current.type)){
   ensure(typeof api.TimeDisplay==='function'&&Number.isInteger(input),'TIME_DISPLAY_UNAVAILABLE');
   input=new api.TimeDisplay();input.type=fields[key];
   ensure(input.type===fields[key],'TIME_DISPLAY_UNVERIFIED');
  }else ensure(typeof current===typeof input,'SETTING_TYPE_UNVERIFIED_'+key);
  ensure(await settings[fn](input),'SETTING_REJECTED_'+key);
 }
 if(fields.previewWidth!==undefined){
  const rect=new api.RectF();rect.width=fields.previewWidth;rect.height=fields.previewHeight;
  ensure(await settings.setPreviewFrameRect(rect),'PREVIEW_SIZE_REJECTED');
 }
 if(fields.width!==undefined){
  const rect=new api.RectF();rect.width=fields.width;rect.height=fields.height;
  ensure(await settings.setVideoFrameRect(rect),'FRAME_SIZE_REJECTED');
 }
 if(fields.fps!==undefined)ensure(await settings.setVideoFrameRate(api.FrameRate.createWithValue(fields.fps)),'FRAME_RATE_REJECTED');
 if(fields.audioRate!==undefined)ensure(await settings.setAudioSampleRate(api.FrameRate.createWithValue(fields.audioRate)),'SAMPLE_RATE_REJECTED');
 if(fields.pixelAspect!==undefined)ensure(await settings.setVideoPixelAspectRatio(fields.pixelAspect),'PIXEL_ASPECT_REJECTED');
 if(Object.keys(fields).some(key=>key!=='zeroTicks'))out.push(()=>s.createSetSettingsAction(settings));
 if(fields.zeroTicks!=null)out.push(()=>s.createSetZeroPointAction(api.TickTime.createWithTicks(fields.zeroTicks)));
 return ()=>out.map(fn=>fn());
}
// An epoch is valid only for this live worker and this uninterrupted project session.
// Dirty events include manual changes outside SK. Unrelated project events safely invalidate it.
let epoch=0,watching=false;
const changed=()=>{epoch++};
function watch(api){
 if(watching)return;
 const types=api.Constants.ProjectEvent,events=api.EventManager;
 ensure(types&&types.DIRTY!=null&&types.CLOSED!=null&&types.OPENED!=null&&typeof events?.addGlobalEventListener==='function','CHANGE_WATCH_UNAVAILABLE');
 for(const key of ['DIRTY','CLOSED','OPENED']){
  ensure(events.addGlobalEventListener(types[key],changed,true)!==false,'CHANGE_WATCH_UNAVAILABLE');
 }
 watching=true;
}
const instance=String(Date.now())+'-'+Math.random().toString(16).slice(2);
async function proof(api,project){
 watch(api);
 const current=await project.getActiveSequence();
 ensure(current,'ACTIVE_SEQUENCE_REQUIRED');
 return {instance,epoch,documentId:id(project.guid),sequenceId:id(current.guid)};
}
// These operations are reachable only from the bridge's saved-project controller.
// An unsaved, untitled document must never be confused with Home.
async function documentState(api){
 const active=await api.Project.getActiveProject();
 if(active==null)return {home:true,unsavedDocument:false,projectPath:null,documentId:null};
 if(!active.path)return {home:false,unsavedDocument:true,projectPath:null,documentId:null};
 return {home:false,unsavedDocument:false,projectPath:publicPath(active.path),documentId:id(active.guid)};
}
async function closeSaved(api,p){
 ensure(p.projectGuid&&p.projectPath,'PROJECT_ID_REQUIRED');
 const project=await projectFor(api,p);
 const options=new api.CloseProjectOptions();
 options.setIsAppBeingPreparedToQuit(false);
 options.setPromptIfDirty(true);
 options.setShowCancelButton(true);
 options.setSaveWorkspace(false);
 ensure(options.promptIfDirty===true&&options.showCancelButton===true&&options.isAppBeingPreparedToQuit===false,
  'CLOSE_OPTIONS_UNVERIFIED');
 const before=await documentState(api);
 ensure(before.documentId===id(p.projectGuid)&&norm(before.projectPath)===norm(p.projectPath),'PROJECT_ID_CHANGED');
 const closed=await project.close(options);
 ensure(closed===true,'PROJECT_CLOSE_NOT_CONFIRMED');
 const after=await documentState(api);
 ensure(!after.unsavedDocument&&after.documentId!==before.documentId&&(!after.projectPath||
    norm(after.projectPath)!==norm(before.projectPath)),'PROJECT_STILL_OPEN');
 return {ok:true,closed:true,adapter:'UXP.Project.close',documentId:before.documentId,after};
}
async function execute(api,p){
 if(p.action==='document-state')return documentState(api);
 if(p.action==='close-saved')return closeSaved(api,p);
 if(p.action==='create-from-home'){
  ensure((await documentState(api)).home,'CLOSE_EXISTING_PROJECT_FIRST');
  const project=await api.Project.createProject(p.projectPath);
  ensure(project&&project.path&&norm(project.path)===norm(p.projectPath),'NEW_PROJECT_UNVERIFIED');
  const current=await documentState(api);
  ensure(id(project.guid)===current.documentId&&norm(current.projectPath)===norm(p.projectPath),'PROJECT_ID_CHANGED');
  return current;
 }
 if(p.action==='open-from-home'){
  // The adapter also checked app.projects, including an untitled project.
  ensure((await documentState(api)).home,'CLOSE_EXISTING_PROJECT_FIRST');
  const opts=new api.OpenProjectOptions();
  opts.setShowConvertProjectDialog(false);opts.setShowLocateFileDialog(false);
  opts.setShowWarningDialog(false);opts.setAddToMRUList(false);
  const next=await api.Project.open(p.projectPath,opts);
  ensure(next&&norm(next.path)===norm(p.projectPath),'PROJECT_OPEN_UNVERIFIED');
  const active=await projectFor(api,{...p,projectGuid:id(next.guid)});
  return {documentId:id(active.guid),projectPath:publicPath(active.path)};
 }
 const project=await projectFor(api,p);
 if(p.action==='saved-boundary')return proof(api,project);
 const before=await index(api,project);
 if(p.action==='index')return before;
 const seq=p.sequenceId?await lookup(api,project,p.sequenceId):null;
 if(p.action==='inspect')return {...before,sequence:await sequenceInfo(seq)};
 if(p.action==='open-library'){
  const opts=new api.OpenProjectOptions();
  opts.setShowConvertProjectDialog(false);opts.setShowLocateFileDialog(false);
  opts.setShowWarningDialog(false);opts.setAddToMRUList(false);
  const lib=await api.Project.open(p.sourcePath,opts);
  ensure(lib&&norm(lib.path)===norm(p.sourcePath)&&id(lib.guid)!==before.projectGuid,'LIBRARY_OPEN_UNVERIFIED');
  const original=await api.Project.getProject(project.guid);
  ensure(original&&norm(original.path)===norm(p.projectPath),'ORIGINAL_PROJECT_GONE');
  const focused=await api.Project.getActiveProject();
  return {source:await index(api,lib),destination:await index(api,original),activePath:publicPath(focused.path)};
 }
 if(p.action==='focus-project'){
  const dst=await api.Project.getProject(api.Guid.fromString(id(p.otherGuid)));
  ensure(dst&&norm(dst.path)===norm(p.otherPath),'DESTINATION_PROJECT_CHANGED');
  const tab=await lookup(api,dst,p.otherSequenceId);
  ensure(await dst.openSequence(tab),'OPEN_SEQUENCE_REJECTED');
  await projectFor(api,{projectPath:p.otherPath,projectGuid:p.otherGuid});
  const state=await index(api,dst);ensure(state.activeSequenceId===id(p.otherSequenceId),'TAB_CHANGE_UNVERIFIED');
  return state;
 }
 if(p.action==='save-as'){
  ensure(await project.saveAs(p.outputPath),'SAVE_AS_REFUSED');
  const after=await projectFor(api,{projectPath:p.outputPath});
  const result=await index(api,after);
  ensure(result.sequences.length===before.sequences.length,'SAVE_AS_SEQUENCE_COUNT_CHANGED');
  for(const s of result.sequences)await lookup(api,after,s.sequenceId);
  return result;
 }
 if(p.action==='import-sequences'){
  const list=p.sequenceIds.map(v=>api.Guid.fromString(id(v)));
  if(p.sourceGuid){
   const lib=await api.Project.getProject(api.Guid.fromString(id(p.sourceGuid)));
   ensure(lib&&id(lib.guid)!==before.projectGuid&&norm(lib.path)===norm(p.sourcePath),'LIBRARY_MISMATCH');
   for(const key of p.sequenceIds)await lookup(api,lib,key);
  }
  await projectFor(api,p);
  ensure(await project.importSequences(p.sourcePath,list),'SEQUENCE_IMPORT_REJECTED');
 }else if(p.action==='duplicate-sequence'){
  transaction(project,()=>[seq.createCloneAction()],'SK Duplicate Sequence');
 }else if(p.action==='create-preset'){
  ensure(await project.createSequenceWithPresetPath(p.name,p.presetPath),'CREATE_SEQUENCE_REJECTED');
 }else if(p.action==='extract-range'){
  const a=tick(await seq.getInPoint()),b=tick(await seq.getOutPoint());
  ensure(a===p.inTicks&&b===p.outTicks,'SET_AND_VERIFY_SEQUENCE_MARKS_FIRST');
  ensure(await seq.createSubsequence(true),'EXTRACTION_REJECTED');
  ensure(tick(await seq.getInPoint())===a&&tick(await seq.getOutPoint())===b,'SOURCE_MARKS_CHANGED');
 }else if(p.action==='update-settings'){
  const first=await sequenceInfo(seq);
  for(const key of Object.keys(p.settings))ensure(first.settingsSupport.writable.includes(key),'SETTING_UNAVAILABLE_'+key);
  const actions=await settingsActions(api,seq,p);
  await projectFor(api,p);
  ensure(JSON.stringify(first)===JSON.stringify(await sequenceInfo(seq)),'SETTINGS_CHANGED');
  transaction(project,actions,'SK Update Sequence Settings');
  const after=await sequenceInfo(await lookup(api,project,p.sequenceId));
  for(const k of Object.keys(p.settings))ensure(k==='fps'?Math.abs(after[k]-p.settings[k])<.001:after[k]===p.settings[k],'SETTING_NOT_VERIFIED_'+k);
  return {before:first,sequence:after,projectGuid:before.projectGuid};
 }else throw Error('INVALID_LIBRARY_ACTION');
 const after=await index(api,await projectFor(api,p));
 const ids=before.sequences.map(s=>s.sequenceId);
 const added=after.sequences.filter(s=>!ids.includes(s.sequenceId));
 ensure(added.length>0&&before.sequences.every(s=>after.sequences.some(t=>s.sequenceId===t.sequenceId&&s.name===t.name)),'SEQUENCE_SET_UNVERIFIED');
 if(p.action==='import-sequences')ensure(added.length>=p.sequenceIds.length,'IMPORT_COUNT_MISMATCH');
 else ensure(added.length===1,'AMBIGUOUS_NEW_SEQUENCE');
 const created=[];
 for(const s of added)created.push(await sequenceInfo(await lookup(api,project,s.sequenceId)));
 const tabRestored=await restoreTab(api,project,before.activeSequenceId,added.map(s=>s.sequenceId));
 return {projectGuid:before.projectGuid,created,tabRestored,activeSequenceId:(await index(api,project)).activeSequenceId};
}
module.exports={execute,id,projectFor,lookup,sequenceInfo,index,settingsSupport,readExtra,settingsActions};
