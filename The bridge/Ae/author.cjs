'use strict';
const fs=require('fs'),path=require('path');
const output=require('./src/output.cjs');
const finite = (value,min,max)=>Number.isFinite(value) && value >= min && value <= max;
const vector = (value,n)=>Array.isArray(value) && value.length === n && value.every(Number.isFinite);
const color = value=>vector(value,3) && value.every(x=>finite(x,0,1));
const name = (value,max)=>typeof value === 'string' && value.trim().length > 0 &&
    value.length <= max && !/[\x00-\x1f]/.test(value);

function validate(plan) {
    if (!plan || typeof plan.outputDir !== 'string' || !path.isAbsolute(plan.outputDir) ||
        !Number.isInteger(plan.width) || !finite(plan.width,1,30000) ||
        !Number.isInteger(plan.height) || !finite(plan.height,1,30000) ||
        !finite(plan.fps,1,120) || !finite(plan.duration,0.001,10800) ||
        (plan.pixelAspect !== undefined && !finite(plan.pixelAspect,0.01,100))) throw Error('INVALID_COMPOSITION');
    if (plan.compName !== undefined && !name(plan.compName,150)) throw Error('INVALID_COMPOSITION_NAME');
    if(plan.workArea!==undefined&&(!plan.workArea||!finite(plan.workArea.start,0,plan.duration)||!finite(plan.workArea.duration,0.001,plan.duration)||
        plan.workArea.start+plan.workArea.duration>plan.duration+1e-7))throw Error('INVALID_WORK_AREA');
    for (const flag of ['transparent','captionTemplate','exportMogrt'])
        if (plan[flag] !== undefined && typeof plan[flag] !== 'boolean') throw Error('INVALID_PLAN_FLAG');
    if (plan.background !== undefined && !color(plan.background)) throw Error('INVALID_BACKGROUND');
    if (plan.captionTemplate && (!plan.templateName || !/^[A-Za-z0-9 _-]{1,100}$/.test(plan.templateName))) throw Error('INVALID_TEMPLATE_NAME');
    output.authorPaths(plan);
    validateLayers(plan.layers,plan.duration);
    return plan;
}

