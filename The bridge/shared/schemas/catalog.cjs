'use strict';
// Each definition fixes the host route, action, access level, field types and target scope.
const text={type:'string',minLength:1}, number={type:'number'}, int={type:'integer',minimum:0},
  bool={type:'boolean'}, obj={type:'object'}, list={type:'array',minItems:1}, strings={...list,items:text};
const schemas=Object.create(null);
const types={
  engine:{enum:['cep','uxp']},
  presetSha256:{type:'string',pattern:'^[0-9a-f]{64}$'},
  parameters:list,preservePeerIds:strings,sourceOnly:bool,carryPicture:bool,colorIndex:{...int,maximum:7},singleSided:bool,alignment:number,slipFrames:{type:'integer'},sequenceIds:strings,allowContentChange:bool,groups:list,map:obj,times:list,first:int,frameCount:int,focalPx:number,k1:number,shutterAngle:number,maxDrift:number,maxCrop:number,smoothingSeconds:number,
  frequency:number,amplitude:number,toIndex:int,characterRange:list,discardKeys:bool,expectedLocked:bool,locked:bool,rotoBezier:bool,
  color:list,expectedExpression:{type:'string'},expectedComment:{type:'string'},selector:obj,captureRevision:bool,imageSequence:bool,queueIndex:{...int,minimum:1},startFrame:{type:'integer'},endFrame:{type:'integer'},strict:bool,composition:obj,layers:list,keyframes:bool,threeD:bool,preserveWorldTransform:bool,values:obj,expectedSettings:obj,depth:int,at:number,geometry:obj,deep:bool,inverted:bool,feather:list,fill:list,stroke:list,operators:list,strokeWidth:number,expansion:number,offset:int,limit:{...int,minimum:1,maximum:200},start:number,end:number,duration:number,in:number,
  videoTrack:int,audioTrack:int,componentIndex:int,propertyIndex:int,width:int,height:int,expected: {},value:{},
  sources:strings,nodeIds:strings,clips:list,frames:list,operations:list,path:list,keys:list,layerIds:list,
  clip:obj,audio:obj,range:obj,expect:obj,settings:obj,destination:obj,properties:obj,markers:bool,
  singleCompRequired:bool,options:obj,verified:bool,layerId:int,compId:int,itemId:text,
  expectedValue:{},time:number,vertices:list,inTangents:list,outTangents:list,closed:bool,sourceIn:number,
  sourceOut:number,label:int,position:list,expressionEnabled:bool,enabled:bool,opacity:number,
  moveAllAttributes:bool,overlap:number,frameRate:number,pixelAspect:number,folderId:int, index:int
};
function define(action,route,verb,scope,access,fields='',description='',override={}){
  if(schemas[action])throw Error('DUPLICATE_NATIVE_ACTION '+action);
  const [app,topic]=action.split('.');
  const properties={},required=[];
  for(const field of fields.split(' ').filter(Boolean)){
    const key=field.replace(/\?$/,'');
    if(key===field)required.push(key);
    properties[key]=override[key]||types[key]||text;
  }
  schemas[action]={action,app,topic,route,verb,scope,access,description:description||action,
    inputSchema:{type:'object',properties,required,additionalProperties:false}};
}
function project(verb,fields='',access='edit',scope='project'){
  define('pr.project.'+verb,'/project',verb,scope,access,fields);
}
project('status','','read','none');
for(const [v,fields] of Object.entries({
 'index':'','inspect':'sequenceId','list-media':'offset? limit?','list-offline':'offset? limit?','proxy-status':'itemGuid',
 'preview-relink':'itemGuid sourcePath expectedSha256? allowContentChange?','preview-proxy':'itemGuid sourcePath'
}))define('pr.library.'+v,'/library',v,'project','read',fields,'Read the active project by path and GUID. A preview checks all references without changing them.');
for(const [v,fields] of Object.entries({
 'open-library':'sourcePath','focus-project':'sourcePath otherGuid otherSequenceId','save-as':'outputPath',
 'import-sequences':'sourcePath sequenceIds sourceGuid?','duplicate-sequence':'sequenceId','extract-range':'sequenceId inTicks outTicks',
 'update-settings':'sequenceId settings','create-preset':'name presetPath',
 'relink':'itemGuid sourcePath previewRevision expectedSha256? allowContentChange?','attach-proxy':'itemGuid sourcePath previewRevision'
}))define('pr.library.'+v,'/library',v,'tree','edit',fields+' projectGuid?', 'Use the matching library index revision. Reread target identity after any tab change or Save As.');
project('tree','binId? offset? limit?','read');
for(const v of ['create','open','close'])project(v);
project('save','captureRevision?');
for(const [v,f] of Object.entries({'create-bin':'name binId?','import-media':'sources binId?','rename-item':'itemId name','move-item':'itemId binId','import-comp':'sourcePath compName binId?'}))project(v,f,'edit','tree');
define('pr.sequence.create-empty','/sequence','create-empty','project','edit','name sourcePath? presetPath? binId? expectedSettings?');
define('pr.sequence.activate','/sequence','activate','sequence','edit','expectedActiveSequenceId');
for(const [v,fields] of Object.entries({'capabilities':'','captions':'offset? limit?','transcript':'nodeId query? offset? limit?',
 'discover-transitions':'query? offset? limit?','inspect-speed':'nodeId','inspect-transitions':'nodeId',
 'inspect-keys':'nodeId componentIndex propertyIndex propertyName expectedMatchName'}))define('pr.precision.'+v,'/precision',v,'sequence','read',fields);
