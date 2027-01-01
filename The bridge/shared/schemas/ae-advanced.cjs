'use strict';
// Exported separately to keep the AE native command names in one place.
module.exports=function register(schemas){
 const text={type:'string',minLength:1},id={type:'integer',minimum:1},settings={type:'object'},minutes={type:'number',minimum:0,maximum:10800};
 function add(topic,verb,description,props,required,access='edit'){
  const action='ae.'+topic+'.'+verb;
  if(schemas[action])throw Error('DUPLICATE_NATIVE_ACTION '+action);
  schemas[action]={action,app:'ae',topic,route:'/'+topic,verb,scope:'ae',access,description,
   inputSchema:{type:'object',properties:props,required,additionalProperties:false}};
 }
 add('project','footageInfo','Inspect the stable item ID, offline state, source, proxy, use sites and interpretation.',{itemId:id},['itemId'],'read');
 const itemIds={type:'array',items:id,minItems:1,maxItems:100,uniqueItems:true};
 add('project','previewRemoveFootage','Inspect the exact footage items and their uses before removal.',{itemIds},['itemIds'],'read');
 add('project','removeFootage','Remove only reviewed unused footage references at the expected revision. Source files remain on disk.',{itemIds},['itemIds']);
 const nullableId={anyOf:[id,{type:'null'}]};
 add('layer','setParent','Set a parent in the same composition. Pass null to detach.',{parentLayerId:nullableId,preserveWorldTransform:{type:'boolean'}},['parentLayerId']);
 add('layer','setTrackMatte','Set a matte layer and type together. Use null to detach.',{matteLayerId:nullableId,
  matteType:{enum:['alpha','alphaInverted','luma','lumaInverted']}},['matteLayerId']);
 Object.assign(schemas['ae.layer.setTrackMatte'].inputSchema,{if:{properties:{matteLayerId:id}},then:{required:['matteType']}});
 add('layer','setEffectControl','Use the verified instance and parameter match names. Supply a numeric value or time-ordered keys.',{
  effectIndex:id,parameterIndex:id,effectMatchName:text,effectName:text,parameterMatchName:text,keyframes:{type:'boolean'},value:{}
 },['effectIndex','parameterIndex','effectMatchName','effectName','parameterMatchName','value']);
 add('layer','trackCamera','Start tracking on the selected footage layer. The host may open the viewer. Check cameraTrackStatus before retrying.',
   {timeoutSeconds:{type:'integer',minimum:10,maximum:240}},[]);
 add('layer','cameraTrackStatus','Read the current tracker result without starting another analysis.',{},[],'read');
 add('layer','trackerOverlay','Toggle Render Track Points on a solved tracker in an isolated single-layer composition. Check its current revision and restore the original setting afterwards.',
   {settings:{type:'object',properties:{enabled:{type:'boolean'}},required:['enabled'],additionalProperties:false}},['settings']);
 add('project','manageFootage','Relink or replace an existing source, set or clear its proxy, toggle proxy use or change interpretation. Preview affected uses first. Files require a SHA-256 digest.',
  {itemId:id,mode:{enum:['relink','replace','attachProxy','clearProxy','toggleProxy','interpret']},sourcePath:text,
   expectedSha256:{type:'string',pattern:'^[0-9a-f]{64}$'},settings},['itemId','mode']);
 add('project','importSequence','Import one complete ordered contiguous numbered image sequence. Every source must be explicit. No folder glob.',
  {sources:{type:'array',minItems:2,items:text},folderId:id,frameRate:{type:'number',minimum:1,maximum:99}},['sources']);
 add('layer','splitLayer','Duplicate and trim a layer at a frame boundary after dependency checks. Reports both layer IDs.',{at:minutes,name:text},['at']);
 add('layer','layerAction','Perform a guarded fit, anchor, reverse or native conversion on exactly one layer. Conversion commands require an active English-language viewer.',
  {mode:{enum:['centerAnchor','fit','fitWidth','fitHeight','reverseLayer','reverseKeys','textToShapes','textToMasks','vectorToShapes','audioToKeys']},settings},['mode']);
 add('layer','cameraRig','Create a 3D ground reference from measured world points and attach an eligible layer to the approved camera rig.',{settings},['settings']);
 add('composition','probeRenderTemplates','Search templates in a disposable project using one disabled queue item, removed in finally. No renders.',{query:text,settings},['settings']);
 add('composition','addMediaControl','Expose an eligible media layer in Essential Graphics and verify its identity.',{name:text},['name']);
 add('composition','addGradient','Create an editable linear or radial gradient using first-frame pixel coordinates and ordered color stops.',
  {name:text,settings:{type:'object',required:['type','start','end','stops'],properties:{
   type:{enum:['linear','radial']},start:{type:'array',minItems:2,maxItems:2,items:{type:'number'}},
   end:{type:'array',minItems:2,maxItems:2,items:{type:'number'}},stops:{type:'array',minItems:2,items:{
    type:'object',required:['at','color'],properties:{at:{type:'number',minimum:0,maximum:1},
    color:{type:'array',minItems:3,maxItems:3,items:{type:'number',minimum:0,maximum:1}}}}}}}},['settings']);
 add('shape','buildShape','Build ordered groups, parametric shapes, paths, fills, gradients, strokes, dashes and operators in an existing shape layer.',{settings},['settings']);
 schemas['ae.preview.frames']={action:'ae.preview.frames',app:'ae',topic:'preview',route:'/preview',verb:'preview',scope:'ae',access:'export',
  description:'Render up to 12 PNGs in one call. Each frame specifies at (seconds) and a new absolute outputPath.',
  inputSchema:{type:'object',required:['frames'],additionalProperties:false,properties:{frames:{type:'array',minItems:1,maxItems:12,
    items:{type:'object',properties:{at:minutes,outputPath:text},required:['at','outputPath'],additionalProperties:false}}}}};
 for(const key of ['composition.updateComposition','layer.sequenceLayers','layer.applyPreset','layer.stabilizationStatus','layer.applyMotionSolution']){
    schemas['ae.'+key].inputSchema.properties.settings=settings;
 }
 schemas['ae.layer.stabilizationStatus'].inputSchema.properties.sources={type:'array',minItems:12,maxItems:60,items:text};
 schemas['ae.preview.frames'].inputSchema.properties.stabilizationLayerId=id;
 schemas['ae.composition.renderTemplates'].inputSchema.properties.query=text;
};
