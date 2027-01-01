'use strict';
const fs=require('fs'),crypto=require('crypto'),path=require('path');
const routes={
 '/mask':['masks','editMask'], '/text':['inspectText','fonts','addTextAnimator'],
 '/layer':['stabilizeLayer','stabilizationStatus','applyMotionSolution','cameraSamples','timeRemap','editEffect','applyPreset','setLayerLock','removeLayer','markers','editMarker'],
 '/composition':['markers','editMarker','renderTemplates','createRenderTarget','mogrtInfo','nameTemplate','addTemplateControl','exportTemplate'],
 '/property':['inspectExpression','expressionTemplate','separateDimensions']
};
const read=['stabilizationStatus','cameraSamples','masks','inspectText','fonts','markers','renderTemplates','mogrtInfo','inspectExpression'];
const expansion=require('./native-expansion.cjs');
for(const [route,verbs] of Object.entries(expansion.routes))routes[route]=[...(routes[route]||[]),...verbs];
read.push(...expansion.read);
function validate(action,p,h){
 expansion.validate(action,p,h);
 const {id,fields,name,number,vector,record,bool,requireValid:check,page,shape}=h;
 const one=(...values)=>v=>values.includes(v);
 const n=v=>number(v),gain=v=>number(v,0,100);
 const vec23=v=>vector(v,2)||vector(v,3);
 const color=v=>vector(v,3,0,1);
 const caps=one('normal','smallCaps','allCaps','allSmallCaps');
 const mask={name,geometry:v=>{shape(v);return true;},opacity:gain,expansion:v=>number(v,-32000,32000),
  feather:v=>vector(v,2,0,32000),color,mode:one('ADD','SUBTRACT','INTERSECT','LIGHTEN','DARKEN','DIFFERENCE','NONE'),
  inverted:bool,locked:bool,rotoBezier:bool};
 if(action==='fonts'){page(p);return;}
 if(['inspectText','addTextAnimator','timeRemap','editEffect','applyPreset','removeLayer','masks','editMask',
  'setLayerLock','separateDimensions','expressionTemplate','inspectExpression','addTemplateControl'].includes(action))
  check(id(p.layerId),'INVALID_LAYER_ID');
 if(p.at!==undefined&&['masks','inspectText','applyPreset','editMarker'].includes(action))check(number(p.at,0,10800),'INVALID_TIME');
 switch(action){
 case 'cameraSamples':
  check(id(p.layerId)&&Array.isArray(p.times)&&p.times.length>0&&p.times.length<=500&&p.times.every(t=>number(t,0,10800)),'INVALID_CAMERA_SAMPLES');
  break;
 case 'stabilizeLayer': case 'stabilizationStatus':
  check(id(p.layerId),'INVALID_LAYER_ID');
  check(p.openViewer===undefined||(action==='stabilizeLayer'&&bool(p.openViewer)),'INVALID_VIEWER_OPTION');
  if(p.settings!==undefined&&action==='stabilizeLayer'){
   check(record(p.settings),'INVALID_WARP_SETTINGS');
   fields(p.settings,{result:one(1,2),method:one(1,2,3,4),framing:one(1,2,3,4),smoothness:v=>number(v,0,1000)});
   check(p.settings.result!==2||p.settings.smoothness===undefined,'SMOOTHNESS_REQUIRES_SMOOTH_MOTION');
  }
  if(p.verifySource!==undefined)check(action==='stabilizationStatus'&&bool(p.verifySource),'INVALID_SOURCE_CHECK');
  if(p.expectedFingerprint!==undefined)check(action==='stabilizationStatus'&&typeof p.expectedFingerprint==='string'&&/^[a-f0-9]{64}$/.test(p.expectedFingerprint),'INVALID_STABILIZER_FINGERPRINT');
  break;
 case 'applyMotionSolution':
  check(typeof p.sourcePath==='string'&&path.isAbsolute(p.sourcePath)&&typeof p.solutionPath==='string'&&
   path.isAbsolute(p.solutionPath)&&/^[a-f0-9]{64}$/.test(p.solutionSha256),'MOTION_INPUT_REQUIRED');
  if(p.solution!==undefined)throw Error('INLINE_SOLUTION_UNAVAILABLE');
  break;
 case 'masks':case 'markers':page(p);break;
 case 'editMask':case 'editEffect':
  check(id(p.index)&&name(p.expectedName),'INDEX_AND_NAME_REQUIRED');
  check(one('update','duplicate','move','remove')(p.mode),'INVALID_EDIT_MODE');
  if(action==='editEffect')check(name(p.matchName),'EXPECTED_MATCH_NAME_REQUIRED');
  if(p.mode==='move')check(id(p.toIndex),'DESTINATION_INDEX_REQUIRED');
  if(p.mode==='update')fields(p.values,action==='editMask'?mask:{enabled:bool,name});
  else check(p.values===undefined,'UNEXPECTED_EDIT_VALUES');
  break;
 case 'addMask':for(const k of ['color','locked','rotoBezier'])if(p[k]!==undefined)check(mask[k](p[k]),'INVALID_MASK_FIELD');break;
 case 'inspectText':case 'updateText':
  if(p.characterRange!==undefined){
   const a=p.characterRange;
   check(Array.isArray(a)&&a.length===2&&a.every(x=>Number.isSafeInteger(x)&&x>=0)&&a[0]<a[1],'INVALID_CHARACTER_RANGE');
   check(!Object.keys(p.values||{}).some(k=>['text','direction','justification'].includes(k)),'STYLE_RANGE_ONLY');
  }
  if(p.values?.fontCapsOption!==undefined)check(caps(p.values.fontCapsOption),'INVALID_CAPS');
  if(p.at!==undefined)check(number(p.at,0,10800),'INVALID_TIME');
  break;
 case 'addTextAnimator':
  check(name(p.name),'INVALID_NAME');
  fields(p.values,{position:vec23,scale:vec23,anchor:vec23,opacity:gain,rotation:n,rotationX:n,rotationY:n,
   fill:v=>vector(v,4,0,1),stroke:v=>vector(v,4,0,1),strokeWidth:v=>number(v,0,1000),tracking:n,blur:v=>vector(v,2,0,32000)});
  check(record(p.selector),'SELECTOR_REQUIRED');
  const basedOn=one('characters','charactersNoSpaces','words','lines');
  if(p.selector.type==='wiggly'){
   fields(p.selector,{type:one('wiggly'),basedOn,minimum:v=>number(v,-100,100),maximum:v=>number(v,-100,100),
    rate:v=>number(v,0,100),seed:v=>Number.isSafeInteger(v)&&number(v,0,65535)});
   check((p.selector.minimum??-100)<=(p.selector.maximum??100),'INVALID_WIGGLE_AMOUNT');break;
  }
  if(p.selector.type==='expression'){
   fields(p.selector,{type:one('expression'),basedOn,template:one('alternate','reveal'),rate:v=>number(v,0.01,1000)});
   check(p.selector.template&&(p.selector.template==='reveal'?p.selector.rate!==undefined:p.selector.rate===undefined),'INVALID_SELECTOR_TEMPLATE');break;
  }
  fields(p.selector,{type:one('range'),basedOn,randomSeed:v=>Number.isSafeInteger(v)&&number(v,0,65535),units:one('percent','index'),start:v=>number(v,0,100000),end:v=>number(v,0,100000),offset:n,
    smoothness:gain,easeHigh:v=>number(v,-100,100),easeLow:v=>number(v,-100,100),amount:v=>number(v,-100,100)});
  check(p.selector.start<=p.selector.end,'INVALID_SELECTOR_RANGE');
  if(p.selector.units==='index')check(Number.isInteger(p.selector.start)&&Number.isInteger(p.selector.end),'INDEX_MUST_BE_INTEGER');
  else check(p.selector.end<=100,'PERCENT_RANGE_REQUIRED');
  break;
 case 'setLayerLock':check(bool(p.locked)&&bool(p.expectedLocked),'EXPLICIT_LOCK_STATE_REQUIRED');break;
 case 'removeLayer':check(name(p.expectedName)&&id(p.index),'INDEX_AND_NAME_REQUIRED');break;
 case 'editMarker':
  check(number(p.at,0,10800)&&one('add','update','remove')(p.mode),'INVALID_MARKER');
  if(p.mode!=='add')check(typeof p.expectedComment==='string','EXPECTED_COMMENT_REQUIRED');
  if(p.mode!=='remove')fields(p.values,{comment:x=>typeof x==='string'&&x.length<=10000,chapter:x=>typeof x==='string'&&x.length<=1024,
   url:x=>typeof x==='string'&&x.length<=2048,duration:x=>number(x,0,10800),label:x=>Number.isInteger(x)&&number(x,0,16),
   protectedRegion:bool});
  break;
 case 'timeRemap':
  check(bool(p.enabled),'EXPLICIT_REMAP_STATE_REQUIRED');
  if(p.keys!==undefined){
   check(p.enabled&&Array.isArray(p.keys)&&p.keys.length>=2,'REMAP_KEYS_REQUIRED');
   let prev=-1;
   for(const k of p.keys){check(number(k.at,0,10800)&&k.at>prev&&number(k.value,0,10800),'INVALID_REMAP_KEY');prev=k.at;}
  }
  if(p.discardKeys!==undefined)check(bool(p.discardKeys),'INVALID_REMAP_KEY');
  break;
 case 'expressionTemplate':
  check(one('wiggle','loopOut','posterize','disable','enable','clear')(p.mode),'UNKNOWN_EXPRESSION_TEMPLATE');
  if(p.mode==='wiggle')check(number(p.frequency,0,1000)&&number(p.amplitude,0,100000),'INVALID_WIGGLE');
  if(p.mode==='posterize')check(number(p.frameRate,0.1,240),'INVALID_POSTERIZE');
  if(p.expression!==undefined||p.script!==undefined)throw Error('RAW_SCRIPT_NOT_ALLOWED');
  if(p.expectedExpression!==undefined)check(typeof p.expectedExpression==='string','INVALID_EXPRESSION_GUARD');
  break;
 case 'separateDimensions':check(bool(p.enabled),'EXPLICIT_SEPARATION_STATE_REQUIRED');break;
 case 'applyPreset':{
  check(number(p.at,0,10800)&&path.isAbsolute(p.presetPath||'')&&/\.ffx$/i.test(p.presetPath),'FFX_FILE_REQUIRED');
  const s=fs.lstatSync(p.presetPath);
  check(s.isFile()&&s.size>12&&s.size<=33554432,'INVALID_PRESET');
  const b=fs.readFileSync(p.presetPath);
  check(b.toString('ascii',0,4)==='RIFX'&&b.toString('ascii',8,12)==='FaFX','INVALID_FFX_HEADER');
  check(crypto.createHash('sha256').update(b).digest('hex')===p.presetSha256,'FFX_DIGEST_MISMATCH');p.verifiedBytes=b.length;break;
 }
 case 'renderTemplates':if(p.queueIndex!==undefined)check(id(p.queueIndex),'INVALID_QUEUE_INDEX');break;
 case 'nameTemplate':case 'addTemplateControl':check(name(p.name)&&!/[<>:"/\\|?*]|[. ]$/.test(p.name),'INVALID_TEMPLATE_NAME');break;
 case 'exportTemplate':check(path.isAbsolute(p.outputPath||'')&&/\.mogrt$/i.test(p.outputPath),'MOGRT_PATH_REQUIRED');break;
 }
}
module.exports={routes,read,validate};