const duckShape={intervals:{...list,maxItems:10000,items:{type:'object',additionalProperties:false,required:['startTicks','endTicks'],
  properties:{startTicks:{...text,pattern:'^(0|[1-9][0-9]{0,17})$'},endTicks:{...text,pattern:'^[1-9][0-9]{0,17}$'}}}},
  reductionDb:{type:'number',minimum:.1,maximum:60},attackMs:{...int,minimum:1,maximum:60000},
  releaseMs:{...int,minimum:1,maximum:60000},mergeGapMs:{...int,maximum:60000},holdMs:{...int,maximum:60000},dialogueTrack:int};
for(const v of ['preview-duck','duck-audio'])define('pr.audio.'+v,'/precision',v,'sequence',v==='preview-duck'?'read':'edit',
 'nodeId reductionDb intervals? dialogueTrack? attackMs? holdMs? releaseMs? mergeGapMs?'+(v==='duck-audio'?' previewRevision':''),
 'Preview first. Lower the selected background audio clip using sequence tick intervals OR another zero-based dialogue track (enabled clip bounds, not speech detection). Milliseconds default to 120 attack, 120 hold, 350 release and 200 merge. Existing keys are protected. Return details for source-time keys.',duckShape);
define('pr.precision.slip-video','/precision','slip-video','sequence','edit','nodeId frames previewRevision','Picture-only slip after inspect-speed. Signed integer frames, preserve original audio and all links.',{frames:{type:'integer',minimum:-1000000,maximum:1000000}});
define('pr.precision.set-keys','/precision','set-keys','sequence','edit','nodeId componentIndex propertyIndex propertyName expectedMatchName previewRevision keys range?', 'Numeric property-time keys. A range removes only keys in [startTicks,endTicks).',{keys:{type:'array',maxItems:2000}});
for(const v of ['add-transition','update-transition','remove-transition'])define('pr.precision.'+v,'/transitions',v,'sequence','edit','nodeId previewRevision edge cutTicks '+(v==='remove-transition'?'':'matchName neighborNodeId? singleSided alignment durationTicks'),'Use the current inspect-transitions receipt. A centered transition requires both handles.');
define('pr.timeline.inspect','/timeline',null,'sequence','read','start? end? offset? limit?');
define('pr.parameters.inspect','/parameters',null,'sequence','read','nodeId componentIndex? propertyIndex? offset? limit?');
define('pr.control.inspect','/control','inspect','sequence','read');
define('pr.control.sequences','/control','sequences','sequence','read');
define('pr.tracks.inspect','/tracks','inspect','sequence','read');
define('pr.tracks.move','/tracks','move','sequence','edit','operations revision');
define('pr.edit.set','/edit',null,'sequence','edit','operations revision','Edit numeric properties or keyframes against a timeline revision.');
define('pr.timeline.place','/place',null,'sequence','edit','kind sourcePath start duration videoTrack audioTrack in? revision?');
define('pr.batch.preflight','/preflight',null,'sequence','read','clips destination markers? audio?');
define('pr.batch.insert','/batch',null,'sequence','edit','clips destination markers? audio?');
define('pr.captions.insert','/captions',null,'sequence','edit','sourcePath reviewPath revision');
define('pr.effects.catalog','/effects','catalog','none','read','mediaType query offset? limit?');
define('pr.effects.inspect','/effects','inspect','sequence','read','clip');
define('pr.effects.parameters','/effects','parameters','sequence','read','clip componentIndex expectedMatchName');
define('pr.effects.saved-preset-status','/effects','saved-preset-status','none','read','name','Inspect an exact Premiere preset name. Discovery does not apply a preset.');
define('pr.effects.add','/effects','add','sequence','edit','clip matchName? displayName?','Use the catalog matchName for video or displayName for audio.');
define('pr.effects.set','/effects','set','sequence','edit','clip componentIndex expectedMatchName parameters','Supply index, name, expected and value for every parameter. Animated properties need the keyframe route.');
define('pr.effects.remove','/effects','remove','sequence','edit','clip componentIndex expectedMatchName','Remove the exact non-intrinsic component on one clip.');
for(const v of ['locks','workspaces'])define('pr.control.'+v,'/control',v,'sequence','read');
for(const [v,f] of Object.entries({'inspect':'nodeIds sourceOnly?','preview-remove':'nodeIds mode','preview-clone-video':'nodeId start videoTrack','preview-ripple-delete':'nodeIds','preview-replace-video':'replacementNodeId carryPicture?'}))
 define('pr.items.'+v,'/timeline-items',v,'sequence','read',f);
