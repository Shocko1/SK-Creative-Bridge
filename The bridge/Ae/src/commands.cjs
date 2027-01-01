'use strict';
const fs = require('fs'), path = require('path'), {execFile} = require('child_process');
const output = require('./output.cjs');
const schema = require('./schema.cjs');

const actions = {
    '/project':['create','open','save','close','items','importMedia','previewRemoveFootage','removeFootage'],
    '/composition':['compositions','composition','addComposition','queueInMediaEncoder'],
    '/layer':['layer','addLayers','setTransform','setParent','setThreeD','setTrackMatte','effects','addEffect','setEffectControl','effectCatalog',
        'trackCamera','cameraTrackStatus'],
    '/preview':['preview'],
    '/render':['render']
};
const writes = new Set(['create','importMedia','removeFootage','addComposition','addLayers','setTransform','setParent','setThreeD',
    'setTrackMatte','addEffect','setEffectControl','trackCamera','preview','render','queueInMediaEncoder']);
for (const [route,names] of Object.entries(schema.routes)) actions[route]=[...(actions[route]||[]),...names];
for (const name of schema.mutations) writes.add(name);
const finite = (v,min,max)=>typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max;
const id = v=>Number.isSafeInteger(v) && v > 0;
const label = (v,max)=>typeof v === 'string' && v.trim().length > 0 && v.length <= max && !/[\x00-\x1f]/.test(v);
const operationId = value=>label(value,200);
function projectPath(p) {
    if (!p || typeof p.projectPath !== 'string' || !path.isAbsolute(p.projectPath) ||
        path.extname(p.projectPath).toLowerCase() !== '.aep') throw Error('INVALID_PROJECT_PATH');
    return path.resolve(p.projectPath);
}

