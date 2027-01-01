'use strict';
// Manual, opt-in host qualification. Existing projects are never closed or changed.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'../../..');
let log;
function record(event,fields={}){
    const line=JSON.stringify({at:new Date().toISOString(),event,...fields});
    console.log(line);
    if(log)fs.appendFileSync(log,line+'\n');
}
async function main(){
    const file=path.join(process.env.LOCALAPPDATA,'EditWithAI','Ae','session.json');
    const s=JSON.parse(fs.readFileSync(file,'utf8'));
    if(s.host!=='127.0.0.1'||!Number.isInteger(s.port)||!s.sessionId||typeof s.token!=='string')throw Error('INVALID_SESSION');
    const call=async(route,payload)=>{
        const response=await fetch('http://127.0.0.1:'+s.port+route,{method:payload?'POST':'GET',redirect:'error',
            headers:{'Authorization':'Bearer '+require('../../shared/wire-access.cjs').tokenFor(s,route,payload),'Content-Type':'application/json'},
            body:payload?JSON.stringify(payload):undefined,signal:AbortSignal.timeout(120000)});
        const result=await response.json();
        record(route,{action:payload?.action,operationId:payload?.operationId,status:result.status,code:result.code,
            revision:result.afterRevision??result.revision,dirty:result.dirty,replayed:result.replayed,persistence:result.persistence});
        if(result.status!=='success')throw Error(result.code||'AE_FAILED');
        return result;
    };
    const state=await call('/state');
    if(!state.fileAccess||state.readiness!=='emptyProject'||state.dirty!==false||state.items!==0||state.projectPath)
        throw Error('EMPTY_WRITABLE_AE_REQUIRED');
    const scratch=path.join(root,'One time use things');
    if(!fs.lstatSync(scratch).isDirectory()||fs.realpathSync(scratch).toLowerCase()!==scratch.toLowerCase())throw Error('UNSAFE_SCRATCH');
    const dir=fs.mkdtempSync(path.join(scratch,'ae-live-')),projectPath=path.join(dir,'Fixture.aep');
    log=path.join(dir,'results.ndjson');
    record('fixture',{projectPath,log,appVersion:state.appVersion});
    const op=name=>path.basename(dir)+'-'+name;
    const project=(action,extra={})=>call('/project',{projectPath,action,...extra});
    const created=await project('create',{operationId:op('create')});
    const composition={name:'SK Native',width:640,height:360,fps:30,duration:3,workArea:{start:0.5,duration:2}};
    const added=await call('/composition',{projectPath,action:'addComposition',operationId:op('comp'),expectedRevision:created.afterRevision,composition});
    const compId=added.composition.id;
    const layers=await call('/layer',{projectPath,compId,action:'addLayers',operationId:op('layers'),expectedRevision:added.afterRevision,
        layers:[{kind:'rectangle',position:[320,180],size:[250,100],start:0,end:3,name:'SK plate'},
            {kind:'null',position:[320,180],start:0,end:3,name:'SK control'}]});
    const layerId=layers.layerIds[0];
    const target={projectPath,compId,layerId};
    const property=(action,extra={})=>call('/property',{action,...target,...extra});
    const tree=await property('inspectTree',{depth:2,query:'ADBE Opacity'});
    const matches=tree.items.filter(v=>v.matchName==='ADBE Opacity');
    assert.equal(matches.length,1);
    const selector=matches[0].path;
    const prior=await property('readProperty',{path:selector});
    const request={operationId:op('opacity'),expectedRevision:prior.revision,path:selector,expectedValue:prior.value.stored,value:67};
    assert.equal((await property('setProperty',{...request,phase:'preview'})).preview,true);
    const changed=await property('setProperty',request);
    assert.equal(changed.after.stored,67);
    assert.equal((await property('setProperty',request)).replayed,true);
    const save={operationId:op('save'),expectedRevision:changed.afterRevision};
    await project('save',save);
    assert.equal((await project('save',save)).replayed,true);
    await call('/close-test',{projectPath});
    await project('open');
    const restored=await property('readProperty',{path:selector});
    assert.equal(restored.value.stored,67);
    const contents=await call('/composition',{action:'composition',projectPath,compId});
    assert.equal(contents.layers.length,2);
    assert.equal(contents.composition.workArea.start,0.5);
    const image=await call('/preview',{...target,operationId:op('preview'),at:1,outputPath:path.join(dir,'check.png')});
    assert.ok(image.bytes>20);
    record('reopenVerified',{compId,layerId,stored:restored.value.stored,previewBytes:image.bytes});
    await call('/close-test',{projectPath});
    record('complete');
}
main().catch(error=>{record('failure',{message:error.message});process.exitCode=1;});
