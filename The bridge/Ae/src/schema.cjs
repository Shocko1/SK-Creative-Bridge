'use strict';
// The panel and offline callers share one input validator. Only named actions reach ExtendScript.
const fs=require('fs'), path=require('path');
const routes={
    '/project':['importProject','createFolder','updateItem'],
    '/composition':['updateComposition','duplicateComposition'],
    '/layer':['addItemLayer','duplicateLayer','updateLayer','sequenceLayers','precompose'],
    '/property':['inspectTree','readProperty','readKeys','setProperty','editKeys'],
    '/mask':['addMask'], '/shape':['addShape'], '/text':['updateText']
};
const advanced=require('./advanced-schema.cjs');
for(const [route,actions] of Object.entries(advanced.routes))routes[route]=[...(routes[route]||[]),...actions];
const read=new Set(['inspectTree','readProperty','readKeys',...advanced.read]);
const mutations=new Set(Object.values(routes).flat().filter(a=>!read.has(a)));
const id=v=>Number.isSafeInteger(v) && v>0;
const record=v=>v && typeof v==='object' && !Array.isArray(v);
const number=(v,a=-Infinity,b=Infinity)=>Number.isFinite(v)&&v>=a&&v<=b;
const name=v=>typeof v==='string'&&v.trim()&&v.length<=255&&!/[\x00-\x1f]/.test(v);
const vector=(v,n,a,b)=>Array.isArray(v)&&v.length===n&&v.every(x=>number(x,a,b));
const bool=v=>typeof v==='boolean';
function requireValid(test,code){ if(!test)throw Error(code); }
function fields(v,validators){
    requireValid(record(v)&&Object.keys(v).length,'EMPTY_UPDATE');
    for(const [key,value] of Object.entries(v)){
        requireValid(Object.prototype.hasOwnProperty.call(validators,key)&&validators[key](value),'INVALID_UPDATE_FIELD_'+key);
    }
}
function shape(v){
    requireValid(record(v)&&bool(v.closed)&&Array.isArray(v.vertices)&&v.vertices.length>=(v.closed?3:2)
        &&v.vertices.every(p=>vector(p,2)),'INVALID_PATH_GEOMETRY');
    for(const key of ['inTangents','outTangents'])if(v[key]!==undefined)
        requireValid(Array.isArray(v[key])&&v[key].length===v.vertices.length&&v[key].every(p=>vector(p,2)),'INVALID_PATH_TANGENTS');
}
function validateValue(v) {
    if(record(v)){
        if(v.vertices)shape(v);
        else fields(v,{targetLayerId:x=>x===null||id(x)});
    } else requireValid(number(v)||bool(v)||(Array.isArray(v)&&[2,3,4].includes(v.length)&&v.every(x=>number(x))),'INVALID_PROPERTY_VALUE');
}
function page(p){
    p.offset=p.offset??0;p.limit=p.limit??100;
    requireValid(Number.isSafeInteger(p.offset)&&p.offset>=0&&id(p.limit)&&p.limit<=500,'INVALID_PAGE');
    if(p.offset>0)requireValid(id(p.expectedRevision),'EXPECTED_PROJECT_REVISION_REQUIRED');
    if(p.query!==undefined)requireValid(name(p.query),'INVALID_QUERY');
}
function validate(route,action,p) {
    if(action==='importMedia'&&p.sourcePath!==undefined){
        requireValid(p.sources===undefined,'AMBIGUOUS_IMPORT_SOURCE');
        p.sources=[p.sourcePath];delete p.sourcePath;
    }
    if(action==='setProperty'&&p.expected!==undefined){
        requireValid(p.expectedValue===undefined,'AMBIGUOUS_EXPECTED_VALUE');
        p.expectedValue=p.expected;delete p.expected;
    }
    if(p.documentInstance!==undefined)requireValid(name(p.documentInstance),'INVALID_DOCUMENT_INSTANCE');
    if(p.dryRun!==undefined)requireValid(bool(p.dryRun),'INVALID_DRY_RUN');
    if(p.dryRun===true) {
        requireValid(p.phase===undefined||p.phase==='preview','INVALID_PHASE');p.phase='preview';
    }
    if(p.phase!==undefined)requireValid(p.phase==='apply'||(p.phase==='preview'&&mutations.has(action)),'PREVIEW_UNAVAILABLE');
    if(action==='effectCatalog')page(p);
    if(!routes[route]?.includes(action))return;
    if(mutations.has(action)&&p.phase!=='preview')requireValid(id(p.expectedRevision),'EXPECTED_PROJECT_REVISION_REQUIRED');
    advanced.validate(action,p,{id,fields,name,number,vector,record,bool,requireValid,page,shape});
    if(route!=='/project'&&action!=='fonts'&&(action!=='inspectTree'||p.compId!==undefined))requireValid(id(p.compId),'INVALID_COMPOSITION_ID');
    if(['duplicateLayer','updateLayer','readProperty','readKeys','setProperty','editKeys','addMask','addShape','updateText'].includes(action)||p.layerId!==undefined)
        requireValid(id(p.layerId)&&id(p.compId),'INVALID_LAYER_ID');
    if(p.name!==undefined)requireValid(name(p.name),'INVALID_NAME');
    if(['updateItem','addItemLayer'].includes(action))requireValid(id(p.itemId),'INVALID_ITEM_ID');
    if(p.folderId!==undefined)requireValid(id(p.folderId),'INVALID_FOLDER_ID');
    if(action==='createFolder')requireValid(name(p.name),'INVALID_NAME');
    if(action==='updateItem')requireValid(p.folderId||p.name,'EMPTY_UPDATE');
    if(action==='importProject'){
        requireValid(name(p.sourcePath)&&path.isAbsolute(p.sourcePath)&&/\.aep$/i.test(p.sourcePath),'INVALID_SOURCE_PROJECT');
        p.sourcePath=fs.realpathSync(p.sourcePath);
        const existing=fs.realpathSync(p.projectPath), src=fs.statSync(p.sourcePath), dst=fs.statSync(existing);
        requireValid(src.isFile()&&/\.aep$/i.test(p.sourcePath)&&p.sourcePath.toLowerCase()!==existing.toLowerCase()
            &&!(src.ino&&src.ino===dst.ino&&src.dev===dst.dev),'SELF_IMPORT_OR_INVALID_PROJECT');
        if(p.compName!==undefined)requireValid(name(p.compName),'INVALID_COMPOSITION_NAME');
    }
    if(action==='updateComposition'){
        fields(p.values,{name,width:v=>id(v)&&v<=30000,height:v=>id(v)&&v<=30000,pixelAspect:v=>number(v,0.01,100),
            duration:v=>number(v,0.001,10800),frameRate:v=>number(v,1,99),bgColor:v=>vector(v,3,0,1),motionBlur:bool,
            shutterAngle:v=>number(v,0,720),workAreaStart:v=>number(v,0,10800),workAreaDuration:v=>number(v,0.001,10800),
            renderer:name});
        if(p.values.renderer)requireValid(Object.keys(p.values).length===1,'SET_RENDERER_SEPARATELY');
    }
    if(action==='duplicateComposition'&&p.deep!==undefined)requireValid(bool(p.deep),'INVALID_DEEP_FLAG');
    if(action==='updateLayer'){
        fields(p.values,{name,label:v=>Number.isInteger(v)&&number(v,0,16),enabled:bool,solo:bool,shy:bool,
            audioEnabled:bool,guideLayer:bool,adjustmentLayer:bool,effectsActive:bool,motionBlur:bool,
            frameBlendingType:v=>['NO_FRAME_BLEND','FRAME_MIX','PIXEL_MOTION'].includes(v),
            quality:v=>['DRAFT','BEST','WIREFRAME'].includes(v),samplingQuality:v=>['BILINEAR','BICUBIC'].includes(v),
            collapseTransformation:bool,blendingMode:v=>['NORMAL','ADD','MULTIPLY','SCREEN','OVERLAY','SOFT_LIGHT','HARD_LIGHT','DARKEN','LIGHTEN','DIFFERENCE','COLOR','LUMINOSITY'].includes(v),
            startTime:v=>number(v,-10800,10800),inPoint:v=>number(v,-10800,10800),outPoint:v=>number(v,-10800,10800),
            stretch:v=>number(Math.abs(v),1,9900)&&number(v),above:id,below:id});
        const keys=Object.keys(p.values);
        if(keys.some(k=>['above','below','startTime','stretch'].includes(k)))requireValid(keys.length===1,'SEPARATE_TIMING_OR_ORDER_CHANGE');
    }
    if(action==='sequenceLayers'||action==='precompose'){
        requireValid(Array.isArray(p.layerIds)&&p.layerIds.length&&p.layerIds.every(id)&&new Set(p.layerIds).size===p.layerIds.length,'INVALID_LAYER_IDS');
        if(action==='precompose') {
            requireValid(name(p.name)&&bool(p.moveAllAttributes),'INVALID_PRECOMPOSE');
            requireValid(p.moveAllAttributes||p.layerIds.length===1,'LEAVE_ATTRIBUTES_REQUIRES_ONE_LAYER');
        } else requireValid(number(p.start,0,10800)&&number(p.overlap??0,0,10800),'INVALID_LAYER_SEQUENCE');
    }
    if(route==='/property'||action==='addTemplateControl'){
        if(action==='inspectTree'){
            p.path=p.path??[]; p.depth=p.depth??2;page(p);
            requireValid(id(p.depth)&&p.depth<=32,'INVALID_DEPTH');
            if(p.path.length)requireValid(id(p.layerId),'INVALID_LAYER_ID');
        }
        requireValid(Array.isArray(p.path)&&p.path.length<=64&&(p.path.length||action==='inspectTree'),'INVALID_PROPERTY_PATH');
        for(const segment of p.path){
            fields(segment,{matchName:name,index:id,name,occurrence:id,expectedType:name,expectedValueType:name});
            requireValid(segment.matchName||segment.index||segment.name,'INVALID_PROPERTY_SELECTOR');
            if(segment.occurrence)requireValid(segment.matchName||segment.name,'INVALID_OCCURRENCE');
        }
        if(p.at!==undefined)requireValid(number(p.at,0,10800),'INVALID_TIME');
        if(action==='readKeys')page(p);
        if(action==='setProperty')validateValue(p.value);
        if(action==='editKeys'){
            requireValid(['add','merge','replace','delete'].includes(p.mode)&&vector(p.range,2,0,10800)&&p.range[0]<=p.range[1],'INVALID_KEY_RANGE');
            if(p.mode==='delete')requireValid(!p.keys||Array.isArray(p.keys)&&!p.keys.length,'UNEXPECTED_KEYS');
            else requireValid(Array.isArray(p.keys)&&p.keys.length,'INVALID_KEYFRAMES');
            let prior=-1;
            for(const key of p.keys||[]){
                requireValid(record(key)&&number(key.at,...p.range)&&prior<key.at,'INVALID_KEY_TIME');prior=key.at;
                validateValue(key.value);
                if(key.interpolation!==undefined)requireValid(['HOLD','LINEAR','BEZIER'].includes(key.interpolation),'INVALID_INTERPOLATION');
                for(const field of ['incoming','outgoing'])if(key[field]!==undefined)
                    requireValid(['HOLD','LINEAR','BEZIER'].includes(key[field])&&key.interpolation===undefined,'AMBIGUOUS_INTERPOLATION');
                if(key.incoming!==undefined||key.outgoing!==undefined)requireValid(key.incoming&&key.outgoing,'INCOMPLETE_INTERPOLATION');
                if(key.easeIn!==undefined||key.easeOut!==undefined)requireValid(key.easeIn&&key.easeOut&&!key.ease,'AMBIGUOUS_EASE');
                for(const field of ['ease','easeIn','easeOut'])if(key[field]!==undefined)
                    requireValid((key.interpolation==='BEZIER'||key.incoming==='BEZIER'||key.outgoing==='BEZIER')&&Array.isArray(key[field])&&
                    key[field].length>0&&key[field].every(e=>record(e)&&number(e.speed)&&number(e.influence,0.1,100)),'INVALID_EASE');
                if(key.inTangent!==undefined||key.outTangent!==undefined)
                    requireValid([2,3].includes(key.inTangent?.length)&&vector(key.inTangent,key.inTangent.length)&&
                    vector(key.outTangent,key.inTangent.length),'INVALID_SPATIAL_TANGENT');
                for(const field of ['spatialAuto','spatialContinuous','temporalAuto','temporalContinuous','roving'])
                    if(key[field]!==undefined)requireValid(bool(key[field]),'INVALID_KEY_FLAG');
                if(key.inTangent&&key.spatialAuto||key.temporalAuto&&(key.ease||key.easeIn))throw Error('CONFLICTING_KEY_CONTROLS');
            }
        }
    }
    if(action==='addMask'||action==='addShape')shape(p.geometry);
    if(action==='addMask'){
        if(p.mode!==undefined)requireValid(['ADD','SUBTRACT','INTERSECT','LIGHTEN','DARKEN','DIFFERENCE','NONE'].includes(p.mode),'INVALID_MASK_MODE');
        if(p.inverted!==undefined)requireValid(bool(p.inverted),'INVALID_MASK_INVERSION');
        if(p.feather!==undefined)requireValid(vector(p.feather,2,0,32000),'INVALID_FEATHER');
        if(p.opacity!==undefined)requireValid(number(p.opacity,0,100),'INVALID_MASK_OPACITY');
        if(p.expansion!==undefined)requireValid(number(p.expansion,-32000,32000),'INVALID_MASK_EXPANSION');
    }
    if(action==='addShape'){
        if(p.fill!==undefined)requireValid(vector(p.fill,4,0,1),'INVALID_SHAPE_FILL');
        if(p.stroke!==undefined)requireValid(vector(p.stroke,4,0,1)&&number(p.strokeWidth,0.001,32000),'INVALID_SHAPE_STROKE');
        if(p.operators!==undefined)requireValid(Array.isArray(p.operators)&&p.operators.every(k=>
            ['Trim','Repeater','Merge','Offset','RC','Roughen','Wiggler','PB','Twist','Zigzag'].includes(k)),'INVALID_SHAPE_OPERATOR');
    }
    if(action==='updateText')fields(p.values,{
        fontCapsOption:name,text:v=>typeof v==='string'&&!v.includes('\0'),font:name,fontSize:v=>number(v,0.1,1296),direction:v=>['rtl','ltr'].includes(v),
        justification:v=>['left','center','right'].includes(v),tracking:v=>number(v),leading:v=>number(v,0),baselineShift:v=>number(v),
        fillColor:v=>vector(v,3,0,1),strokeColor:v=>vector(v,3,0,1),strokeWidth:v=>number(v,0),applyStroke:bool,applyFill:bool,strokeOverFill:bool
    });
}
module.exports={routes,read,mutations,validate};