function getAction(route, input, author) {
    if (!Object.prototype.hasOwnProperty.call(actions,route)) return null;
    const action = route === '/preview' || route === '/render' ? actions[route][0] : input?.action;
    if (!actions[route].includes(action)) throw Error('UNKNOWN_ACTION');
    input.projectPath = projectPath(input);
    schema.validate(route,action,input);
    if (input.phase!=='preview' && writes.has(action) && !operationId(input.operationId)) throw Error('INVALID_OPERATION');
    if (input.operationId!==undefined && !operationId(input.operationId)) throw Error('INVALID_OPERATION');
    const layerActions = ['layer','setTransform','setParent','setThreeD','setTrackMatte','effects','addEffect','setEffectControl',
        'trackCamera','cameraTrackStatus'];
    if ((layerActions.includes(action) || ['composition','addLayers','preview','render','queueInMediaEncoder'].includes(action)) && !id(input.compId))
        throw Error('INVALID_COMPOSITION_ID');
    if (layerActions.includes(action) && !id(input.layerId)) throw Error('INVALID_LAYER_ID');
    if (input.expectedRevision !== undefined && !id(input.expectedRevision)) throw Error('INVALID_PROJECT_REVISION');
    if (action === 'trackCamera') {
        input.timeoutSeconds = input.timeoutSeconds ?? 120;
        if (!Number.isInteger(input.timeoutSeconds) || !finite(input.timeoutSeconds,10,240))
            throw Error('INVALID_CAMERA_TRACK_TIMEOUT');
    }
    if (action === 'items') {
        input.offset = input.offset ?? 0;
        input.limit = input.limit ?? 200;
        if (!Number.isSafeInteger(input.offset) || input.offset < 0 || !id(input.limit) || input.limit > 500)
            throw Error('INVALID_PROJECT_ITEMS_PAGE');
    }
    if (action === 'importMedia') {
        if (!Array.isArray(input.sources) || !input.sources.length || input.sources.length > 100 ||
            (input.folderId !== undefined && !id(input.folderId))) throw Error('INVALID_IMPORT_MEDIA');
        input.sources = input.sources.map(source=>{
            if (!label(source,32767) || !path.isAbsolute(source)) throw Error('INVALID_FOOTAGE_PATH');
            const file = fs.realpathSync(source);
            if (!fs.statSync(file).isFile() || /\.(aepx?|aet|ffx|exe|msi|cmd|bat|ps1|jsx?|jsxbin)$/i.test(file))
                throw Error('FILE_IS_NOT_FOOTAGE');
            return file;
        });
        if (new Set(input.sources.map(source=>source.toLowerCase())).size !== input.sources.length)
            throw Error('DUPLICATE_IMPORT_SOURCE');
    }
    if (action === 'previewRemoveFootage' || action === 'removeFootage') {
        if (!Array.isArray(input.itemIds) || !input.itemIds.length || input.itemIds.length > 100 ||
            !input.itemIds.every(id) || new Set(input.itemIds).size !== input.itemIds.length)
            throw Error('INVALID_FOOTAGE_ITEM_IDS');
        if (action === 'removeFootage' && input.expectedRevision === undefined)
            throw Error('EXPECTED_PROJECT_REVISION_REQUIRED');
    }
    if (action === 'addComposition') {
        const c = input.composition;
        if (!c || !label(c.name,150) || !id(c.width) || !id(c.height) || !finite(c.width,1,30000) ||
            !finite(c.height,1,30000) || !finite(c.duration,0.001,10800) || !finite(c.fps,1,120) ||
            (c.pixelAspect !== undefined && !finite(c.pixelAspect,0.01,100))) throw Error('INVALID_COMPOSITION');
        c.pixelAspect = c.pixelAspect ?? 1;
        if(c.workArea!==undefined&&(!c.workArea||!finite(c.workArea.start,0,c.duration)||!finite(c.workArea.duration,0.001,c.duration)||
            c.workArea.start+c.workArea.duration>c.duration+1e-7))throw Error('INVALID_WORK_AREA');
    }
    if (action === 'addLayers') author.validateLayers(input.layers,10800);
    if (action === 'setParent') {
        if (input.parentLayerId !== null && (!id(input.parentLayerId) || input.parentLayerId === input.layerId))
            throw Error('INVALID_PARENT_LAYER_ID');
        if (input.preserveWorldTransform !== undefined && typeof input.preserveWorldTransform !== 'boolean')
            throw Error('INVALID_PARENT_PRESERVE_FLAG');
    }
    if (action === 'setThreeD' && typeof input.threeD !== 'boolean') throw Error('INVALID_3D_FLAG');
    if (action === 'setTrackMatte') {
        if (input.matteLayerId !== null && (!id(input.matteLayerId) || input.matteLayerId === input.layerId))
            throw Error('INVALID_MATTE_LAYER_ID');
        if (input.matteLayerId !== null && !['alpha','alphaInverted','luma','lumaInverted'].includes(input.matteType))
            throw Error('INVALID_MATTE_TYPE');
    }
    if (action === 'effectCatalog' && input.query !== undefined && !label(input.query,150)) throw Error('INVALID_EFFECT_QUERY');
    if (action === 'addEffect' && (!label(input.matchName,150) ||
        (input.name !== undefined && !label(input.name,150)))) throw Error('INVALID_EFFECT');
    if (action === 'setEffectControl') {
        if (!id(input.effectIndex) || !id(input.parameterIndex) ||
            !label(input.effectMatchName,150) || !label(input.effectName,150) || !label(input.parameterMatchName,150))
            throw Error('INVALID_EFFECT_TARGET');
        if (input.keyframes !== undefined && typeof input.keyframes !== 'boolean') throw Error('INVALID_KEYFRAMES');
        validateFrames(input.keyframes ? input.value : [{at:0,value:input.value}],numericControl);
    }
    if (action === 'setTransform') {
        const {values,keyframes} = input;
        if (!values || typeof values !== 'object' || Array.isArray(values) || !Object.keys(values).length ||
            (keyframes !== undefined && typeof keyframes !== 'boolean')) throw Error('INVALID_TRANSFORM');
        for (const [key,valuesForKey] of Object.entries(values)) {
            if (!['position','anchor','scale','opacity','rotation','xRotation','yRotation','orientation','pointOfInterest','zoom'].includes(key))
                throw Error('INVALID_TRANSFORM');
            const list = keyframes ? valuesForKey : [{at:0,value:valuesForKey}];
            validateFrames(list,value=>{
                if (['position','anchor','scale','orientation','pointOfInterest'].includes(key)) return Array.isArray(value) && numericControl(value);
                if (key === 'opacity') return finite(value,0,100);
                if (key === 'zoom') return finite(value,1,500000);
                return finite(value,-1000000,1000000);
            });
        }
    }
    if (action === 'preview') {
        if(input.stabilizationLayerId!==undefined&&(!id(input.stabilizationLayerId)||!input.frames))
            throw Error('PAIRED_STABILIZATION_SAMPLES_REQUIRED');
        if(input.frames!==undefined&&(!Array.isArray(input.frames)||!input.frames.length||input.frames.length>12||
            input.at!==undefined||input.outputPath!==undefined))throw Error('INVALID_FRAME_BATCH');
        const paths=new Set();
        for(const row of input.frames||[input]){
            if(!row||!finite(row.at,0,10800))throw Error('INVALID_TIME');
            if(typeof row.outputPath!=='string'||!path.isAbsolute(row.outputPath))throw Error('OUTPUT_MUST_BE_ABSOLUTE');
            output.fileName(path.basename(row.outputPath),'.png');
            const canonical=path.resolve(row.outputPath).toLowerCase();
            if(paths.has(canonical))throw Error('DUPLICATE_OUTPUT');
            paths.add(canonical);
        }
    }
    if (action === 'queueInMediaEncoder') {
        if (typeof input.destinationPath !== 'string' || !path.isAbsolute(input.destinationPath))
            throw Error('OUTPUT_MUST_BE_ABSOLUTE');
        output.fileName(path.basename(input.destinationPath),'.mp4');
        if (input.startQueue !== undefined && typeof input.startQueue !== 'boolean')
            throw Error('INVALID_AME_QUEUE_POLICY');
        if (input.startQueue === true) throw Error('AME_SHARED_QUEUE_UNSAFE');
        if ('_skQueueProof' in input || input.phase==='preview' || input.preview || input.dryRun)
            throw Error('INVALID_AME_QUEUE_POLICY');
        if (input.presetPath !== undefined) throw Error('AE_TO_AME_CUSTOM_PRESET_UNAVAILABLE');
    }
    if (action === 'render') {
        if (typeof input.outputPath !== 'string' || !path.isAbsolute(input.outputPath)) throw Error('OUTPUT_MUST_BE_ABSOLUTE');
        const ext = path.extname(input.outputPath).toLowerCase();
        if (input.imageSequence!==undefined&&typeof input.imageSequence!=='boolean')throw Error('INVALID_IMAGE_SEQUENCE');
        if(input.imageSequence){
            if(ext||!label(path.basename(input.outputPath),80))throw Error('SEQUENCE_REQUIRES_NEW_DIRECTORY');
        }else if (!['.mov','.avi','.mp4','.wav','.m4v'].includes(ext)) throw Error('SINGLE_RENDER_FILE_REQUIRED');
        output.fileName(path.basename(input.outputPath),ext);
        if (!label(input.outputModule,150)||/^\s*-/.test(input.outputModule)) throw Error('OUTPUT_MODULE_TEMPLATE_REQUIRED');
        if(input.renderSettings!==undefined&&(!label(input.renderSettings,150)||/^\s*-/.test(input.renderSettings)))throw Error('INVALID_RENDER_SETTINGS');
        if(input.queueIndex!==undefined&&!id(input.queueIndex))throw Error('INVALID_RENDER_QUEUE_INDEX');
        if(input.startFrame!==undefined&&!Number.isSafeInteger(input.startFrame)||input.endFrame!==undefined&&!Number.isSafeInteger(input.endFrame))throw Error('INVALID_RENDER_RANGE');
        if(input.expect!==undefined&&(!input.expect||Array.isArray(input.expect)||typeof input.expect!=='object'))throw Error('INVALID_RENDER_EXPECTATION');
    }
    return action;
}