for(const [v,f] of Object.entries({'remove':'nodeIds mode preservePeerIds?','clone-video':'nodeId start videoTrack','ripple-delete':'nodeIds'}))
 define('pr.items.'+v,'/timeline-items',v,'sequence','edit',f+' previewRevision','Use only after reviewing the matching preview, targets and linked audio.');
define('pr.markers.findOne','/markers','findOne','sequence','read','name','Find exactly one marker by its exact name.');
define('pr.markers.list','/markers','list','sequence','read','offset? limit? fromTicks? toTicks? colorIndex? guid?','Read sequence markers. The interval includes the start and excludes the end.');
for(const v of ['preview-change','change'])define('pr.markers.'+v,'/markers',v,'sequence',v==='change'?'edit':'read',
 'mode guid? values? fromTicks? toTicks? colorIndex?'+(v==='change'?' previewRevision':''),
 'Use update or remove with a GUID. Clear requires fromTicks and toTicks, optionally colorIndex. Values include name, comments, colorIndex, startTicks, endTicks or durationTicks, markerType, WebLink url and frameTarget.',
 {mode:{enum:['update','remove','clear']}});
define('pr.markers.add','/markers','add','sequence','edit','name startTicks values? nodeId?',
 'Add one uniquely named marker, verify ticks and save. With nodeId, startTicks is source time on one straight instance. Optional values include durationTicks, comments, colorIndex, markerType (Comment/Chapter/Segmentation/WebLink), url and frameTarget.',
 {startTicks:{type:'string',pattern:'^(0|[1-9][0-9]{0,18})$'}});
