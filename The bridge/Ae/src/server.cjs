'use strict';
const fs = require('fs'), path = require('path'), http = require('http'), crypto = require('crypto');
const wireAccess = require('../../shared/wire-access.cjs');
const output = require('./output.cjs');
const commands = require('./commands.cjs');
const receipts = require('./receipts.cjs');
const queueGate = require('./queue-gate.cjs');
const closeGuard = require('./close-guard.cjs');

class AEServer {
    constructor(root,host,StoreModule,author,options={}) {
        this.root = root;
        this.host = host;
        this.author = author;
        this.storage = StoreModule;
        this.store = new StoreModule.Store(root,{component:'aftereffects-bridge',useJobPaths:!!options.sessionDirectory});
        this.store.runtime = path.join(root,'The bridge','Ae','runtime');
        this.token = crypto.randomBytes(32).toString('hex');
        this.generation = crypto.randomBytes(16).toString('hex');
        this.sessionDirectory = options.sessionDirectory || this.store.runtime;
        this.registrar = options.validateOwner ? require('../../shared/editor-owner.cjs') : null;
        this.appVersion = options.appVersion || null;
        this.operations = new Map();
        this.onReload = options.onReload;
        this.reloading = false;
    }

    async start() {
        this.server = http.createServer((request,response)=>this.handle(request,response));
        this.server.keepAliveTimeout=4500;
        await new Promise((resolve,reject)=>{
            this.server.once('error',reject);
            this.server.listen(0,'127.0.0.1',resolve);
        });
        this.session = {host:'127.0.0.1',port:this.server.address().port,token:this.token,
            pid:process.pid,protocolVersion:1,appVersion:this.appVersion,sessionId:this.generation,
            processStartedAt:Math.round(Date.now()-process.uptime()*1000)};
        if (this.store.useJobPaths || this.registrar) wireAccess.protect(this.session,'ae');
        this.sessionFiles = [path.join(this.sessionDirectory,'session.json')];
        try {
            for (const file of this.sessionFiles) {
                if(this.registrar){
                    const registration=await this.registrar.link('ae','publish',this.session);
                    this.session.owner=registration.owner;
                    continue;
                }
                const existing=this.storage.read(file);
                if (existing?.pid && existing.pid!==process.pid){
                    let live=true;
                    try{process.kill(existing.pid,0);}catch(e){if(e.code==='ESRCH')live=false;}
                    if(live)throw Error('ANOTHER_AE_BRIDGE_REGISTERED');
                }
                this.storage.atomic(file,this.session);
            }
        } catch (error) {
            await this.stop();
            throw error;
        }
        return this.session.port;
    }

    async stop() {
        if (this.server) await new Promise(resolve=>{ this.server.close(resolve); this.server.closeIdleConnections?.(); });
        for (const file of this.sessionFiles || []) {
            if (this.storage.read(file)?.token !== this.token) continue;
            if(this.registrar){
                if(this.session?.owner)await this.registrar.link('ae','release',this.session);
                continue;
            }
            try { fs.unlinkSync(file); }
            catch (e) { if (e.code !== 'ENOENT') throw e; }
        }
    }

