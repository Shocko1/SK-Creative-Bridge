'use strict';
const crypto=require('crypto'),fs=require('fs'),path=require('path');

async function signature(file) {
    if(!fs.existsSync(file))return null;
    const before=fs.statSync(file);
    if(!before.isFile()||!before.size)throw Error('OUTPUT_MISSING');
    const digest=crypto.createHash('sha256');
    for await(const chunk of fs.createReadStream(file))digest.update(chunk);
    const after=fs.statSync(file);
    if(before.size!==after.size||before.mtimeMs!==after.mtimeMs||before.ino!==after.ino)throw Error('OUTPUT_CHANGED_DURING_VERIFICATION');
    return {size:after.size,mtimeMs:after.mtimeMs,sha256:digest.digest('hex')};
}
function indexFile(server,id,target) {
    const name=server.storage.hash(id)+'.json';
    const old=path.join(server.store.runtime,'by-id',name);
    if(!server.store.useJobPaths||fs.existsSync(old))return old;
    const jobs=require('../../shared/workspace.cjs');
    if(target)return jobs.runtime(server.store.workspace(target,true),'ae','by-id',name);
    return jobs.byName('ae',['by-id',name],server.store.jobOptions)||old;
}
function readById(server,id) {
    const index=server.storage.read(indexFile(server,id));
    if(!index)return null;
    const rec=server.storage.read(server.store.journal(index.target,id));
    if(!rec||rec.operationId!==id||rec.fingerprint!==index.fingerprint)throw Error('RECOVERY_REQUIRED');
    return rec;
}
function summary(rec) {
    return {operationId:rec.operationId,kind:rec.kind,stage:rec.stage,status:rec.status,target:rec.target,
        startedAt:rec.startedAt,updatedAt:rec.updatedAt,revision:rec.after?.revision??null,code:rec.code,
        persistence:rec.persistence??null,writeAttempted:rec.writeAttempted,changeVerified:rec.changeVerified};
}
function facts(state){
    return {projectPath:state.projectPath??null,revision:state.revision??null,dirty:state.dirty??null,
        documentInstance:state.documentInstance??null,items:state.items??null};
}
function isDisk(kind){return ['motion','create','save','close','preview','render','exportTemplate'].includes(kind);}
function isInMemory(kind){return !isDisk(kind)&&kind!=='queueInMediaEncoder';}
async function finalize(server,rec,result) {
    const kind=rec.kind;
    if(isDisk(kind)){
        const files=kind==='preview'&&result.frames?result.frames.map(f=>f.outputPath):
            ['preview','render','exportTemplate'].includes(kind)?[result.outputPath]:[result.projectPath,result.previewPath,result.mogrt].filter(Boolean);
        rec.artifacts=[];
        for(const file of files){
            const sig=await signature(file);
            if(!sig)throw Error('OUTPUT_MISSING');
            rec.artifacts.push({file,...sig});
        }
        if(!rec.artifacts.length)throw Error('OUTPUT_MISSING');
        if(['save','close'].includes(kind)){
            const actual=rec.artifacts[0];
            if(result.bytes!==actual.size||result.dirty!==false||
                (rec.before.dirty!==false&&actual.sha256===rec.previousFile?.sha256))throw Error('AE_PROJECT_SAVE_UNVERIFIED');
        }
        rec.persistence=['save','close'].includes(kind)?'savedVerified':'artifactVerified';
    }else if(kind==='queueInMediaEncoder')rec.persistence='handoffRequested';
    else rec.persistence='appliedInMemory';
    if(kind!=='motion'){
        const after=await server.state();
        rec.after=facts(after);
        if(kind!=='close'){
            server.verifyProject(after,rec.target.projectPath);
            if(kind!=='create'&&rec.before.documentInstance&&after.documentInstance!==rec.before.documentInstance)
                throw Error('PROJECT_INSTANCE_CHANGED');
            if(result.revision!==undefined&&result.revision!==after.revision)throw Error('PROJECT_REVISION_CHANGED');
        }
    }
    rec.changeVerified=isDisk(kind);
}
async function verify(server,rec){
    if(rec.schemaVersion!==2||rec.status!=='complete')throw Error('RECOVERY_REQUIRED');
    for(const expected of rec.artifacts||[]){
        const actual=await signature(expected.file);
        if(!actual||actual.sha256!==expected.sha256)throw Error('REPLAY_ARTIFACT_CHANGED');
    }
    if(isInMemory(rec.kind)||rec.kind==='queueInMediaEncoder'){
        const current=await server.state();
        server.verifyProject(current,rec.target.projectPath);
        if(isInMemory(rec.kind)&&(!current.documentInstance||server.generation!==rec.generation||
            current.documentInstance!==rec.after.documentInstance||current.revision==null||
            current.revision!==rec.after.revision||current.items!==rec.after.items))
            throw Error('REPLAY_RECONCILIATION_REQUIRED');
        if(rec.kind==='setProperty'){
            const currentValue=await server.host.command('readProperty',{...rec.selector,expectedRevision:current.revision});
            if(server.storage.hash(currentValue.value.stored)!==server.storage.hash(rec.result.after.stored))
                throw Error('REPLAY_PROPERTY_CHANGED');
        }
        if(rec.kind==='importProject'){
            const item=await server.host.command('verifyImportedFolder',{projectPath:rec.target.projectPath,
                expectedRevision:current.revision,folderId:rec.result.importedFolderId,compIds:rec.result.candidates.map(c=>c.id)});
            if(!item.verified)throw Error('REPLAY_IMPORT_CHANGED');
        }
    }
}
async function operate(server,p) {
    const projectPath=path.resolve(p.projectPath);
    if(p.action==='list'){
        const offset=p.offset??0,limit=p.limit??50;
        if(!Number.isSafeInteger(offset)||offset<0||!Number.isSafeInteger(limit)||limit<1||limit>200)throw Error('INVALID_PAGE');
        const folders=[path.join(server.store.runtime,'by-id')];
        if(server.store.useJobPaths){
            const jobs=require('../../shared/workspace.cjs');
            folders.push(jobs.runtime(server.store.workspace({projectPath},false),'ae','by-id'));
        }
        const rows=[],seen=new Set();
        for(const dir of folders)if(fs.existsSync(dir))for(const name of fs.readdirSync(dir)){
            if(!/^[a-f0-9]{64}\.json$/.test(name))continue;
            const idx=server.storage.read(path.join(dir,name));
            if(idx.target.projectPath.toLowerCase()!==projectPath.toLowerCase()||seen.has(idx.operationId))continue;
            seen.add(idx.operationId);
            const rec=readById(server,idx.operationId);
            rows.push(summary(rec));
        }
        rows.sort((a,b)=>String(b.startedAt).localeCompare(String(a.startedAt))||a.operationId.localeCompare(b.operationId));
        return {operations:rows.slice(offset,offset+limit),nextOffset:offset+limit<rows.length?offset+limit:null};
    }
    if(!['inspect','reconcile'].includes(p.action)||typeof p.operationId!=='string'||!p.operationId)throw Error('UNKNOWN_ACTION');
    const rec=readById(server,p.operationId);
    if(!rec||rec.target.projectPath.toLowerCase()!==projectPath.toLowerCase())throw Error('OPERATION_NOT_FOUND');
    const response={operation:{...summary(rec),fingerprint:rec.fingerprint},before:rec.before,after:rec.after,artifacts:rec.artifacts,result:rec.result};
    if(p.action==='reconcile'){
        if(server.active)throw Error('AE_HOST_BUSY');
        try{await verify(server,rec);response.reconciliation='confirmed';}
        catch(e){response.reconciliation='unresolved';response.reason=e.message;}
    }
    return response;
}
module.exports={indexFile,readById,summary,facts,isInMemory,signature,finalize,verify,operate};