define('pr.frames.preview','/frames',null,'sequence','export','frames? width? height? outputRoot? timeTicks? outputPath?','Export PNGs from frames[] or one exact timeTicks. The preview phase only estimates the output.');
define('pr.history.list','/history','list','project','read','offset? limit?');
for(const v of ['list','create','inspect','restore']){
 define('ae.history.'+v,'/history',v,'ae',['list','inspect'].includes(v)?'read':'edit',v==='list'?'offset? limit?':v==='create'?'':'checkpointId',
  'Saved .aep checkpoints. Restore produces a verified sibling file and leaves the live project alone.');
}
define('pr.history.create','/history','create','project','edit','','Retain a separate project checkpoint.');
define('pr.history.inspect','/history','inspect','project','read','checkpointId');
define('pr.history.restore','/history','restore','project','edit','checkpointId','Restore only into a separate file.');
for(const [app,v] of [['pr','start'],['me','enqueue']]){
  const endpoint=app==='pr'?'/export':'/media-encoder';
  define(app+'.export.'+v,endpoint,v,'sequence','export','outputPath presetPath range presetSha256? expect?'+(app==='pr'?' engine?':''),'One output. Bind the chosen preset with its SHA-256 digest. Does not start the shared queue.');
  define(app+'.export.status',endpoint,'status','sequence','read','jobId');
}
define('me.export.transcode','/media-encoder','transcode','sequence','export','sourcePath presetPath presetSha256 outputPath sourceSha256? expect?', 'Transcode a full local media file with an approved preset. Use an idle, empty dedicated encoder. A jobId passed to me.export.status is the original operationId.');
define('me.export.composition','/media-encoder','composition','sequence','export','aeSessionId aeRevision format presetPath presetSha256 outputPath expect enqueueOnly dedicated?',
 'For unattended output set enqueueOnly=false and dedicated=true with AME closed. For an existing verified session set enqueueOnly=true. Bind the current saved AE project with sequenceId AE-COMP-<id> and the Premiere session. Use a qualified build, mode and preset with the matching extension. On AME 27.0.1.6 HEVC (H.265) is unavailable via composition scripting. For software HEVC see The bridge/Workflows/Media/HEVC.md and start from a verified QuickTime ProRes 422 export. Do not start a shared queue. Check the same operation on return or reconcile.',
 {aeSessionId:{type:'string',pattern:'^[0-9a-f]{24}$'},aeRevision:{type:'integer',minimum:1},format:{enum:['H.264','HEVC (H.265)','QuickTime','MXF OP1a','AVI','Animated GIF','Waveform Audio','MP3','AIFF']},enqueueOnly:bool,dedicated:bool});
define('me.queue.status','/media-encoder','encoder-status','none','read','','Read the running encoder over BridgeTalk. A stopped batch does not prove the queue is empty.');
define('me.queue.capabilities','/media-encoder','capabilities','none','read');
define('me.queue.presets','/media-encoder','presets','none','read','name? offset? limit?');
define('me.transfer.plan','/media-encoder','plan-transfer','none','read','clips nodeIds singleCompRequired?');
define('ae.project.status','/state',null,'none','read');
for (const [domain,verb,fields,access] of [
  ['property','inspectTree','path? depth? offset? limit? query?','read'],['property','readProperty','path at?','read'],
  ['property','readKeys','path offset? limit?','read'],['property','setProperty','path value expectedValue? expected? at?'],
  ['property','editKeys','path mode range keys?'],['project','importProject','sourcePath compName?'],
  ['project','createFolder','name folderId?'],['project','updateItem','itemId name? folderId?'],
  ['composition','updateComposition','values'],
  ['composition','duplicateComposition','name? deep?'],['layer','addItemLayer','itemId'],
  ['layer','duplicateLayer','name?'],['layer','updateLayer','values'],
  ['layer','sequenceLayers','layerIds start overlap?'],['layer','precompose','layerIds name moveAllAttributes'],
  ['text','updateText','values characterRange? at?'],['mask','addMask','geometry name? mode? inverted? feather? opacity? expansion? color? locked? rotoBezier?'],
  ['mask','masks','offset? limit? at?','read'],['mask','editMask','index expectedName mode values? toIndex?'],
  ['text','fonts','query? offset? limit?','read'],['text','inspectText','characterRange? at?','read'],
  ['text','addTextAnimator','name values selector'],
  ['layer','setLayerLock','expectedLocked locked'],['layer','removeLayer','index expectedName'],
  ['layer','timeRemap','enabled keys? discardKeys?'],['layer','editEffect','index expectedName matchName mode values? toIndex?'],
  ['layer','applyPreset','at presetPath presetSha256'],['layer','markers','offset? limit?','read'],
  ['layer','editMarker','at mode expectedComment? values?'],
  ['composition','markers','offset? limit?','read'],['composition','editMarker','at mode expectedComment? values?'],
  ['composition','renderTemplates','queueIndex?','read'],['composition','createRenderTarget',''],
  ['composition','mogrtInfo','','read'],['composition','nameTemplate','name'],
  ['composition','addTemplateControl','path name'],['composition','exportTemplate','outputPath','export'],
  ['property','inspectExpression','path at?','read'],['property','separateDimensions','path enabled'],
  ['property','expressionTemplate','path mode expectedExpression? frequency? amplitude? frameRate?'],
  ['shape','addShape','geometry name? fill? stroke? strokeWidth? operators?']
])define('ae.'+domain+'.'+verb,'/'+domain,verb,'ae',access||'edit',fields,'Native AE command. Exact property paths use matchName and occurrence.',{itemId:int,range:list});
for(const v of ['open','create','save','close','items','importMedia']){
  define('ae.project.'+v,'/project',v,'ae',v==='items'?'read':'edit',v==='importMedia'?'sources folderId?':v==='items'?'offset? limit?':'');
}
for(const v of ['composition','compositions']) define('ae.composition.'+v,'/composition',v,'ae','read');
for(const v of ['layer','effects','effectCatalog']) define('ae.layer.'+v,'/layer',v,'ae','read',v==='effectCatalog'?'offset? limit? query?':'');
define('local.camera.solve','camera-solve',null,'local','export','sourcePath outputPath surfacesPath? first? frameCount? focalPx? maxDrift? k1? shutterAngle? groundHint? surfaceIndex? sources? overlayTimes?',
 'Fit an isolated shot with independent holdouts. Choose groundHint [x,y] in pixels on the first frame or a positive surfaceIndex. Optional overlays use 6–12 increasing overlayTimes in seconds starting at 0. In sources list all clean PNGs then all matching point-overlay PNGs in the same order. A planar or ambiguous solution supplies no depth. Output is local JSON.',
 {groundHint:{type:'array',minItems:2,maxItems:2,items:{type:'number',minimum:0}},surfaceIndex:{type:'integer',minimum:1},
  sources:{type:'array',minItems:12,maxItems:24,uniqueItems:true,items:{type:'string',pattern:'[.][pP][nN][gG]$'}},
  overlayTimes:{type:'array',minItems:6,maxItems:12,uniqueItems:true,items:[{const:0}],additionalItems:{type:'number',exclusiveMinimum:0}}});
