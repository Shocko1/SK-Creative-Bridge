'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const path=require('node:path'),fs=require('node:fs'),os=require('node:os');
const {spawnSync}=require('node:child_process');
const temp=fs.mkdtempSync(path.join(os.tmpdir(),'sk-hybrid-coverage-'));
process.env.LOCALAPPDATA=path.join(temp,'session');
process.env.APPDATA=path.join(temp,'profile');
test.after(()=>{
 assert.equal(path.dirname(temp),path.resolve(os.tmpdir()));
 assert.match(path.basename(temp),/^sk-hybrid-coverage-[A-Za-z0-9_-]+$/);
 fs.rmSync(temp,{recursive:true,force:true});
});
const src='../../The bridge/',shared=src+'shared/';
const {schemas}=require(shared+'schemas/catalog.cjs');
const meta=require(shared+'schemas/metadata.cjs'),sdk=require(shared+'sdk.cjs');
const {client}=require(shared+'bridge-client.cjs'),{journal}=require(shared+'journal.cjs');
const {describe,nativePage}=require(shared+'discovery-help.cjs');
const policy=require(shared+'policy.cjs'),store=require(src+'Pr/src/store.cjs');
const {snapshot}=require(src+'Pr/src/persistence.cjs');
const plans=require(shared+'plans.cjs'),cli=require(shared+'cli.cjs');
function fixture(){
 const dir=fs.mkdtempSync(path.join(temp,'job-'));
 const projectPath=path.join(dir,'Test & العربية.prproj');
 fs.writeFileSync(projectPath,'<PremiereData>saved</PremiereData>');
 policy.grant(dir,['edit','export']);
 const target={projectPath,sequenceId:'A',sessionId:'session'};
 const ledger=journal(path.join(dir,'journal'));
 const native=new store.Store(path.join(temp,'toolbox'),{useJobPaths:true});
 return {dir,projectPath,target,ledger,native};
}
test('published methods, legacy host routes and side-effect flags all follow the same catalog',async()=>{
 const {bindings,routes}=meta.index(schemas);
 assert.deepEqual(require(src+'Mcp/schemas/bindings.json'),bindings);
 assert.deepEqual(require(shared+'legacy-routes.json'),routes);
 assert.equal(Object.keys(bindings).length,Object.keys(schemas).length);
 const api=sdk.api((verb,request)=>({verb,request}));
 for(const [name,action] of Object.entries(bindings)){
  const d=schemas[action];
  assert.equal(typeof d.undoable,'boolean');assert.equal(typeof d.mutatesDisk,'boolean');
  assert.equal(api.methods[name]().request.action,action);
  if(d.route.startsWith('/'))assert.ok(routes[d.app==='me'?'pr':d.app].includes(d.route.slice(1).split('?')[0]));
 }
 assert.throws(()=>api.methods.pr_project_save({},{action:'pr.project.open'}),/AMBIGUOUS_ACTION/);
 const python=path.resolve(__dirname,'../../Tools/In use/Python/python.exe');
 const source='import runpy,json,sys;c=runpy.run_path(sys.argv[1]);m=c["methods"]; f=m["pr_markers_find_one"]; f.__globals__["call"]=lambda verb,**p:[verb,p]; assert f({"name":"Intro"})==["execute",{"action":"pr.markers.findOne","input":{"name":"Intro"}}];print(json.dumps(sorted(m)))';
 const rr=spawnSync(fs.existsSync(python)?python:process.env.SK_TEST_PYTHON||'python',['-I','-B','-c',source,path.resolve(__dirname,shared+'bridge_client.py')],{encoding:'utf8',windowsHide:true});
 assert.equal(rr.status,0,(rr.error||rr.stderr)+'');assert.deepEqual(JSON.parse(rr.stdout),Object.keys(bindings).sort());
});
test('one probe per app per capability page, pagination is complete and cached templates cannot hide current blockers',async()=>{
 let calls=0,ready=false,build='27.0.1.7';
 const request={capabilities:true,app:'pr',limit:100};
 const {invoke}=client({transport:{state:async()=>{calls++;return {connected:true,editorBuild:build,uxpReady:ready,sequenceId:'A'}}}});
 const full=await invoke('help',request);
 assert.equal(calls,1);assert.equal(full.nextOffset,100);
 const more=await invoke('help',{...request,offset:full.nextOffset});
 const joined=[...full.actions,...more.actions];
 assert.equal(joined.length,full.total);assert.equal(new Set(joined.map(r=>r.action)).size,full.total);
 assert.equal(calls,2);
 for(const row of joined){
  for(const key of ['appBuild','adapter','canRead','canWrite','canKeyframe','evidenceTier','requiresSelection','requiresActiveViewer',
    'mayOpenDialog','currentBlockReason','undoable','mutatesDisk','lastVerifiedBuild','lastVerifiedAt'])assert.ok(Object.hasOwn(row,key),row.action+': '+key);
  assert.equal(row.template,undefined);assert.equal(row.inputSchema,undefined);
 }
 assert.equal(joined.find(d=>d.action==='pr.effects.add').currentBlockReason,'UXP_PANEL_NOT_CONNECTED');
 const p={action:'pr.advanced.apply'};
 const first=await invoke('help',p);
 assert.ok(first.lastVerifiedAt);assert.equal(first.evidenceTier,'live-fixture');
 first.template.input.edit.mode='wrong';
 ready=true;build='99.0.0.1';
 const next=await invoke('help',p);
 assert.equal(next.evidenceTier,'other-build');assert.equal(next.currentBlockReason,null);
 assert.notEqual(next.template.input.edit.mode,'wrong');
 const offline=await invoke('help',{...request,live:false});
 assert.equal(calls,4);assert.equal(offline.actions[0].availability,'offline');
});
test('native capability rows use host truth and reject malformed pages',async()=>{
 const params={topic:'layer',limit:2};
 const page=await nativePage(params,'ae',{connected:true,editorBuild:'27.0.1.10',projectOpen:false});
 assert.equal(page.actions.length,2);assert.equal(page.actions[0].currentBlockReason,'PROJECT_REQUIRED');
 await assert.rejects(nativePage({limit:101},'pr',{}),/INVALID_PAGE/);
 assert.equal(require(shared+'wire-access.cjs').rules('ae')['/capabilities '],'read');
});
test('source markers, speed, map permutations and camera hints reject contradictory fields before dispatch',async()=>{
 const Ajv=require(src+'Mcp/node_modules/ajv');
 const ajv=new Ajv({strict:false});
 const check=id=>ajv.compile(schemas[id].inputSchema);
 for(const key of ['list','findOne','add','preview-change','change']){
  const id='pr.markers.'+key,valid=check(id);
  const v={...describe({action:id}).template.input,scope:'source',sourceItemId:'42'};
  assert.ok(valid(v),JSON.stringify(valid.errors));
  assert.ok(!valid({...v,scope:'sequence'}));delete v.sourceItemId;assert.ok(!valid(v));
 }
 const valid=check('pr.advanced.preview');
 const edit={mode:'speed',nodeId:'24',rate:1.25,reversed:false,maintainAudioPitch:true};
 assert.ok(valid({edit}));assert.ok(!valid({edit:{...edit,rate:0}}));assert.ok(!valid({edit:{...edit,mode:'text'}}));
 const batch=describe({action:'pr.batch.insert'}).template.input;
 const mapper=check('pr.batch.insert');
 batch.audio={trackCount:1,channelMap:[0,1,2,3,5,4]};assert.ok(mapper(batch));
 batch.audio.channelMap[0]=1;assert.ok(!mapper(batch));
 const camera=describe({action:'local.camera.solve'}).template.input;
 assert.ok(!check('local.camera.solve')({...camera,groundHint:[0,1],surfaceIndex:1}));
 const solve=check('local.camera.solve');
 const overlay={...camera,overlayTimes:[0,1,2,3,4,5],sources:Array.from({length:12},(_,i)=>i+'.png')};
 assert.ok(solve(overlay));
 assert.ok(!solve({...overlay,sources:overlay.sources.slice(0,11)}));
 assert.ok(!solve({...overlay,overlayTimes:[0,1,2,3,4,5,6]}));
 assert.ok(!solve({...overlay,overlayTimes:[1,2,3,4,5,6]}));
 assert.ok(!solve({...camera,sources:overlay.sources}));
 const {dir}=fixture(),outside=path.join(temp,'not-granted.png');
 fs.writeFileSync(outside,'fixture');
 const paths=overlay.sources.map(n=>path.join(dir,n));
 for(const p of paths)fs.writeFileSync(p,'fixture');
 const request={...overlay,sources:paths,sourcePath:paths[0],outputPath:path.join(dir,'solve.json')};
 const cameraPaths=()=>policy.authorize(schemas['local.camera.solve'],{},request);
 assert.equal(cameraPaths().sources.length,12);
 paths[11]=outside;
 assert.throws(cameraPaths,/PROJECT_SCOPE_REQUIRED/);
 assert.equal(require(shared+'quiet-boundary.cjs').watchStep(schemas['ae.layer.trackCamera']),true);
});
test('offline CLI and MCP core expose the identical page and guarded JSON file path',async()=>{
 const {dir}=fixture();
 const file=path.join(dir,'commands.json'),args={app:'pr',capabilities:true,live:false,limit:3};
 fs.writeFileSync(file,JSON.stringify(args));
 assert.deepEqual(await cli.main(['help','--file',file]),await sdk.capabilities(args));
 await assert.rejects(cli.main(['help','--file',file,'--stdin']),/AMBIGUOUS_INPUT/);
 const outside=path.join(temp,'outside.json');fs.writeFileSync(outside,'{}');
 await assert.rejects(cli.main(['help','--file',outside]),/PROJECT_SCOPE_REQUIRED/);
 fs.truncateSync(file,plans.MAX_PLAN+1);
 await assert.rejects(cli.main(['execute','--file',file]),/PLAN_TOO_LARGE/);
 assert.deepEqual(plans.pages(Array(4500).fill('row')).map(a=>a.length),[2000,2000,500]);
});
test('timeline previews check the original revision and send only a single read',async()=>{
 const {target,ledger}=fixture();let revision='a'.repeat(64),reads=0;
 const {invoke}=client({ledger,transport:{request:async(app,route,input)=>{
  assert.equal(route,'/timeline');assert.equal(input.limit,1);reads++;return {status:'success',revision};
 }}});
 const p={...describe({action:'pr.edit.set'}).template,target,phase:'preview'};
 const r=await invoke('execute',p);
 assert.equal(r.status,'success',JSON.stringify(r));
 assert.equal(r.last.previewEvidence.level,'live-readback');assert.equal(r.last.dispatched,false);
 revision='b'.repeat(64);
 assert.equal((await invoke('execute',{...p,operationId:'other'})).code,'STALE_TIMELINE');
 assert.equal(reads,2);
});
for(const action of ['pr.effects.add','pr.effects.set','pr.effects.remove','pr.captions.insert']){
 test('disconnect recovery accepts only exact saved native evidence for '+action,async()=>{
  for(const changed of [false,true]){
   const {dir,target,ledger,native,projectPath}=fixture();let sends=0;
   const caption=action==='pr.captions.insert';
   const p={...describe({action}).template,target};
   if(caption){
    p.input.sourcePath=path.join(dir,'approved.srt');p.input.reviewPath=path.join(dir,'approved.json');
    fs.writeFileSync(p.input.sourcePath,'SRT fixture');fs.writeFileSync(p.input.reviewPath,'review fixture');
   }
   const {invoke}=client({ledger,transport:{request:async(app,route,data)=>{
    sends++;
    const file=native.journal(target,data.operationId);
    const record={kind:caption?'captions':'effects',status:'complete',stage:'savedVerified',request:data,
     saveEvidence:{after:snapshot(projectPath)},fingerprint:store.hash(data)};
    if(caption){
     const hashes=require(shared+'recovery.cjs').captionHashes(data);
     const review={approved:true,cues:2};
     Object.assign(record,hashes,{review,result:{ok:true},fingerprint:store.hash({request:data,...hashes,review})});
    }else record.receipt={verified:true};
    store.atomic(file,record);
    throw Error('TRANSPORT_LOST_AFTER_SEND');
   }}});
   const lost=await invoke('execute',p);
   assert.equal(lost.status,'uncertain',JSON.stringify(lost));
   if(changed)fs.writeFileSync(caption?p.input.reviewPath:projectPath,caption?'changed':'<PremiereData>changed</PremiereData>');
   const r=await invoke('operations',{action:'reconcile',id:p.operationId,projectPath});
   if(changed)assert.equal(r.code,caption?'CAPTION_REVIEW_CHANGED':'PROJECT_DISK_CHANGED',JSON.stringify(r));
   else{assert.equal(r.status,'success',JSON.stringify(r));assert.equal(r.last.saved,true);}
   assert.equal((await invoke('execute',p)).replayed,true);assert.equal(sends,1);
  }
 });
}