function validateLayers(layers,duration) {
    if (!Array.isArray(layers) || !layers.length) throw Error('INVALID_LAYERS');
    for (const layer of layers) {
        if (!layer || !['text','boxText','solid','rectangle','ellipse','image','footage','null','camera','light'].includes(layer.kind) ||
            !finite(layer.start,0,duration) || !finite(layer.end,layer.start+0.001,duration)) throw Error('INVALID_LAYER');
        if (layer.name !== undefined && !name(layer.name,150)) throw Error('INVALID_LAYER_NAME');
        if (layer.threeD !== undefined && typeof layer.threeD !== 'boolean') throw Error('INVALID_3D_FLAG');
        if (layer.easing !== undefined && !['linear','hold','bezier','host'].includes(layer.easing)) throw Error('INVALID_EASING');
        const camera = layer.kind === 'camera';
        const dimensions = camera || layer.kind==='light'||layer.threeD ? 3 : 2;
        if(layer.oneNode!==undefined&&(!camera||typeof layer.oneNode!=='boolean'||layer.oneNode&&(layer.pointOfInterest||layer.animation?.pointOfInterest)))
            throw Error('INVALID_CAMERA_ORIENTATION_MODE');
        if(layer.kind==='light'&&!['POINT','SPOT','PARALLEL','AMBIENT'].includes(layer.lightType))throw Error('INVALID_LIGHT_TYPE');
        if(layer.kind==='solid'&&(!vector(layer.size,2)||layer.size.some(x=>!Number.isInteger(x)||x<4||x>30000)))throw Error('INVALID_SOLID_SIZE');
        if(layer.kind==='boxText'&&(!vector(layer.size,2)||layer.size.some(x=>!finite(x,1,30000))))throw Error('INVALID_TEXT_BOX');
        if (!vector(layer.position,dimensions)) throw Error('INVALID_LAYER_POSITION');
        if (['text','boxText'].includes(layer.kind) && (typeof layer.text !== 'string' || layer.text.length > 10000 ||
            !finite(layer.fontSize ?? 60,1,1000) || (layer.font !== undefined && !name(layer.font,150)))) throw Error('INVALID_TEXT');
        if (['rectangle','ellipse'].includes(layer.kind) && (!vector(layer.size,2) || layer.size.some(v=>!finite(v,0.01,100000))))
            throw Error('INVALID_SHAPE');
        if (layer.roundness !== undefined && !finite(layer.roundness,0,100000)) throw Error('INVALID_SHAPE');
        if (['image','footage'].includes(layer.kind) && (typeof layer.sourcePath !== 'string' ||
            !path.isAbsolute(layer.sourcePath) || !fs.existsSync(layer.sourcePath) || !fs.statSync(layer.sourcePath).isFile()))
            throw Error(layer.kind === 'image' ? 'IMAGE_NOT_FOUND' : 'FOOTAGE_NOT_FOUND');
        function verifySamples(rows,kind){
            if(layer.kind!=='footage'||!Array.isArray(rows)||!rows.length||rows.length>4000)throw Error('INVALID_PICTURE_MAP');
            let at=-1;
            for(const row of rows){
                const v=row?.value;
                if(!finite(row?.at,0,layer.end-layer.start+1e-7)||row.at<=at||
                    !(kind==='time'?finite(row.source,0,108000):kind==='anchor'?vector(v,2):
                      (Number.isFinite(v)||typeof v==='boolean'||Array.isArray(v)&&v.length>0&&v.length<=4&&v.every(Number.isFinite))))
                    throw Error('INVALID_PICTURE_SAMPLE');
                at=row.at;
            }
            if(kind==='time'&&(rows.length<2||rows[0].at!==0||Math.abs(at-(layer.end-layer.start))>1e-7))throw Error('INCOMPLETE_TIME_MAP');
        }
        if(layer.sourceTimeMap!==undefined)verifySamples(layer.sourceTimeMap,'time');
        if(layer.anchorFraction!==undefined)verifySamples(layer.anchorFraction,'anchor');
        if(layer.mappedEffects!==undefined){
            if(!Array.isArray(layer.mappedEffects)||layer.mappedEffects.length>64)throw Error('INVALID_PICTURE_EFFECTS');
            for(const effect of layer.mappedEffects){
                if(!/^ADBE [A-Za-z0-9 ._-]{1,120}$/.test(effect.matchName)||!Array.isArray(effect.controls)||effect.controls.length>200)throw Error('INVALID_PICTURE_EFFECT');
                for(const c of effect.controls){if(!name(c.name,180))throw Error('INVALID_CONTROL_NAME');verifySamples(c.frames,'value');}
            }
        }
        if (layer.sourceOffset !== undefined && (layer.kind !== 'footage' || !finite(layer.sourceOffset,0,108000)))
            throw Error('INVALID_SOURCE_OFFSET');
        for (const flag of ['audioEnabled','videoEnabled'])
            if (layer[flag] !== undefined && (layer.kind !== 'footage' || typeof layer[flag] !== 'boolean')) throw Error('INVALID_FOOTAGE_FLAG');
        if (layer.color !== undefined && !color(layer.color)) throw Error('INVALID_COLOR');
        if (layer.pointOfInterest !== undefined && (!camera || !vector(layer.pointOfInterest,3))) throw Error('INVALID_CAMERA_TARGET');
        if (layer.zoom !== undefined && (!camera || !finite(layer.zoom,1,500000))) throw Error('INVALID_CAMERA_ZOOM');
        if (layer.animation !== undefined && (!layer.animation || typeof layer.animation !== 'object' || Array.isArray(layer.animation)))
            throw Error('INVALID_ANIMATION');
        const properties = camera ? ['position','rotation','xRotation','yRotation','orientation','pointOfInterest','zoom']
            : ['position','scale','opacity','rotation',...(layer.threeD ? ['xRotation','yRotation','orientation'] : [])];
        for (const [key,keys] of Object.entries(layer.animation || {})) {
            if (!properties.includes(key) || !Array.isArray(keys) || !keys.length)
                throw Error('INVALID_ANIMATION');
            let previous = -1;
            for (const frame of keys) {
                if (!frame || !finite(frame.at,0,layer.end-layer.start+0.000000001) || frame.at <= previous ||
                    !validKeyValue(key,frame.value,dimensions)) throw Error('INVALID_KEYFRAME');
                previous = frame.at;
            }
        }
    }
    return layers;
}

function validKeyValue(key,value,dimensions) {
    if (['position','scale'].includes(key)) return vector(value,dimensions);
    if (['orientation','pointOfInterest'].includes(key)) return vector(value,3);
    if (key === 'opacity') return finite(value,0,100);
    if (key === 'zoom') return finite(value,1,500000);
    return Number.isFinite(value);
}