function numericControl(value) {
    if (Array.isArray(value)) return value.length >= 2 && value.length <= 4 && value.every(part=>finite(part,-1000000,1000000));
    return finite(value,-1000000,1000000);
}

function validateFrames(frames,validateValue) {
    if (!Array.isArray(frames) || !frames.length) throw Error('INVALID_KEYFRAMES');
    let previous=-1;
    for (const frame of frames) {
        if (!frame || !finite(frame.at,0,10800) || frame.at <= previous) throw Error('INVALID_KEYFRAMES');
        if (!validateValue(frame.value)) throw Error('INVALID_CONTROL_VALUE');
        previous=frame.at;
    }
}

async function monitorRender(job,supervisor,request,onProgress) {
    while(job.status==='pending'){
        onProgress({stage:job.phase,cancellable:job.cancellable,activeProcesses:job.activeProcesses});
        await new Promise(resolve=>setTimeout(resolve,500));
        job=supervisor.status(request);
    }
    if(job.exitCode!==0||job.activeProcesses!==0)throw Error(job.code||'RENDER_FAILED');
    if(job.outputs?.length!==1||job.outputs[0].sharing!=='free')throw Error('RENDER_OUTPUT_UNVERIFIED');
    return job;
}
async function runRender(target,input,onProgress,root) {
    const major = Number.parseInt(target.appVersion,10);
    if (!Number.isInteger(major)||major<26) throw Error('AE_RENDER_VERSION_UNSUPPORTED');
    const discovery=require('../../shared/adobe-discovery.cjs');
    const installation=discovery.select(discovery.discover(),'ae',major+2000);
    const exe=installation.aerender;
    if(!installation.pid || !exe || !fs.existsSync(exe)) throw Error('AERENDER_NOT_FOUND');
    if (/^\s*-/.test(target.composition.name) || /^\s*-/.test(input.outputModule)) throw Error('INVALID_RENDER_ARGUMENT');
    if (fs.existsSync(input.outputPath)) throw Error('OUTPUT_ALREADY_EXISTS');
    const supervisor=require('../../Me/aerender-supervisor.cjs');
    const config=JSON.parse(fs.readFileSync(path.join(root,'Tools','tools.json'),'utf8').replace(/^\uFEFF/,''));
    const probe=path.resolve(root,config.ffprobe);
    if(!fs.existsSync(probe))throw Error('REGISTERED_FFPROBE_MISSING');
    const stage=require('../../shared/workspace.cjs').stage(target.projectPath,input.outputPath,'aerender',{box:root});
    const draft=path.join(stage,path.basename(input.outputPath));
    const args = ['-project',target.projectPath,'-comp',target.composition.name,
        '-OMtemplate',input.outputModule,'-output',draft,'-v','ERRORS_AND_PROGRESS'];
    const request={root,projectPath:target.projectPath,operationId:input.operationId};
    const job=await monitorRender(supervisor.start({...request,installation,exe,args,outputs:[draft]}),supervisor,request,onProgress);
    if(job.outputs[0].path!==draft||!fs.lstatSync(draft).isFile()||!fs.statSync(draft).size)throw Error('OUTPUT_MISSING');
    const info=await new Promise((resolve,reject)=>execFile(probe,['-v','error','-protocol_whitelist','file','-show_entries',
        'stream=index,codec_type,width,height,channels:format=duration','-of','json',draft],{timeout:30000,windowsHide:true},(error,stdout)=>{
            if(error)return reject(Error('RENDER_MEDIA_UNREADABLE'));
            try{resolve(JSON.parse(stdout));}catch(e){reject(Error('RENDER_MEDIA_UNREADABLE'));}
        }));
    if(!info.streams?.length||!(Number(info.format?.duration)>0))throw Error('RENDER_MEDIA_UNREADABLE');
    output.guard(root,input.outputPath);
    fs.copyFileSync(draft,input.outputPath,fs.constants.COPYFILE_EXCL);
    const bytes=fs.statSync(input.outputPath).size;
    if(bytes!==fs.statSync(draft).size)throw Error('RENDER_PUBLICATION_UNVERIFIED');
    try{fs.unlinkSync(draft);fs.rmdirSync(stage);}catch(ignore){}
    return {outputPath:input.outputPath,composition:target.composition,bytes,media:info,exitCode:job.exitCode};
}
async function createProject(root,input,host) {
    const destination=output.prepareNewFile(root,input.projectPath,'.aep');
    const staging=fs.mkdtempSync(path.join(path.dirname(destination),'.sk-ae-create-'));
    const draft=path.join(staging,'Empty.aep');
    await host.command('createEmpty',{projectPath:draft});
    const bytes=fs.statSync(draft).size;
    if (!bytes) throw Error('AE_DRAFT_PROJECT_EMPTY');
    output.guard(root,destination);
    fs.copyFileSync(draft,destination,fs.constants.COPYFILE_EXCL);
    if (fs.statSync(destination).size!==bytes) throw Error('AE_PROJECT_PUBLICATION_UNVERIFIED');
    const result=await host.command('activateCreatedProject',{projectPath:draft,destinationPath:destination});
    if (path.resolve(result.projectPath).toLowerCase()!==destination.toLowerCase() || result.items!==0 || result.dirty!==false)
        throw Error('AE_CREATED_PROJECT_UNVERIFIED');
    try {
        fs.unlinkSync(draft);
        fs.rmdirSync(staging);
    } catch (ignore) {}
    return {...result,bytes};
}