schemas['local.camera.solve'].inputSchema.not={required:['groundHint','surfaceIndex']};
schemas['local.camera.solve'].inputSchema.anyOf=[
 {not:{anyOf:[{required:['sources']},{required:['overlayTimes']}]}},
 ...Array.from({length:7},(_,i)=>i+6).map(n=>({required:['sources','overlayTimes'],properties:{
  sources:{type:'array',minItems:2*n,maxItems:2*n},overlayTimes:{type:'array',minItems:n,maxItems:n}}}))
];
define('local.motion.stabilize','stabilize-2d',null,'local','export','sourcePath outputPath first? frameCount? maxDrift? maxCrop? smoothingSeconds?',
 'Preview editable 2D background stabilization. Rejects weak coverage, excessive crop and deformation.');
define('ae.layer.stabilizeLayer','/layer','stabilizeLayer','ae','edit','openViewer? settings?',
 'Add Warp Stabilizer once on saved matching footage. Success means effect added only. Keep openViewer false in quiet work. Measure motion separately after reopening.',{openViewer:{type:'boolean'},settings:{type:'object',minProperties:1,additionalProperties:false,properties:{result:{enum:[1,2]},smoothness:{type:'number',minimum:0,maximum:1000},method:{enum:[1,2,3,4]},framing:{enum:[1,2,3,4]}}}});
define('ae.layer.stabilizationStatus','/layer','stabilizationStatus','ae','read','verifySource? expectedFingerprint?',
 'Inspect native controls. verifySource binds evidence to media, timing and settings. A mismatch invalidates previous results. Measure image motion independently.',{verifySource:{type:'boolean'},expectedFingerprint:{type:'string',pattern:'^[a-f0-9]{64}$'}});
define('ae.layer.applyMotionSolution','/layer','applyMotionSolution','ae','edit','sourcePath solutionPath solutionSha256',
 'Import verified camera channels or add a stabilization parent after reviewing the analysis. Supply layerId only for stabilization.');
define('ae.layer.cameraSamples','/layer','cameraSamples','ae','read','times','Read back a one-node camera at up to 500 times in composition seconds.');
define('local.media.inspect-mix','inspect-mix',null,'local','read','sourcePath streamIndex? expect?',
 'Decode one local audio stream. Use the absolute streamIndex when there is more than one. expect accepts channels, sampleRate, targetLufs, toleranceLu (default 0.5), maxTruePeakDbtp. Check matches separately.',{streamIndex:int});
