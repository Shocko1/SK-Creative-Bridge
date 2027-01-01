'use strict';
const fs=require('fs'),path=require('path'),crypto=require('crypto');
const routes={
 '/project':['footageInfo','manageFootage','importSequence'],
 '/layer':['splitLayer','layerAction','cameraRig','trackerOverlay'], '/composition':['probeRenderTemplates','addMediaControl','addGradient'],
 '/shape':['buildShape']
};
const read=['footageInfo'];
function checkFile(v,pattern){
 if(typeof v!=='string'||!path.isAbsolute(v)||!pattern.test(v)||v.includes('\0'))throw Error('UNSUPPORTED_MEDIA_PATH');
 const file=fs.realpathSync.native(v);
 if(!pattern.test(file)||!fs.lstatSync(v).isFile()||!fs.statSync(file).size)throw Error('INVALID_MEDIA_FILE');
 return file;
}
const image=/\.(?:png|jpe?g|tiff?|exr|dpx|tga|bmp)$/i;
function sequence(files){
 if(!Array.isArray(files)||files.length<2||files.length>10000)throw Error('SEQUENCE_FILES_REQUIRED');
 const sources=files.map(f=>checkFile(f,image)),first=path.parse(sources[0]);
 const match=/^(.*?)([0-9]+)$/.exec(first.name);
 if(!match||match[2].length>12)throw Error('SEQUENCE_NUMBER_REQUIRED');
 const prefix=match[1],len=match[2].length,base=Number(match[2]);
 for(const [i,file] of sources.entries()){
  const next=String(base+i).padStart(len,'0');
  if(next.length!==len||file.toLowerCase()!==path.join(first.dir,prefix+next+first.ext).toLowerCase())
   throw Error('SEQUENCE_NOT_CONTIGUOUS');
 }
 // After Effects enumerates neighboring frames itself. Do not silently include undeclared siblings.
 const count=fs.readdirSync(first.dir).filter(v=>{
   const {name,ext}=path.parse(v);
   return ext.toLowerCase()===first.ext.toLowerCase()&&name.slice(0,prefix.length).toLowerCase()===prefix.toLowerCase()&&
     /^[0-9]+$/.test(name.slice(prefix.length));
 }).length;
 if(count!==sources.length)throw Error('SEQUENCE_FOLDER_HAS_UNDECLARED_FRAMES');
 return sources;
}
function digest(file){
 const h=crypto.createHash('sha256'),fd=fs.openSync(file,'r'),buf=Buffer.allocUnsafe(1024*1024);
 try{for(let n;(n=fs.readSync(fd,buf,0,buf.length,null));)h.update(buf.subarray(0,n));return h.digest('hex');}
 finally{fs.closeSync(fd);}
}
function validate(action,p,h){
 const {id,fields,name,number,vector,record,bool,requireValid:check,shape}=h;
 const o=p.settings,one=(...options)=>v=>options.includes(v);
 const n=v=>number(v),gain=v=>number(v,0,100),vec2=v=>vector(v,2),vec3=v=>vector(v,3),color=v=>vector(v,4,0,1);
 if(['splitLayer','layerAction','cameraRig','trackerOverlay','addMediaControl','buildShape'].includes(action))check(id(p.layerId),'INVALID_LAYER_ID');
 switch(action){
 case 'footageInfo':check(id(p.itemId),'INVALID_ITEM_ID');break;
 case 'manageFootage':
  check(id(p.itemId),'INVALID_ITEM_ID');
  check(one('relink','replace','attachProxy','clearProxy','toggleProxy','interpret')(p.mode),'UNKNOWN_FOOTAGE_ACTION');
  if(['relink','replace','attachProxy'].includes(p.mode)){
   p.sourcePath=checkFile(p.sourcePath,/\.(?:mov|mp4|m4v|mxf|avi|wav|aiff?|mp3|m4a|flac|mpg|mpeg|png|jpe?g|tiff?|exr|dpx|tga|bmp|psd|ai)$/i);
   check(/^[a-f0-9]{64}$/.test(p.expectedSha256)&&digest(p.sourcePath)===p.expectedSha256,'FOOTAGE_DIGEST_MISMATCH');
   if(o!==undefined)fields(o,{expectedName:name,allowFormatChange:bool});
  }else{
   check(p.sourcePath===undefined&&p.expectedSha256===undefined,'UNEXPECTED_MEDIA');
   if(p.mode==='interpret'){
    fields(o,{conformFrameRate:v=>v===0||number(v,1,99),loop:v=>id(v)&&v<=9999,
     alphaMode:one('IGNORE','STRAIGHT','PREMULTIPLIED'),invertAlpha:bool,premulColor:v=>vector(v,3,0,1),
     fieldSeparationType:one('OFF','UPPER_FIELD_FIRST','LOWER_FIELD_FIRST')});
    check(!(o.alphaMode==='IGNORE'&&(o.invertAlpha!==undefined||o.premulColor)),'ALPHA_SETTINGS_CONFLICT');
   }else if(p.mode==='toggleProxy')fields(o,{enabled:bool});
   else check(o===undefined,'UNEXPECTED_FOOTAGE_SETTINGS');
  }
  break;
 case 'importSequence':
  p.sources=sequence(p.sources);
  if(p.frameRate!==undefined)check(number(p.frameRate,1,99),'INVALID_SEQUENCE_FRAME_RATE');
  break;
 case 'updateComposition':
  if(o!==undefined){
   fields(o,{reviewedDuration:v=>number(v,0.001,10800),affectedLayerIds:v=>Array.isArray(v)&&v.every(id),keysPastEnd:v=>Number.isSafeInteger(v)&&v>=0});
   check(p.values?.duration===o.reviewedDuration&&Array.isArray(o.affectedLayerIds)&&o.keysPastEnd!==undefined,'DURATION_REVIEW_REQUIRED');
  }
  break;
 case 'sequenceLayers':
  if(o!==undefined){fields(o,{dissolve:one('front','both')});check(p.overlap>0&&p.layerIds?.length>=2,'DISSOLVE_NEEDS_OVERLAP');}
  break;
 case 'splitLayer':check(number(p.at,0,10800),'INVALID_SPLIT_POINT');break;
 case 'layerAction':
  check(one('centerAnchor','fit','fitWidth','fitHeight','reverseLayer','reverseKeys','textToShapes','textToMasks','vectorToShapes','audioToKeys')(p.mode),'UNSUPPORTED_LAYER_ACTION');
  if(p.mode==='reverseKeys'){
   fields(o,{path:v=>Array.isArray(v)&&v.length>0&&v.length<65,range:v=>vector(v,2,0,10800)&&v[0]<v[1]});
   check(o.path&&o.range,'KEY_SELECTOR_REQUIRED');
   for(const part of o.path){fields(part,{matchName:name,index:id,name,occurrence:id});check(name(part.matchName),'KEY_SELECTOR_REQUIRED');}
  }else if(o!==undefined)throw Error('UNEXPECTED_ACTION_SETTINGS');
  break;
 case 'trackerOverlay':fields(o,{enabled:bool,probeSaved:bool});check(typeof o.enabled==='boolean','VISIBLE_STATE_REQUIRED');break;
 case 'cameraRig':
  fields(o,{origin:vec3,xPoint:vec3,planePoint:vec3,attachLayerId:id,name});
  check(o.origin&&o.xPoint&&o.planePoint&&o.attachLayerId!==p.layerId,'WORLD_POINTS_REQUIRED');break;
 case 'probeRenderTemplates':
  fields(o,{disposable:v=>v===true,kind:one('render','output'),filter:v=>record(v)&&Object.keys(v).length<=20&&
   Object.entries(v).every(([k,x])=>name(k)&&!['constructor','__proto__','prototype'].includes(k)&&name(x)),offset:v=>v===0||id(v),limit:v=>id(v)&&v<=20});
  check(o.disposable&&o.kind,'DISPOSABLE_PROJECT_REQUIRED');
  if(p.query!==undefined)check(name(p.query),'INVALID_QUERY');break;
 case 'renderTemplates':if(p.query!==undefined)check(name(p.query),'INVALID_QUERY');break;
 case 'addMediaControl':check(name(p.name),'INVALID_NAME');break;
 case 'applyPreset':if(o!==undefined)fields(o,{detailLimit:v=>id(v)&&v<=200});break;
 case 'applyMotionSolution':if(o!==undefined)fields(o,{plateLayerId:id});break;
 case 'stabilizationStatus':
  if(o!==undefined||p.sources!==undefined){
   check(record(o)&&Array.isArray(p.sources)&&p.sources.length>=12&&p.sources.length<=60&&p.sources.length%2===0,'PAIRED_STABILIZATION_SAMPLES_REQUIRED');
   fields(o,{times:v=>Array.isArray(v)&&v.length*2===p.sources.length&&v.every((t,i)=>number(t,0,10800)&&(!i||t>v[i-1])),
    receipts:v=>{
     fields(v,{before:name,started:name,after:name,restored:name});
     return Object.keys(v).length===4&&new Set(Object.values(v)).size===4&&p.sources.length<=24;
    },
    maxZoom:v=>number(v,1,2),maxJitterRatio:v=>number(v,.01,.99),maxErrorPx:v=>number(v,.1,20)});
   check(o.times&&!!p.expectedFingerprint,'STABILIZATION_FINGERPRINT_REQUIRED');
   p.sources=p.sources.map(v=>checkFile(v,/\.png$/i));
   check(new Set(p.sources.map(f=>f.toLowerCase())).size===p.sources.length,'DUPLICATE_STABILIZATION_SAMPLE');
  }break;
 case 'addGradient':{
  check(p.name===undefined||name(p.name),'INVALID_GRADIENT_NAME');
  fields(o,{type:one('linear','radial'),start:v=>vector(v,2,-30000,30000),end:v=>vector(v,2,-30000,30000),
   stops:v=>Array.isArray(v)&&v.length>=2&&v.length<=16});
  check(o.start&&o.end&&o.stops&&o.type&&Math.hypot(o.end[0]-o.start[0],o.end[1]-o.start[1])>=1,'INVALID_GRADIENT_VECTOR');
  for(const [i,stop] of o.stops.entries()){
   fields(stop,{at:v=>number(v,0,1),color:v=>vector(v,3,0,1)});
   check(stop.color&&stop.at!==undefined&&(i===0?stop.at===0:stop.at-o.stops[i-1].at>=.001-1e-8),'GRADIENT_STOPS_MUST_INCREASE');
  }
  check(o.stops.at(-1).at===1,'GRADIENT_END_REQUIRED');
  break;
 }
 case 'buildShape':{
  let total=0;
  function validGroup(group,depth){
   check(depth<=12&&record(group),'INVALID_VECTOR_GROUP');
   fields(group,{name,transform:v=>{
    fields(v,{anchor:vec2,position:vec2,scale:vec2,rotation:n,opacity:gain,skew:n,axis:n});return true;
   },items:v=>Array.isArray(v)&&v.length>0});
   check(group.items,'VECTOR_CONTENTS_REQUIRED');
   for(const x of group.items){
    check(++total<=256&&record(x)&&name(x.kind),'INVALID_VECTOR_ENTRY');
    const base={kind:name,name},positive=v=>number(v,.0001,100000);
    const dash=v=>Array.isArray(v)&&v.length>=2&&v.length<=6&&v.length%2===0&&v.every(positive);
    const stroke={width:positive,join:one('miter','round','bevel'),cap:one('butt','round','square'),dashes:dash,offset:n};
    switch(x.kind){
    case 'group':fields(x,{...base,group:record});validGroup(x.group,depth+1);break;
    case 'rect':case 'ellipse':
     fields(x,{...base,position:vec2,size:v=>vector(v,2,.0001,100000),...(x.kind==='rect'?{roundness:v=>number(v,0,100000)}:{})});
     check(x.size,'SHAPE_SIZE_REQUIRED');break;
    case 'star':case 'polygon':
     fields(x,{...base,position:vec2,points:v=>id(v)&&v>=3&&v<=1000,rotation:n,outerRadius:positive,...(x.kind==='star'?{innerRadius:positive}:{})});
     check(x.points&&x.outerRadius&&(x.kind!=='star'||x.innerRadius<x.outerRadius),'INVALID_POLYSTAR');break;
    case 'path':fields(x,{...base,geometry:record});shape(x.geometry);break;
    case 'fill':case 'stroke':
     fields(x,{...base,color,opacity:gain,...(x.kind==='stroke'?stroke:{})});check(x.color&&(x.kind!=='stroke'||x.width),'SHAPE_STYLE_REQUIRED');break;
    case 'gradientFill':case 'gradientStroke':
     if(x.stops!==undefined)throw Error('GRADIENT_STOPS_CUSTOM_VALUE_USE_ADD_GRADIENT');
     fields(x,{...base,type:one('linear','radial'),start:vec2,end:vec2,opacity:gain,...(x.kind==='gradientStroke'?stroke:{})});
     check(x.type&&x.start&&x.end&&x.start.some((v,i)=>v!==x.end[i])&&(x.kind!=='gradientStroke'||x.width),'INVALID_GRADIENT');break;
    case 'operator':
     fields(x,{...base,operator:one('Trim','Repeater','Merge','Offset','RC','Roughen','Wiggler','PB','Twist','Zigzag')});
     check(x.operator,'OPERATOR_REQUIRED');break;
    default:throw Error('UNKNOWN_VECTOR_ENTRY');
    }
    if(x.offset!==undefined)check(x.dashes,'STROKE_DASHES_REQUIRED');
   }
  }
  validGroup(o,1);break;
 }
 }
}
module.exports={routes,read,validate};