async function runCameraTrack(input,host,progress) {
    const started=await host.command('trackCamera',input);
    const target={projectPath:input.projectPath,compId:input.compId,layerId:input.layerId};
    const deadline=Date.now()+input.timeoutSeconds*1000;
    try {
        if (started.tracking.state === 'solved') {
            progress({tracking:started.tracking});
            return started;
        }
        progress({stage:'analyzingCamera',compId:input.compId,layerId:input.layerId});
        do {
            await new Promise(resolve=>setTimeout(resolve,Math.max(0,Math.min(1500,deadline-Date.now()))));
            const current=await host.command('cameraTrackStatus',target);
            progress({tracking:current.tracking});
            if (current.tracking.state === 'solved') return current;
            if (current.tracking.state === 'missing') throw Error('AE_CAMERA_TRACKER_REMOVED');
        } while (Date.now()<deadline);
        throw Error('AE_CAMERA_TRACK_NO_SOLVE_STATUS');
    } finally {
        if (started.previousSelection) {
            try{await host.command('restoreCameraTrackSelection',{...target,previousSelection:started.previousSelection});}
            catch(error){progress({stage:'selectionRestoreUnconfirmed',code:error.code||'HOST_RECHECK_REQUIRED'});}
        }
    }
}

module.exports = {getAction, projectPath, operationId, writes, runRender, monitorRender, createProject, runCameraTrack, actions};