define('local.media.timing','source-time',null,'local','read','sourcePath times? map?', 'Inspect presentation timestamps across the recording and around requested source seconds. map uses decimal string inTicks, outTicks, startTicks and optional zeroTicks, speed ratio, reversed, interpretedRate.');
define('local.media.verify-sync','verify-sync',null,'local','read','groups','Compare linked audio offsets before and after a change. Groups use id, sampleRate, fps as a fraction, and decimal tick strings for audioBefore, videoBefore, audioAfter, videoAfter.');
define('local.media.pack-frames','pack-frames',null,'project','export','renderOperationId compId outputPath sourceSha256?',
  'Package a completed SK AE TIFF or PNG sequence as a silent ProRes MOV. Use target.projectPath for the .aep, its exact compId and the original render operation ID. Alpha is preserved. No Adobe window is required.',
  {compId:{type:'integer',minimum:1},sourceSha256:{type:'string',pattern:'^[a-f0-9]{64}$'}});
define('local.media.probe','probe',null,'local','read','sourcePath','Inspect local streams and durations with FFprobe.');
define('local.analysis.tiles','tiles',null,'local','export','sourcePath outputRoot start? end?','Resume 4 by 4 contact sheets with source timestamps.');

define('pr.geometry.trim','/geometry',null,'sequence','edit','operations revision');
define('pr.control.apply','/control','apply','sequence','edit','operations');
define('pr.control.properties','/control','properties','sequence','read','nodeIds');
define('pr.linked.inspect','/timeline-items','resolve-linked-clips','sequence','read','nodeId');
define('pr.linked.preview','/timeline-items','preview-linked-razor','sequence','read','nodeId ticks');
define('pr.linked.cut','/timeline-items','linked-razor','sequence','edit','nodeId ticks previewRevision');
define('ae.composition.addComposition','/composition','addComposition','ae','edit','composition');
define('ae.layer.addLayers','/layer','addLayers','ae','edit','layers');
define('ae.layer.setTransform','/layer','setTransform','ae','edit','values keyframes?');
define('ae.layer.setThreeD','/layer','setThreeD','ae','edit','threeD');
define('ae.layer.addEffect','/layer','addEffect','ae','edit','matchName name?');
define('ae.preview.frame','/preview','preview','ae','export','at outputPath');
define('ae.render.start','/render?wait=false','render','ae','export','outputPath outputModule renderSettings? queueIndex? startFrame? endFrame? imageSequence? expect?', 'Render an independent saved composition snapshot. Frame range is inclusive. PNG sequence outputPath is a new directory.');
define('ae.render.status','/render-control','status','ae','read','jobId');
define('ae.render.cancel','/render-control','cancel','ae','export','jobId');
for(const app of ['pr','ae','me'])define(app+'.host.launch','launch',null,'launch','edit','strict?','Explicit launch or attach. Set strict to reuse an already minimized editor without opening any window.');
require('./ae-advanced.cjs')(schemas);
require('./pr-advanced.cjs')(define);
for(const op of ['findOne','list','add','preview-change','change']){
 const marker=schemas['pr.markers.'+op];
 marker.inputSchema.properties.scope={enum:['sequence','source']};
 marker.inputSchema.properties.sourceItemId=text;
 marker.inputSchema.if={required:['scope'],properties:{scope:{const:'source'}}};
 marker.inputSchema.then={required:['sourceItemId']};
 marker.inputSchema.else={not:{required:['sourceItemId']}};
 marker.description+=' For a source marker set scope to source and supply the sourceItemId from the project tree. The default scope is sequence.';
}
for(const op of ['preflight','insert']){
 schemas['pr.batch.'+op].inputSchema.properties.audio={type:'object',properties:{
  trackCount:{type:'integer',minimum:1,maximum:32},
  channelMap:{type:'array',minItems:2,maxItems:64,uniqueItems:true,items:{type:'integer',minimum:0,maximum:63}}
 }};
}
const {classify}=require('./metadata.cjs');
for(const d of Object.values(schemas))Object.assign(d,classify(d));
module.exports={schemas};