    async body(request) {
        const chunks = [];
        let bytes = 0;
        for await (const chunk of request) {
            bytes += chunk.length;
            if (bytes > 1024*1024) throw Error('REQUEST_TOO_LARGE');
            chunks.push(chunk);
        }
        let value;
        try { value = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
        catch (ignore) { throw Error('INVALID_JSON'); }
        if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('INVALID_REQUEST');
        return value;
    }

    async state(maxWait=3000) {
        if (!this.pendingState) {
            this.pendingState = Promise.resolve().then(()=>this.host.state());
            const clear = ()=>{ this.pendingState = null; };
            this.pendingState.then(clear,clear);
        }
        let timer;
        try {
            return await Promise.race([
                this.pendingState,
                new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('AE_HOST_BUSY')),maxWait);})
            ]);
        } finally { clearTimeout(timer); }
    }

    async status() {
        if (this.active) return {status:'success',readiness:'busy',appVersion:this.appVersion,operation:this.active};
        try {
            const state = await this.state();
            const readiness = state.fileAccess === false ? 'needsFileAccess' : state.projectPath ? 'projectOpen' :
                state.items > 0 || state.dirty === true ? 'unsavedProject' : 'emptyProject';
            return {status:'success',readiness,...state};
        } catch (e) {
            if (e.message === 'AE_HOST_BUSY') return {status:'success',readiness:'busy',appVersion:this.appVersion};
            return {status:'error',readiness:'hostUnavailable',code:e.message,appVersion:this.appVersion};
        }
    }

    async runTracked(id,kind,payload,target,perform,{before,async=false}={}) {
        if (this.active) throw Error('AE_HOST_BUSY');
        const release = this.store.lock();
        let started = false;
        try {
            const file = this.store.journal(target,id);
            const fingerprint = this.storage.hash(payload);
            const existing = receipts.readById(this,id) || this.storage.read(file);
            if (existing) {
                if (existing.kind !== kind || existing.fingerprint !== fingerprint) throw Error('OPERATION_CONFLICT');
                await receipts.verify(this,existing);
                return this.report(target,id,kind,existing.result,true);
            }
            if (before) await before();
            const record = {operationId:id,kind,stage:'running',startedAt:new Date().toISOString()};
            const initial=await this.state();
            if(kind!=='motion'&&kind!=='create')this.verifyProject(initial,target.projectPath);
            if(payload.expectedRevision!==undefined&&payload.expectedRevision!==initial.revision)throw Error('PROJECT_REVISION_MISMATCH');
            if(payload.documentInstance!==undefined&&payload.documentInstance!==initial.documentInstance)throw Error('PROJECT_INSTANCE_CHANGED');
            const journal = {...record,schemaVersion:2,kind,target,generation:this.generation,status:'applying',
                fingerprint,before:receipts.facts(initial),writeAttempted:false,changeVerified:false};
            if(kind==='save'||kind==='close')journal.previousFile=await receipts.signature(payload.projectPath);
            if(this.store.useJobPaths&&(['precompose','removeFootage','importProject','duplicateComposition','removeLayer','applyPreset','trackCamera','stabilizeLayer','applyMotionSolution','timeRemap','expressionTemplate',
                'layerAction','cameraRig','trackerOverlay','splitLayer','manageFootage','importSequence','buildShape','addMediaControl','probeRenderTemplates','addGradient','sequenceLayers','addTextAnimator'].includes(kind)||
                kind==='updateComposition'&&payload.values?.duration!==undefined||
                ['editEffect','editMask','editMarker'].includes(kind)&&payload.mode==='remove')){
                const checkpoint=await require('./history.cjs').create(this.store,target.projectPath,id,initial,{diskOnly:true});
                journal.checkpointId=checkpoint.checkpointId;
                record.checkpointId=checkpoint.checkpointId;
            }
            if(kind==='setProperty') journal.selector={projectPath:target.projectPath,compId:payload.compId,
                layerId:payload.layerId,path:payload.path,at:payload.at};
            const persist=stage=>{
                journal.stage=stage;
                journal.updatedAt=new Date().toISOString();
                this.storage.atomic(file,journal);
            };
            persist('claimed');
            this.storage.atomic(receipts.indexFile(this,id,target),{target,fingerprint,operationId:id});
            this.active = record;
            this.operations.set(id,record);
            if (this.operations.size > 32) this.operations.delete(this.operations.keys().next().value);
            const progress = update=>Object.assign(record,this.storage.clean(update));
            const task = (async()=>{
                try {
                    journal.writeAttempted=true;
                    persist('applying');
                    const result = await perform(progress,initial,journal.previousFile);
                    if (result.status === 'error') throw Error(result.message || result.code || 'OPERATION_FAILED');
                    journal.result = result;
                    persist(receipts.isInMemory(kind)?'appliedInMemory':'verifying');
                    await receipts.finalize(this,journal,result);
                    result.persistence=journal.persistence;
                    if(journal.checkpointId)result.checkpointId=journal.checkpointId;
                    result.afterRevision=journal.after?.revision??null;
                    journal.status = 'complete';
                    persist('complete');
                    const response = this.report(target,id,kind,result,false);
                    if (result.projectPath) record.projectPath = result.projectPath;
                    if (result.outputPath) record.outputPath = result.outputPath;
                    if (result.mogrt) record.mogrt = result.mogrt;
                    record.stage = 'complete';
                    record.persistence=journal.persistence;
                    return response;
                } catch (error) {
                    record.previousStage = record.stage;
                    record.stage = 'failed';
                    record.code = error.code || error.message;
                    journal.code=record.code;
                    journal.status='uncertain';
                    try {persist('reconciliationRequired');} catch(ignore){}
                    record.issuePath = this.recordError(error,target);
                    throw error;
                } finally {
                    this.active = null;
                    release();
                }
            })();
            started = true;
            if (!async) return await task;
            task.catch(()=>{});
            return {status:'accepted',operationId:id,stage:'running'};
        } finally { if (!started) release(); }
    }

    report(target,id,kind,result,replayed) {
        let report;
        try { report=this.store.report(target,id,{kind,status:'success',result,replayed}); }
        catch (error) { report={warning:'DIAGNOSTIC_PUBLICATION_FAILED'}; }
        return {status:'success',...result,operationId:id,replayed,...report};
    }

    recordError(error,target) {
        try { return this.store.error(error.code || error.message,error.message,{target}); }
        catch (ignore) { return undefined; }
    }

    async handle(request,response) {
        let projectContext;
        const send = (code,value)=>{
            if (response.destroyed) return;
            response.writeHead(code,{'Content-Type':'application/json','Cache-Control':'no-store',Connection:code===200&&!this.reloading&&request.headers['x-sk-connection']==='reuse'?'keep-alive':'close'});
            response.end(JSON.stringify(value));
        };
        const scope = wireAccess.authenticate(this.session,this.token,request.headers);
        if (!scope) {
            request.resume();
            return send(401,{status:'error',code:'UNAUTHORIZED'});
        }

        try {
            if(this.reloading){request.resume();return send(503,{status:'error',code:'BRIDGE_REFRESHING'});}
            if(request.method==='GET'&&!wireAccess.permits(this.session,scope,request.url))return send(403,{status:'error',code:'SCOPE_DENIED'});
            const url = new URL(request.url,'http://127.0.0.1');
            if (request.method === 'GET' && url.pathname === '/state') return send(200,await this.status());
            if (request.method === 'GET' && url.pathname === '/operation') {
                const id = url.searchParams.get('operationId');
                if (!commands.operationId(id)) throw Error('INVALID_OPERATION');
                const saved=receipts.readById(this,id);
                const operation = this.operations.get(id) || (saved&&receipts.summary(saved));
                return operation ? send(200,{status:'success',operation}) : send(404,{status:'error',code:'OPERATION_NOT_FOUND'});
            }
            if (request.method !== 'POST') {
                request.resume();
                return send(404,{status:'error',code:'NOT_FOUND'});
            }

            const input = await this.body(request);
            projectContext={projectPath:input.projectPath};
            const asynchronous = url.searchParams.get('wait') === 'false';
            const route = url.pathname;
            if(!wireAccess.permits(this.session,scope,route,input))return send(403,{status:'error',code:'SCOPE_DENIED'});
            if(route==='/capabilities'){
                const status=await this.status();
                return send(200,await require('../../shared/discovery-help.cjs').nativePage(input,'ae',{
                    connected:status.status==='success',editorBuild:this.session?.owner?.build||status.appVersion||this.appVersion,
                    appVersion:status.appVersion,readiness:status.readiness,fileAccess:status.fileAccess,
                    revision:status.revision,compId:status.compId??null,projectOpen:!!status.projectPath,
                    dirty:status.dirty,items:status.items
                }));
            }
            if(route==='/retire-empty-test'){
                return send(202,await require('./retire-test.cjs').request(this,input));
            }
            if(route==='/refresh'){
                if(typeof this.onReload!=='function')throw Error('REFRESH_UNAVAILABLE');
                if(this.active||this.pendingState)throw Error('AE_HOST_BUSY');
                if(!input||Object.keys(input).length)throw Error('INVALID_REFRESH');
                const release=this.store.lock();
                this.reloading=true;
                release();
                const reload=()=>setTimeout(()=>this.stop().then(()=>this.onReload()).catch(()=>{this.reloading=false}),60);
                response.once('finish',reload);
                return send(200,{status:'success',refreshing:true});
            }
            if(route==='/render-control'){
                const file=commands.projectPath(input);
                if(!commands.operationId(input.operationId)||!['status','cancel'].includes(input.action))throw Error('INVALID_RENDER_CONTROL');
                if(input.action==='cancel'&&(input.dryRun||input.phase==='preview'))throw Error('PREVIEW_UNAVAILABLE');
                const saved=receipts.readById(this,input.operationId);
                if(saved?.kind!=='render'||saved.target.projectPath.toLowerCase()!==file.toLowerCase())throw Error('RENDER_TARGET_MISMATCH');
                if(saved.snapshot)return send(200,await require('./render.cjs').inspect(this,saved,input.action));
                const supervisor=require('../../Me/aerender-supervisor.cjs');
                const job=supervisor[input.action]({root:this.root,projectPath:file,operationId:input.operationId});
                return send(200,{status:'success',operation:receipts.summary(saved),job});
            }
            if(route==='/history'){
                input.projectPath=commands.projectPath(input);
                if(['create','restore'].includes(input.action)){
                    if(input.dryRun||input.phase==='preview')throw Error('PREVIEW_UNAVAILABLE');
                    output.guard(this.root,input.projectPath);
                }
                return send(200,await require('./history.cjs').execute(this,input));
            }
            if (route==='/operations'){
                input.projectPath=commands.projectPath(input);
                return send(200,{status:'success',...await receipts.operate(this,input)});
            }
            if (route === '/author') {
                if(input.dryRun||input.phase==='preview')throw Error('PREVIEW_UNAVAILABLE');
                if (!commands.operationId(input.operationId)) throw Error('INVALID_OPERATION');
                this.author.validate(input.plan);
                const paths = output.authorPaths(input.plan);
                const target = {projectPath:paths.projectPath,sequenceId:'AE-MOTION'};
                const result = await this.runTracked(input.operationId,'motion',input,target,
                    progress=>this.author.run(input.plan,null,script=>this.host.run(script),progress),{
                        async:asynchronous,
                        before:async()=>{
                            const state = await this.state();
                            if (!state.fileAccess) throw Error('ENABLE_AE_SCRIPT_FILE_ACCESS');
                            if (state.projectPath || state.items > 0 || state.dirty === true) throw Error('CLOSE_EXISTING_AE_PROJECT_FIRST');
                            if (this.author.prepare) this.author.prepare(input.plan);
                        }
                    });
                return send(asynchronous && result.status === 'accepted' ? 202 : 200,result);
            }
            if (route === '/close-test') {
                if(input.dryRun||input.phase==='preview')throw Error('PREVIEW_UNAVAILABLE');
                if (this.active) throw Error('AE_HOST_BUSY');
                const scratch = path.join(this.root,'One time use things');
                const file = commands.projectPath(input);
                if (!output.within(scratch,file)) throw Error('NOT_A_TEST_PROJECT');
                output.guard(this.root,file);
                const release = this.store.lock();
                try {
                    const state = await this.state();
                    if (!state.projectPath || path.resolve(state.projectPath).toLowerCase() !== file.toLowerCase())
                        throw Error('PROJECT_TARGET_MISMATCH');
                    const binding=closeGuard.pin(state,{...input,projectPath:file});
                    return send(200,{status:'success',...await this.host.command('closeTest',binding)});
                } finally { release(); }
            }
            const action = commands.getAction(route,input,this.author);
            if (!action) return send(404,{status:'error',code:'NOT_FOUND'});
            if (this.active) throw Error('AE_HOST_BUSY');
            if(action==='applyMotionSolution')Object.assign(input,await require('./motion.cjs').prepare(input,this.author));

            if ((commands.writes.has(action)||['save','close'].includes(action))&&input.phase!=='preview') {
                if (['save','close'].includes(action)) {
                    output.guard(this.root,input.projectPath);
                    if(!input.operationId)input.operationId=crypto.randomBytes(16).toString('hex');
                }
                const target = {projectPath:input.projectPath,sequenceId:input.compId === undefined ? 'AE-PROJECT' : 'AE-COMP-'+input.compId};
                if(action==='preview'&&input.frames){
                    input.frames=input.frames.map(frame=>({at:frame.at,outputPath:output.guard(this.root,frame.outputPath)}));
                    if(new Set(input.frames.map(f=>f.outputPath.toLowerCase())).size!==input.frames.length)throw Error('DUPLICATE_OUTPUT');
                }else if (['preview','render','exportTemplate'].includes(action)) input.outputPath = output.guard(this.root,input.outputPath);
                if (action === 'queueInMediaEncoder') input.destinationPath = output.guard(this.root,input.destinationPath);
                if (action === 'create') input.projectPath = output.guard(this.root,input.projectPath);
                if(action==='render'&&this.store.useJobPaths){
                    const job=await require('./render.cjs').submit(this,input,target,!asynchronous);
                    return send(job.status==='accepted'?202:200,job);
                }
                let queueProof,closeBinding;
                const result = await this.runTracked(input.operationId,action,input,target,async (progress,initial,previousFile)=>{
                    if (action === 'create') return commands.createProject(this.root,input,this.host);
                    if (action==='close')return closeGuard.saveAndClose(this,closeBinding,initial,previousFile);
                    if (action === 'trackCamera') return commands.runCameraTrack(input,this.host,progress);
                    if(action==='preview'&&input.frames){
                        const results=[],measure=require('./stabilization.cjs');
                        let shape;
                        const warp=input.stabilizationLayerId?await measure.capture(this,input):undefined;
                        for(const {at,outputPath} of input.frames){
                            const view=await this.host.command('preview',{projectPath:input.projectPath,compId:input.compId,at,outputPath,expectedRevision:input.expectedRevision});
                            const bytes=await output.waitForPng(outputPath,15000,view.composition);
                            shape=view.composition;
                            results.push({at,outputPath,bytes,warning:view.warning});
                            progress({stage:'frames',completed:results.length});
                        }
                        if(warp&&JSON.stringify(await measure.capture(this,input))!==JSON.stringify(warp))
                            throw Error('STABILIZATION_TARGET_CHANGED_DURING_CAPTURE');
                        if(warp){
                            warp.banners=await measure.banners(results,shape.width,shape.height);
                            warp.frameSignal=warp.banners.some(r=>r.kind==='warning')?'possible-warning':
                                warp.banners.length?'possible-progress':'clear';
                        }
                        return {projectPath:input.projectPath,compId:input.compId,frames:results,...(warp?{warp}:{})};
                    }
                    if (action === 'render') {
                        const renderTarget = await this.host.command('renderTarget',input);
                        output.prepareNewFile(this.root,input.outputPath,path.extname(input.outputPath).toLowerCase());
                        return commands.runRender(renderTarget,input,progress,this.root);
                    }
                    if(['applyPreset','manageFootage','importSequence'].includes(action))commands.getAction(route,input,this.author);
                    let dispatchInput=input;
                    if(action==='queueInMediaEncoder'){
                        const current=await queueGate.prove(await this.state(),this.session?.owner,input);
                        dispatchInput={...input,_skQueueProof:queueGate.recheck(queueProof,current),
                            expectedRevision:queueProof.revision,startQueue:false};
                    }
                    const result = await this.host.command(action,dispatchInput);
                    if(action==='exportTemplate')result.archive=output.verifyMogrt(input.outputPath);
                    if (action === 'preview') result.bytes = await output.waitForPng(result.outputPath,15000,result.composition);
                    return result;
                },{
                    async:asynchronous,
                    before:async()=>{
                        const state = await this.state();
                        if (action === 'create') {
                            if (state.projectPath || state.items > 0 || state.dirty !== false)
                                throw Error('CLOSE_EXISTING_AE_PROJECT_FIRST');
                            output.prepareNewFile(this.root,input.projectPath,'.aep');
                            return;
                        }
                        this.verifyProject(state,input.projectPath);
                        if(action==='close')closeBinding=closeGuard.pin(state,input);
                        if(action==='exportTemplate'){
                            if(!state.fileAccess||state.dirty!==false)throw Error('SAVE_TEMPLATE_PROJECT_FIRST');
                            output.prepareNewFile(this.root,input.outputPath,'.mogrt');
                        }
                        if (action === 'queueInMediaEncoder') {
                            queueProof=await queueGate.prove(state,this.session?.owner,input);
                            output.prepareNewFile(this.root,input.destinationPath,'.mp4');
                        }
                        if (action === 'preview') {
                            if (!state.fileAccess) throw Error('ENABLE_AE_SCRIPT_FILE_ACCESS');
                            const view=await this.host.command('composition',input);
                            for(const frame of input.frames||[input]){
                                if(view?.composition&&frame.at>=view.composition.duration)throw Error('TIME_OUTSIDE_COMPOSITION');
                                output.prepareNewFile(this.root,frame.outputPath,'.png');
                            }
                        }
                    }
                });
                return send(result.status === 'accepted' ? 202 : 200,result);
            }
            const release = this.store.lock();
            try {
                await this.state();
                const result = await this.host.command(action,input);
                if(action==='stabilizationStatus')await require('./stabilization.cjs').observation(result,input,this);
                return send(200,{status:'success',...result});
            } finally { release(); }
        } catch (error) {
            const code = error.code || error.message;
            const httpCode = ['AE_HOST_BUSY','BRIDGE_LOCKED'].includes(code) ? 409 : 400;
            return send(httpCode,{status:'error',code,issuePath:this.recordError(error,projectContext)});
        }
    }

    verifyProject(state,projectPath) {
        if (!state.projectPath || path.resolve(state.projectPath).toLowerCase() !== projectPath.toLowerCase())
            throw Error('PROJECT_TARGET_MISMATCH');
    }
}

module.exports = {AEServer};
