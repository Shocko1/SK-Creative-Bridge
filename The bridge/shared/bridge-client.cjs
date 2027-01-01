'use strict';
const fs=require('node:fs'), crypto=require('node:crypto');
const Ajv=require('../Mcp/node_modules/ajv');
const {schemas}=require('./schemas/catalog.cjs'),tools=require('./schemas/tools.cjs');
const policy=require('./policy.cjs'), {journal,active}=require('./journal.cjs'), transport=require('./transport.cjs');
const {hash,clean}=require('../Pr/src/store.cjs');
const ajv=new Ajv({strict:false,ownProperties:true});
const checks=new Map();
function check(schema,data){
  if(!checks.has(schema))checks.set(schema,ajv.compile(schema));
  const valid=checks.get(schema);
  if(!valid(data))throw Object.assign(Error('INVALID_INPUT'),{field:valid.errors[0].instancePath,reason:valid.errors[0].message});
}
function safe(v,depth=0){
  if(depth>60) throw Error('PLAN_TOO_DEEP');
  if(v&&typeof v==='object')for(const [key,value] of Object.entries(v)){
    if(['__proto__','constructor','prototype'].includes(key))throw Error('INVALID_KEY');
    safe(value,depth+1);
  }
}
const failure=e=>({status:'error',code:/^[A-Z][A-Z0-9_]{1,85}$/.test(e.message)?e.message:'LOCAL_REQUEST_FAILED',field:e.field,reason:e.reason});
function lookup(action){
  if(!Object.hasOwn(schemas,action))throw Error('CAPABILITY_UNSUPPORTED');
  return schemas[action];
}
const {scalar,outputFields,brief,frames,detailed,summary}=require('./outputs.cjs');
const {describe,catalog,actionHelp,capabilityPage}=require('./discovery-help.cjs');
const clientVersion=require('../Mcp/package.json').version;
function clientIdentity(){
  // Long-running stdio processes can outlive a local client update. Reading
  // this small manifest does not enumerate jobs, traces or capability schemas.
  const current={version:clientVersion,catalog};
  try{
    const latest=JSON.parse(fs.readFileSync(require.resolve('../Mcp/package.json'),'utf8')).version;
    if(latest===clientVersion)return current;
    return {...current,reconnect:true,installed:latest};
  }catch{return {...current,warning:'INSTALLED_CLIENT_UNVERIFIED'}}
}
const recovery=require('./recovery.cjs');
const history=require('./operation-history.cjs'),liveHelp=require('./live-help.cjs'),previewer=require('./preview.cjs');
const {expand,validateLocal,MAX_STEPS,MAX_REQUEST,MAX_PLAN,idFor}=require('./plans.cjs');
function resolve(v,previous){
  if(!v||typeof v!=='object')return v;
  if(Array.isArray(v))return v.map(i=>resolve(i,previous));
  if(Object.hasOwn(v,'fromStep')){
    if(Object.keys(v).length!==2||!outputFields.includes(v.field)||!previous.has(v.fromStep))throw Error('INVALID_STEP_REFERENCE');
    const r=previous.get(v.fromStep), value=scalar(r,v.field);
    if(!['string','number','boolean'].includes(typeof value))throw Error('STEP_OUTPUT_MISSING');
    return value;
  }
  return Object.fromEntries(Object.entries(v).map(([k,x])=>[k,resolve(x,previous)]));
}
function loadPlan(p){
  if(!p.planFile){
    if(p.planSha256)throw Error('PLAN_FILE_REQUIRED');
    return p;
  }
  if(!p.planSha256||Object.keys(p).some(k=>!['planSha256','planFile','phase','return','resume','resumeWithWindows','attachedOnly','captureHistory'].includes(k)))throw Error('INVALID_PLAN_REFERENCE');
  const name=policy.allowed(p.planFile,'read');
  if(!/\.json$/i.test(name)||!fs.statSync(name).isFile()||fs.statSync(name).size>MAX_PLAN)throw Error('INVALID_PLAN_FILE');
  const bytes=fs.readFileSync(name);
  if(bytes.length>MAX_PLAN)throw Error('PLAN_TOO_LARGE');
  if(crypto.createHash('sha256').update(bytes).digest('hex')!==p.planSha256.toLowerCase())throw Error('PLAN_CHANGED');
  const plan=JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/,''));
  if(plan.planFile||plan.planSha256)throw Error('NESTED_PLAN');
  if(plan.resumeWithWindows)throw Error('WINDOW_RESUME_REQUIRES_CALLER');
  if(p.phase==='apply'&&plan.phase==='preview')throw Error('PREVIEW_ONLY');
  return {...plan,...(p.captureHistory?{captureHistory:true}:{}),phase:p.phase||plan.phase,return:p.return||plan.return,...(p.attachedOnly?{attachedOnly:true}:{}),...(p.resume?{resume:true}:{}),...(p.resumeWithWindows?{resumeWithWindows:true}:{})};
}
function payload(def,target,input,id,phase){
  const result={...input,operationId:input.jobId||id};
  delete result.jobId;
  if(def.verb)result.action=def.verb;
  if(def.scope==='sequence'){
    if(!target.sequenceId)throw Error('SEQUENCE_REQUIRED');
    result.target={projectPath:target.projectPath,sequenceId:target.sequenceId};
    if(def.route==='/advanced'&&input.edit?.mode==='speed'&&input.edit.useQE===true&&target.documentId)result.target.documentId=target.documentId;
  }else if(['tree','project','ae'].includes(def.scope)){
    result.projectPath=target.projectPath;
    for(const k of def.scope==='ae'?['compId','layerId','expectedRevision','documentInstance']:['documentId','expectedRevision']){
      if(target[k]!=null)result[k]=target[k];
    }
    if(def.scope==='tree'&&!result.expectedRevision)throw Error('EXPECTED_PROJECT_REVISION_REQUIRED');
    if(def.verb==='create'&&policy.inside(policy.scratch,target.projectPath))result.testOnly=true;
  }
  if(def.app==='ae'&&def.route!=='/state'){
    const schema=require('../Ae/src/schema.cjs');
    if(phase==='preview'&&schema.mutations.has(def.verb))result.phase='preview';
    schema.validate(def.route,def.verb,result);
  }
  return result;
}
function client({transport:io=transport,ledger=journal(),authorize=policy.authorize,local}={}){
  async function invoke(action,p={},localPlan=false){
    try{
      const tool=tools.find(t=>t.name==='adobe_'+action);
      if(!tool)throw Error('CAPABILITY_UNSUPPORTED');
      safe(p);if(localPlan&&action==='execute')validateLocal(p,tool.inputSchema,check);else check(tool.inputSchema,p);
      if(action==='help'){
        return p.capabilities?await capabilityPage(io,p):await actionHelp(io,p);
      }
      if(action==='state'){
        const apps=(!p.app||p.app==='all')?['pr','ae','me']:[p.app];
        const hosts=await Promise.all(apps.map(a=>a==='local'?{app:a,connected:true}:io.state(a)));
        return {status:'success',client:clientIdentity(),hosts,pending:ledger.startup?.(hosts,p.app)??{scope:'open-projects',status:'unverified'},
          ...(p.doctor?{doctor:require('./diagnostics.cjs').summary(require('./doctor.cjs').diagnose({app:p.app}))}:{})};
      }
      if(action==='operations')return await operations(p);
      const plan=loadPlan(p);safe(plan);validateLocal(plan,tool.inputSchema,check);
      return await execute(plan);
    }catch(e){return failure(e)}
  }
  async function execute(plan){
    if(Boolean(plan.action)===Boolean(plan.steps)||plan.steps&&plan.input)throw Error('CHOOSE_ACTION_OR_STEPS');
    const {steps,pages,expanded}=expand(plan);
    if(new Set(steps.map(s=>s.id)).size!==steps.length)throw Error('DUPLICATE_STEP_ID');
    const defs=steps.map(s=>lookup(s.action)),apps=[...new Set(defs.map(d=>d.app))];
    if(defs.slice(0,-1).some(d=>d.route==='/library'&&['save-as','open-library','focus-project'].includes(d.verb)))throw Error('REBIND_AFTER_PROJECT_CHANGE');
    if(new Set(apps.map(a=>a==='me'?'pr':a).filter(a=>a!=='local')).size>1)throw Error('ONE_EDITOR_PER_PLAN');
    const writes=defs.some(d=>d.access!=='read');
    if(writes&&!plan.operationId)throw Error('OPERATION_ID_REQUIRED');
    const target={...plan.target};
    if(writes&&defs.some(d=>d.access!=='read'&&d.app!=='local'&&d.scope!=='launch')&&!target.sessionId)throw Error('SESSION_REQUIRED');
    if(plan.captureHistory)history.checkPlan(defs,target);
    const prior=new Map();
    // Reject invalid later actions and forward references before the first mutation.
    for(const [index,s] of steps.entries()){
      const fields=s.input||{}, schema=defs[index].inputSchema;
      if(Object.keys(fields).some(k=>!Object.hasOwn(schema.properties,k))||schema.required.some(k=>!(k in fields)))throw Error('INVALID_INPUT');
      const visit=v=>{
        if(!v||typeof v!=='object')return;
        if(Object.hasOwn(v,'fromStep')){
          if(Object.keys(v).length!==2||!prior.has(v.fromStep)||!outputFields.includes(v.field))throw Error('INVALID_STEP_REFERENCE');
        }else Object.values(v).forEach(visit);
      };
      visit(fields);
      if(!JSON.stringify(fields).includes('"fromStep"'))check(schema,fields);
      prior.set(s.id,true);
    }
    prior.clear();
    const phase=plan.phase||'apply',op=plan.operationId||crypto.randomUUID();
    const persist=!!plan.operationId;
    const {resume,resumeWithWindows,...original}=plan;
    // One explicit handoff from an attached-only refusal. Keep the exact original
    // fingerprint and the usual desktop guards. Permission is never persisted.
    if(resumeWithWindows){
      if(!persist||phase!=='apply'||!writes)throw Error('WINDOW_RESUME_REQUIRES_DEFERRAL');
      original.attachedOnly=true;
    }
    const attachedOnly=plan.attachedOnly&&!resumeWithWindows;
    const record=persist?ledger.begin({...original,phase},apps,{existingOnly:!!resumeWithWindows}):{row:{phase,operationId:op,steps:[],count:0}};
    const row=record.row;
    row.stepCount=steps.length;row.pages=pages;
    let release,appendResume;
    if(resumeWithWindows&&!record.replayed)throw Error('WINDOW_RESUME_REQUIRES_DEFERRAL');
    if(record.replayed){
      if((!resume&&!resumeWithWindows)||row.status==='success')return {...summary(row),replayed:true,historicalReceipt:true};
      if(resumeWithWindows&&(row.status!=='partial'||row.current||row.problem?.dispatched!==false))
        throw Error('WINDOW_RESUME_REQUIRES_DEFERRAL');
      if(row.current){
        appendResume=await recovery.resumeAppend(io,row,target,steps);
        target.sessionId=appendResume.sessionId;
      }else if(!['applying','partial','interrupted'].includes(row.status))throw Error('RECONCILE_BEFORE_RESUME');
      if(row.count!==row.steps.length||row.steps.some((v,i)=>steps[i]?.id!==v.step))throw Error('RESUME_STATE_MISMATCH');
      for(const s of row.steps)prior.set(s.step,s);
      if(row.afterRevision!==undefined)target.expectedRevision=row.afterRevision;
      if(row.sequenceId)target.sequenceId=row.sequenceId;
      if(!appendResume)recovery.continuation(row,target);
      release=ledger.claim?.(row);
      row.status='applying';delete row.code;delete row.problem;
    }
    const save=()=>{if(persist)ledger.commit(row)};
    const quiet=require('./quiet-boundary.cjs');
    let result,screenCheckedUntil=0;
    try{
      if(attachedOnly&&writes&&phase==='apply'){
        const remaining=defs.slice(row.count),unsafe=remaining.find(d=>quiet.attachedBlock(d));
        const editor=remaining.find(d=>d.app!=='local'&&d.scope!=='launch'&&d.access!=='read');
        let code=unsafe?'ATTACHED_ONLY_WINDOW_CHANGE':null;
        if(!code&&editor){
          try{
            const current=io.session(editor.app);
            if(!current?.id||current.id!==target.sessionId||!await quiet.attached(editor.app,current.owner))code='ATTACHED_ONLY_NOT_READY';
          }catch{code='ATTACHED_ONLY_NOT_READY'}
        }
        if(code){
          row.status='partial';row.code=code;row.problem={code,action:unsafe?.action||editor?.action,dispatched:false};
          save();return summary(row);
        }
      }
      for(const [index,step] of steps.entries()){
        if(index<row.count)continue;
        row.part=Math.floor(index/MAX_STEPS)+1;
        row.stage=step.id;
        const def=defs[index],id=(plan.steps||expanded)?idFor(op,step.id):op;
        let wire=step.input||{},plannedSource=false;
        if(phase==='preview'&&def.action==='me.export.transcode'&&wire.sourcePath?.field==='outputPath'){
          const from=wire.sourcePath.fromStep,previous=prior.get(from);
          if(previous?.preview==='verified image render'){
            plannedSource=true;
            if(wire.sourceSha256?.fromStep===from&&wire.sourceSha256.field==='sha256'){
              // There is no file hash until the intermediate has actually been encoded.
              wire={...wire};delete wire.sourceSha256;
            }
          }
        }
        let raw=resolve(wire,prior);
        check(def.inputSchema,raw);
        if(def.action==='pr.frames.preview')raw=frames(target,raw,id,phase);
        const input=authorize(def,target,raw,{plannedSource}), data=payload(def,target,input,id,phase);
        if(target.projectId&&target.projectPath&&def.app!=='ae'&&hash(target.projectPath.replace(/\\/g,'/').toLowerCase()).slice(0,24)!==target.projectId)throw Error('PROJECT_ID_MISMATCH');
        if(Buffer.byteLength(JSON.stringify(data))>MAX_REQUEST)throw Error('SPLIT_LARGE_STEP');
        if(appendResume&&(appendResume.current.id!==id||appendResume.current.requestHash!==hash(data)))throw Error('RESUME_STATE_MISMATCH');
        if(plan.captureHistory&&phase==='apply'&&def.access==='edit'&&!row.history?.before){
          await history.capture(io,row,target,def.app,'before');save();
        }
        row.current={id,action:def.action,target:{...target},step:step.id,access:def.access,requestHash:hash(data),
         ...(def.action==='pr.captions.insert'?{captionHashes:recovery.captionHashes(data)}:{})};
        save();
        if(phase==='preview'&&def.access!=='read'){
          if(def.action==='pr.batch.insert'){
            require('../Pr/src/engine.cjs').validate(data);
            row.estimated=(row.estimated||0)+data.clips.length;
            const preview=step.input?.destination?.expectedEnd?.fromStep?{...data,destination:{kind:'seconds',seconds:data.destination.expectedEnd}}:data;
            const prepared=await io.request('pr','/preflight',preview,target.sessionId);
            if(prepared?.status==='error'||prepared?.ok===false)throw Error(prepared.code||'PREFLIGHT_FAILED');
            const bounds=prepared.prepared?.clips||prepared.clips||prepared.plan?.clips;
            const end=prepared.end??bounds?.at(-1)?.end??bounds?.at(-1)?.endSeconds;
            result={status:'success',preview:'preflight',dispatched:false,hostChecked:true,verification:'native-preview',
              intended:previewer.estimate(def,data),clipCount:data.clips.length,appendEnd:end,lastClipEnd:end};
          }else if(def.action==='local.media.pack-frames'&&!local){
            result=await require('../Ae/src/pack-frames.cjs').run(data,true);
          }else if(plannedSource){
            result={status:'success',preview:'intermediate and preset checked on apply',dispatched:false};
          }else if(def.app==='ae'&&data.phase==='preview'){
            result=await io.request('ae',def.route,data,target.sessionId);
            if(result?.preview!==true&&result?.status!=='error')throw Error('PREVIEW_NOT_VERIFIED');
            if(result?.preview===true)result={...result,hostChecked:true,verification:'native-preview',
             dispatched:false,intended:previewer.estimate(def,data)};
          }else result=await previewer.project(io,def,data,target);
        }else if(def.scope==='launch'){
          const python=require('node:path').join(policy.root,'Tools','In use','Python','python.exe');
          const file=require('node:path').join(__dirname,'quiet_launch.py');
          const run=require('node:util').promisify(require('node:child_process').execFile);
          const launchArgs=['-I','-B',file,def.app,...(input.strict||attachedOnly?['--strict']:['--background-desktop'])];
          const {stdout}=await run(python,launchArgs,{windowsHide:true,timeout:170000});
          result=JSON.parse(stdout);
          if(result.dispatched===false&&result.status==='partial'){
            row.status='partial';row.code=result.code;row.problem={code:result.code,dispatched:false};
            delete row.current;save();return summary(row);
          }
          if(result.connection?.sessionId)target.sessionId=result.connection.sessionId;
        }else if(def.action==='local.media.pack-frames'&&!local){
          result=await require('../Ae/src/pack-frames.cjs').run(data);
        }else if(def.action==='local.media.inspect-mix'&&!local){
          result=await require('../Pr/src/inspect-mix.cjs').inspect(data);
        }else if(def.app==='local'){
          result=await (local||(['source-time','verify-sync'].includes(def.route)?require('../Pr/src/source-time.cjs').execute:
            ['stabilize-2d','camera-solve'].includes(def.route)?
            require('../Ae/src/motion.cjs').run:require('../../Tools/Project/analysis/media.cjs').execute))(def.route,input);
        }else{
          const invoke=()=>appendResume?
            io.request('pr','/batch-resume',{request:data,guard:appendResume.guard},target.sessionId):
            io.request(def.app,def.route,def.route==='/state'?undefined:data,target.sessionId);
          const dedicated=def.action==='me.export.composition'&&data.dedicated===true&&data.enqueueOnly===false;
          if(io===transport&&quiet.watchStep(def)&&!dedicated){
            const current=io.session(def.app);
            if(current.id!==target.sessionId)throw Error('STALE_SESSION');
            // AME is addressed through the Premiere session. The AME guard independently
            // discovers the unique running encoder. No process for that host means no send.
            const expected=def.app==='me'?null:current.owner;
            if(def.app!=='me'&&!expected)throw Error('EDITOR_IDENTITY_MISSING');
            result=await quiet.guarded(def.app,invoke,{expected,
              short:['/frames','/effects','/preview'].includes(def.route)||def.route==='/project'&&def.verb==='save',
              insideProject:def.app==='pr'&&def.scope==='sequence'});
          }else{
            if(io===transport&&def.access!=='read'&&(dedicated||Date.now()>=screenCheckedUntil)){
              // There is no running AME window to guard on an exclusive cold
              // start. Verify absence and run a fresh desktop check instead.
              // The native adapter still owns launch, queue and identity guards.
              let hostPid=null;
              try{hostPid=io.session(dedicated?'pr':def.app)?.owner?.pid||null;}catch{}
              const code=(dedicated&&liveHelp.closedEncoder().code)||await quiet.desktopCheck({app:dedicated?'pr':def.app,expectedPid:hostPid});
              if(code){
                row.status='partial';row.code=code;row.problem={code,action:def.action,dispatched:false};
                if(!appendResume)delete row.current;
                save();return summary(row);
              }
              screenCheckedUntil=Date.now()+1500;
            }
            result=await invoke();
          }
          if(result?.window){
            const view=result.window;
            if(result.dispatched===false&&view.dispatched===false){
              row.status='partial';row.code=result.code;row.problem={code:result.code,dispatched:false};
              // The preceding, interrupted native batch still owns this step.
              if(!appendResume)delete row.current;
              save();return summary(row);
            }
            if(view.status!=='success'||!view.hooksReleased)result.warning='PROJECT_WINDOW_UNVERIFIED';
            else if(view.focusFree===false)result.warning='PROJECT_WINDOW_CHANGED_FOCUS';
            result.minimized=view.minimized;result.hooksReleased=view.hooksReleased;
            result.focusFree=view.focusFree;result.observationMode=view.observationMode;result.foregroundAtEnd=view.foregroundAtEnd;
            if(result.warning)row.windowWarning={action:def.action,step:step.id,warning:result.warning,focusFree:view.focusFree,
               minimized:view.minimized,visibleMs:view.visibleMs,foregroundMs:view.foregroundMs,foregroundAtStart:view.foregroundAtStart,
               foregroundAtEnd:view.foregroundAtEnd,blockingDialog:view.blockingDialog,hooksReleased:view.hooksReleased};
          }
          appendResume=null;
        }
        if(!result||result.status==='error'||result.ok===false){
          row.problem=brief(result||{});
          throw Error(result?.code||'HOST_REJECTED');
        }
        if(def.scope==='launch'&&result.status==='unverified')result={...result,status:'uncertain',code:'HOST_READINESS_UNVERIFIED'};
        if(['partial','pending','queued','accepted','running','interrupted','uncertain','failed','canceled'].includes(result.status)){
          row.status=['accepted','queued','running'].includes(result.status)?'pending':result.status;
          row.code=result.code;row.lastReceipt=brief(result);save();
          return {...summary(row),result:brief(result)};
        }
        if(result.status!=='success'&&result.status!=='complete'&&result.ok!==true)throw Error('UNRECOGNIZED_RECEIPT');
        prior.set(step.id,result);
        if(def.scope==='tree'||def.action==='pr.project.tree'||def.route==='/library'||def.scope==='ae'){
          const revision=result.afterRevision??result.revision??result.project?.revision;
          if(revision!==undefined)target.expectedRevision=row.afterRevision=revision;
          else if(def.access!=='read')delete target.expectedRevision;
        }
        if(result.sequence?.sequenceId||result.activeSequenceId)target.sequenceId=row.sequenceId=result.sequence?.sequenceId||result.activeSequenceId;
        if(def.access==='edit'&&phase==='apply'){
          const progress=row.progress??={edits:0,clips:0,cuts:0,transitions:0};
          progress.edits++;progress.clips+=result.clipCount||0;
          if(def.action==='pr.linked.cut')progress.cuts++;
          if(recovery.isTransition(def.action))progress.transitions++;
          if(result.saved||result.persistence==='savedVerified'||def.action==='pr.project.save'||result.saveEvidence||
             result.verified&&['pr.linked.cut','pr.batch.insert','pr.audio-transition.add'].includes(def.action))progress.lastSavedStep=step.id;
        }
        row.steps.push({step:step.id,operationId:id,action:step.action,...brief(result)});
        row.count++;delete row.current;save();
      }
      if(plan.captureHistory&&phase==='apply'){
        try{await history.capture(io,row,target,apps[0],'after');}
        catch(e){row.history.code=failure(e).code;}
      }
      row.status='success';save();
      const out=summary(row);
      if(plan.return==='details'){
        out.result=detailed(result,op,target);
        if(row.steps.length>1)out.steps=row.steps.slice(-50);
      }else if(!plan.return&&!plan.steps&&defs[0].access==='read'&&result&&Buffer.byteLength(JSON.stringify(result))<=2048)out.result=clean(result);
      return out;
    }catch(e){
      row.code=failure(e).code;
      row.status=(row.current?.action==='pr.batch.insert'&&['VERIFICATION_FAILED','INVENTORY_UNAVAILABLE','SOURCE_CHANGED','RECOVERY_REQUIRED'].includes(row.code))||['TRANSPORT_LOST_AFTER_SEND','HOST_REPLY_UNCERTAIN','HOST_REPLY_REQUIRES_REVIEW','RECOVERY_REQUIRED','SAVE_UNVERIFIED','UNRECOGNIZED_RECEIPT','MARKER_TIME_MISMATCH','SAVE_FAILED','UXP_RESULT_UNCERTAIN','UXP_OPERATION_STILL_RUNNING'].includes(row.code)?'uncertain':'error';
      save();return summary(row);
    }finally{release?.()}
  }
  async function operations(p){
    if(p.projectPath)p={...p,projectPath:policy.allowed(p.projectPath,'read')};
    const action=p.action||(!p.id?'list':'status');
    if(p.confirm&&!history.supported.has(action))throw Error('HISTORY_ACTION_REQUIRED');
    if(history.supported.has(action)&&(!p.projectPath||p.phase==='preview'))throw Error('HISTORY_PROJECT_REQUIRED');
    if(action==='audit-applying')return {...ledger.list(p),native:require('./native-audit.cjs').auditNative(p)};
    if(action==='list')return ledger.list(p);
    if(!p.id)throw Error('OPERATION_ID_REQUIRED');
    let row=ledger.get(p);
    if(history.supported.has(action))return history.restore(row,p);
    const until=Date.now()+(p.waitMs??3000);
    do{
      const current=row.current;
      if(current&&active.includes(row.status)&&['reconcile','wait','status'].includes(action)){
        const d=lookup(current.action),t=current.target;
        let receipt;
        if(t.projectPath&&action==='reconcile'){
          policy.allowed(t.projectPath,row.phase==='preview'?'read':current.access);
          if(p.projectPath&&!require('./workspace.cjs').equal(p.projectPath,t.projectPath))throw Error('OPERATION_TARGET_MISMATCH');
        }
        // Preview cannot commit edits. A lost preflight must never be recovered
        // using a same-named apply receipt, or request a mutating native method.
        if(row.phase==='preview'){
          if(action!=='reconcile')return summary(row);
          const release=ledger.claim?.(row);
          try{delete row.current;row.status='partial';ledger.commit(row)}finally{release?.()}
          return {...summary(row),readCanResume:true};
        }
        if(d.action==='pr.batch.insert'&&row.phase==='apply'){
          const progress=recovery.batchProgress(current);
          if(progress&&!progress.completed){
            if(action!=='wait'||Date.now()>=until)return {...summary(row),observed:progress};
            await new Promise(ok=>setTimeout(ok,Math.min(1200,until-Date.now())));
            row=ledger.get(p);continue;
          }
        }
        // Export queries are bound to the original project, sequence and job in the
        // host journal. They may resume after a CEP reload without sending an edit.
        const request=(route,data)=>io.request(d.app,route,data,(d.topic==='export'||d.topic==='render')?undefined:t.sessionId,Math.max(1500,Math.min(8000,until-Date.now())));
        if(d.topic==='render'&&d.app==='ae')receipt=await request('/render-control',{action:'status',projectPath:t.projectPath,operationId:current.id});
        else if(d.topic==='export')receipt=await request(d.route,{action:'status',target:{projectPath:t.projectPath,sequenceId:t.sequenceId},operationId:current.id});
        else if(action==='reconcile'&&d.app==='ae'&&current.access!=='read'){
          receipt=await request('/operations',{action:'reconcile',projectPath:t.projectPath,operationId:current.id});
          const r=receipt.operation;
          if(receipt.reconciliation!=='confirmed'||r?.operationId!==current.id||r?.stage!=='complete'||
            r?.kind!==d.verb||r?.fingerprint&&r.fingerprint!==current.requestHash)
            return {...summary(row),observed:{stage:r?.stage,reason:receipt.reason||'NATIVE_RECEIPT_UNVERIFIED',verified:false}};
          receipt={...receipt.result,operation:r,status:'success',verified:true,operationId:current.id,afterRevision:r.revision,
            saved:r.persistence==='savedVerified'};
        }
        else if(action==='reconcile'&&d.action==='pr.project.import-media')receipt=await request('/project',{action:'reconcile',projectPath:t.projectPath,operationId:current.id});
        else if(action==='reconcile'&&d.app==='pr'&&current.access==='edit')receipt=recovery.reconcileNative(current);
        if(action==='reconcile'&&current.access==='read'&&!receipt){
          const release=ledger.claim?.(row);
          try{delete row.current;row.status='partial';ledger.commit(row)}finally{release?.()}
          return {...summary(row),readCanResume:true};
        }
        if(receipt){
          if(d.topic==='render'&&d.app==='ae'){
            const stage=receipt.operation?.stage||receipt.job?.status;
            receipt={...receipt,stage,status:stage==='complete'?'success':stage==='failed'?'failed':stage==='canceled'?'canceled':'pending'};
          }
          if(d.app==='ae'&&receipt.operation?.stage==='complete'&&receipt.operation.operationId===current.id){
            receipt={...receipt,operationId:current.id,verified:true,afterRevision:receipt.operation.revision,status:'success'};
          }
          if(receipt.status==='success'&&receipt.verified&&receipt.operationId===current.id){
            row=recovery.acknowledge(ledger,p,current,receipt);
            if(action==='reconcile'&&row.status==='success'&&row.history?.before&&!row.history.after&&
               row.phase==='apply'&&row.steps.at(-1)?.savedRevision){
              const release=ledger.claim?.(row);
              try{
                await history.capture(io,row,{...t,expectedRevision:row.afterRevision},d.app,'after');
              }catch(e){row.history.code=failure(e).code;}
              finally{try{ledger.commit(row)}finally{release?.()}}
            }
          }else if(['error','failed','canceled'].includes(receipt.status)){
            row.status=receipt.status==='canceled'?'canceled':'failed';
            row.code=receipt.code||'DELIVERY_FAILED';row.problem=brief(receipt);ledger.commit(row);
          }
          const done=['complete','failed','canceled','interrupted'].includes(receipt.stage)||['success','complete','failed','canceled'].includes(receipt.status)&&receipt.stage!=='running';
          if(done||action!=='wait'||Date.now()>=until)return {...summary(row),observed:brief(receipt),replayed:false};
        }
      }
      if(action!=='wait'||!active.includes(row.status)||Date.now()>=until)break;
      await new Promise(ok=>setTimeout(ok,Math.min(300,until-Date.now())));row=ledger.get(p);
    }while(true);
    return {...summary(row),steps:row.steps.slice(p.offset||0,(p.offset||0)+(p.limit||10))};
  }
  return {invoke};
}
module.exports={client,invoke:client().invoke,resolve,describe,loadPlan};