function exportTemplate(comp,outputDir){var section='Main Pref Section v2',key='Pref_MOGRT_EXPORT_TYPEKIT_FONTS';if(!app.preferences.havePref(section,key))throw Error('FONT_WARNING_PREFERENCE_UNSUPPORTED');var previous=app.preferences.getPrefAsBool(section,key);try{app.preferences.savePrefAsBool(section,key,false);return comp.exportAsMotionGraphicsTemplate(false,outputDir);}finally{app.preferences.savePrefAsBool(section,key,previous);}}
function build(p,resultPath,progressPath){validate(p);const paths=output.authorPaths(p);const json=JSON.stringify(p).replace(/\u2028/g,'\\u2028').replace(/\u2029/g,'\\u2029');return `/* Generated typed motion plan; no third-party script evaluation. */
(function(){${fs.readFileSync(path.join(__dirname,'src','layers.jsx'),'utf8')}${exportTemplate.toString()}var p=${json},resultPath=${JSON.stringify(resultPath)},projectFile=new File(${JSON.stringify(paths.projectPath)}),previewFile=new File(${JSON.stringify(paths.previewPath)}),mogrtFile=${paths.mogrt?'new File('+JSON.stringify(paths.mogrt)+')':'null'};
function quote(v){return '"'+String(v).replace(/\\\\/g,'\\\\\\\\').replace(/"/g,'\\\\"').replace(/\\r/g,'\\\\r').replace(/\\n/g,'\\\\n')+'"';}function result(s,dest){var f=new File(dest||resultPath);f.encoding='UTF-8';if(!f.open('w'))throw new Error('RESULT_WRITE_FAILED');var fields=[];for(var key in s)if(s.hasOwnProperty(key)){var val=s[key];fields.push(quote(key)+':'+(typeof val==='string'?quote(val):String(val)));}f.write('{'+fields.join(',')+'}');f.close();}
var progressPath=${JSON.stringify(progressPath||null)};function progress(stage,comp){if(progressPath)result({stage:stage, projectPath:projectFile.fsName, compId:comp.id, compName:comp.name},progressPath);}
var undoOpen=false;
try{if(projectFile.exists||previewFile.exists||(mogrtFile&&mogrtFile.exists))throw new Error('OUTPUT_ALREADY_EXISTS');if(app.project&&(app.project.file||app.project.numItems>0||app.project.dirty===true))throw new Error('CLOSE_EXISTING_AE_PROJECT_FIRST');if(!app.project)app.newProject();app.beginUndoGroup('SK authored motion');undoOpen=true;var comp=app.project.items.addComp(p.compName||'SK Authored Motion',p.width,p.height,p.pixelAspect||1,p.duration,p.fps);comp.bgColor=[0,0,0];var bg=comp.layers.addSolid(p.background||[0,0,0],'Background',p.width,p.height,p.pixelAspect||1,p.duration),textControls=[];if(p.captionTemplate||p.transparent)bg.remove();
var i;
addMotionLayers(comp,p.layers,p.captionTemplate,textControls);
if(p.workArea){comp.workAreaDuration=p.workArea.duration;comp.workAreaStart=p.workArea.start;if(Math.abs(comp.workAreaDuration-p.workArea.duration)>1e-5||Math.abs(comp.workAreaStart-p.workArea.start)>1e-5)throw Error('WORK_AREA_UNVERIFIED');}
app.endUndoGroup();undoOpen=false;
if(projectFile.exists)throw new Error('OUTPUT_PROJECT_ALREADY_EXISTS');
app.project.save(projectFile);
var layerCount=comp.numLayers,compId=comp.id,compName=comp.name;
progress('projectSaved',comp);
if(previewFile.exists)throw new Error('OUTPUT_PREVIEW_ALREADY_EXISTS');
comp.saveFrameToPng(Math.max(0,Math.min(p.duration/2,p.duration-1/p.fps)),previewFile);
if(p.exportMogrt){comp.motionGraphicsTemplateName=p.templateName||'SK Authored Motion';for(i=0;i<textControls.length;i++){if(!textControls[i].canAddToMotionGraphicsTemplate(comp))throw new Error('TEXT_CONTROL_NOT_EXPOSABLE');textControls[i].addToMotionGraphicsTemplateAs(comp,p.captionTemplate&&i===1?'Font Name':'Text '+(i+1));}if(p.captionTemplate){var tx=comp.layer('Caption Text'),ef=tx.property('ADBE Effect Parade');for(var ci=1;ci<=ef.numProperties;ci++){var cp=ef.property(ci).property(1);if(!cp.canAddToMotionGraphicsTemplate(comp))throw new Error('STYLE_CONTROL_NOT_EXPOSABLE');cp.addToMotionGraphicsTemplateAs(comp,ef.property(ci).name);}}app.project.save(projectFile);progress('exportingMogrt',comp);if(mogrtFile.exists)throw new Error('OUTPUT_MOGRT_ALREADY_EXISTS');if(!exportTemplate(comp,${JSON.stringify(paths.outputDir)}))throw new Error('MOGRT_EXPORT_FAILED');}
result({status:'success',projectPath:projectFile.fsName,previewPath:previewFile.fsName,layers:layerCount,compId:compId,compName:compName,dynamicLinkGUID:comp.dynamicLinkGUID||null,workAreaStart:comp.workAreaStart||0,workAreaDuration:comp.workAreaDuration||p.duration,mogrt:mogrtFile?mogrtFile.fsName:null});}
catch(e){try{if(undoOpen)app.endUndoGroup();}catch(ignore){}try{result({status:'error',message:String(e.message),line:e.line||null});}catch(ignore2){}}})();
`;}
function prepare(p) {
    validate(p);
    const root = path.resolve(__dirname,'..','..');
    const paths = output.authorPaths(p);
    output.guard(root,paths.projectPath);
    output.guard(root,paths.previewPath);
    if (paths.mogrt) output.guard(root,paths.mogrt);
    if (fs.existsSync(paths.projectPath)) throw Error('OUTPUT_PROJECT_ALREADY_EXISTS');
    for (const file of [paths.previewPath,paths.mogrt].filter(Boolean))
        if (fs.existsSync(file)) throw Error('OUTPUT_ALREADY_EXISTS');
    output.prepareNewFile(root,paths.projectPath,'.aep');
    output.prepareNewFile(root,paths.previewPath,'.png');
    if (paths.mogrt) output.prepareNewFile(root,paths.mogrt,'.mogrt');
    return paths;
}

async function run(p,unused,hostRunner,onProgress=()=>{}) {
    if (typeof hostRunner !== 'function') throw Error('AE_CEP_CONNECTION_REQUIRED');
    const paths = prepare(p);
    const root = path.resolve(__dirname,'..','..');
    const scratchRoot = path.join(root,'One time use things');
    output.guard(root,scratchRoot);
    fs.mkdirSync(scratchRoot,{recursive:true});
    const scratch = fs.mkdtempSync(path.join(scratchRoot,'ae-'));
    const script = path.join(scratch,'author.jsx');
    const result = path.join(scratch,'result.json');
    const progressFile = path.join(scratch,'progress.json');
    const read = file => {
        try { return JSON.parse(fs.readFileSync(file,'utf8').replace(/^\\uFEFF/,'')); }
        catch (e) { if (e.code === 'ENOENT' || e instanceof SyntaxError) return null; throw e; }
    };
    const collectProgress = () => {
        const progress = read(progressFile);
        if (progress) onProgress(progress);
    };
    fs.writeFileSync(script,build(p,result,progressFile),{flag:'wx'});
    const polling = setInterval(()=>{try{collectProgress();}catch(ignore){}},500);
    try {
        await hostRunner(script);
        const deadline = Date.now()+5000;
        for (;;) {
            collectProgress();
            const response = read(result);
            if (response) {
                if (response.status === 'success') {
                    response.workArea={start:response.workAreaStart,duration:response.workAreaDuration};
                    await output.waitForPng(paths.previewPath);
                    for (const file of [paths.projectPath,paths.mogrt].filter(Boolean))
                        if (!fs.existsSync(file) || fs.statSync(file).size === 0) throw Error('OUTPUT_MISSING');
                    fs.rmSync(scratch,{recursive:true,force:true});
                }
                return response;
            }
            if (Date.now() >= deadline) throw Error('AE_RESULT_TIMEOUT');
            await new Promise(resolve=>setTimeout(resolve,250));
        }
    } finally { clearInterval(polling); }
}

module.exports={validate,validateLayers,build,prepare,run,exportTemplate};
if(require.main===module){console.error('Use the authenticated SK /author endpoint. Direct CLI authoring is not the supported connection.');process.exitCode=1;}
