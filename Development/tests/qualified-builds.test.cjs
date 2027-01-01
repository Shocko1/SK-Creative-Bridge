'use strict';
// Synthetic sessions and journals. No Adobe launch, host registration, or real receipt.
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const bm=require('../../The bridge/shared/build-matrix.cjs');
const q=require('../../The bridge/shared/qualification.cjs');
const tr=require('../../The bridge/shared/transport.cjs');
const {Store}=require('../../The bridge/Pr/src/store.cjs');
const help=require('../../The bridge/shared/live-help.cjs');
const digest=file=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
function local(t){
 const tmp=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'sk-version-')));
 const saved=process.env.LOCALAPPDATA,app=path.join(tmp,'local');
 process.env.LOCALAPPDATA=app;
 t.after(()=>{
  if(saved===undefined)delete process.env.LOCALAPPDATA;else process.env.LOCALAPPDATA=saved;
  fs.rmSync(tmp,{recursive:true,force:true});
 });
 fs.mkdirSync(path.join(app,'EditWithAI'),{recursive:true});
 return {tmp,ledger:path.join(app,'EditWithAI','qualified-builds.json')};
}
test('malformed identities never match a build, mixed trio or invalid family rule',()=>{
 for(const v of [null,undefined,27,{},['27.0.1.7'],'27','27.0.1x7x8','27.0.1.7x8','27..1.2','27.00.1.7','27.0.1.7 beta',' 27.0.1.7','27.0.1.7\n']){
  assert.equal(bm.normalizeBuild(v),null,String(v));
  assert.equal(bm.matchesRule(v,'27.*'),false);
  assert.equal(bm.directTuple({aeBuild:'27.0.1.10',meBuild:v,prBuild:'27.0.1.7'}),null);
 }
 for(const bad of ['27.0.1.7.*','27..*','27**','027.*','27.*.1','*','27.x'])assert.equal(bm.matchesRule('27.0.1.7',bad),false);
 for(const bare of ['27.0','27.0.1'])assert.equal(bm.eligible(bare),false);
 assert.equal(bm.eligible('26.5.6.1'),true);
 assert.equal(bm.eligible('28.0.1.1'),false);
 assert.equal(bm.directTuple({}),null);
});
test('QE speed rejects mismatched modes, worker, future patch and non-integer rate precision',t=>{
 local(t);
 const speed=(pr='27.0.1.7',worker='0.5.11',rate=.5,reversed=false)=>bm.qeLinkedSpeedSupported(pr,worker,{rate,reversed});
 assert.equal(speed(),true);
 assert.equal(speed('27.0.1.8'),false);
 for(const w of [null,'0.5.12','0.5.011','0.5.10','invalid'])assert.equal(speed('27.0.1.7',w),false);
 assert.equal(speed('27.0.1.7','0.5.10',2,false),true);
 assert.equal(speed('27.0.1.7','0.5.11',.5,true),false);
 assert.equal(bm.speedMode({rate:1.0000001,reversed:false}),null);
 assert.equal(bm.verifiedPair('uxpLastClose','27.0.1.7','0.5.12'),null);
 assert.equal(bm.verifiedPair('uxpLastClose','27.0.1.8','0.5.11'),null);
 assert.ok(bm.verifiedPair('uxpLastClose','27.0.1.7','0.5.11'));
 assert.ok(!bm.razorSupported('27.0.1.8'));
});
test('updated encoder stays eligible in live help without claiming qualification',async t=>{
 local(t);
 const discovery={discover:()=>[],select:()=>({version:'27.0.1.7',pid:null,processCheck:true})};
 const io={state:async a=>a==='me'?{connected:false,code:'AME_NOT_RUNNING'}:
  {connected:true,editorBuild:a==='pr'?'27.0.1.7':'27.0.1.10'}};
 const meta={action:'me.export.composition',app:'me',adapter:'CEP',verifiedBuilds:['27.0.1.6']};
 const view=(await help.lookup(io,meta,discovery)).availability;
 assert.equal(view.eligible,true);assert.equal(view.verified,false);
 assert.deepEqual(view.verifiedFormats,[]);assert.equal(view.reason,'DIRECT_FIXTURE_REQUIRED');
 const known=(await help.lookup(io,meta,{...discovery,select:()=>({...discovery.select(),version:'27.0.1.6'})})).availability;
 assert.deepEqual(known.verifiedFormats,['H.264 / h264','QuickTime / prores']);
 assert.equal(known.verified,false);
});
function directFixture(t){
 const {tmp,ledger}=local(t),dir=path.join(tmp,'sk-direct-112233aabbcc');
 fs.mkdirSync(dir);
 const projectPath=path.join(dir,'Qualification.aep'),presetPath=path.join(dir,'clock.epr'),outputPath=path.join(dir,'clock.mp4');
 fs.writeFileSync(projectPath,'simulated project');fs.writeFileSync(presetPath,'simulated preset');
 const builds={pr:'27.0.2.5',ae:'27.0.2.3',me:'27.0.2.1'},aeSessionId='1'.repeat(24);
 const session=app=>({id:app==='pr'?'2'.repeat(24):aeSessionId,pid:process.pid,owner:{build:builds[app]}});
 t.mock.method(tr,'session',session);
 const request={action:'composition',target:{sequenceId:'AE-COMP-12',projectPath},aeSessionId,aeRevision:2,
  operationId:'test-sample',outputPath,presetPath,presetSha256:digest(presetPath),format:'HEVC (H.265)',
  dedicated:true,enqueueOnly:false,expect:{videoCodec:'hevc',width:640,height:360}};
 const tuple={prBuild:builds.pr,aeBuild:builds.ae,meBuild:builds.me,format:request.format,codec:'hevc',mode:'dedicated',
  presetSha256:request.presetSha256};
 const journal=path.join(dir,'simulated.json');
 t.mock.method(Store.prototype,'journal',()=>journal);
 const complete=()=>{
  fs.writeFileSync(outputPath,'simulated video');
  const sha256=digest(outputPath);
  fs.writeFileSync(journal,JSON.stringify({request,status:'complete',outputPath,presetSha256:request.presetSha256,sha256,
    source:{sha256:digest(projectPath),version:builds.me,composition:{guid:'test',prBuild:builds.pr,aeBuild:builds.ae}},
    media:{videoCodec:'hevc',directContract:require('../../The bridge/Me/direct-format.cjs').revision},contentCheck:{framesScanned:120}}));
  return {operationId:request.operationId,outputPath,sha256,decoded:true,formatVerified:true};
 };
 return {ledger,journal,request,tuple,complete,scope:{...tuple,projectPath,request}};
}
test('one isolated trial only authorizes the same request, then only the exact qualified profile',async t=>{
 const {request,tuple,complete,scope,ledger}=directFixture(t);
 const accepted=p=>bm.directCompositionSupported(p);
 assert.equal(accepted(scope),false);
 await q.qualifyDirect(request,tuple.meBuild,async()=>{
  assert.equal(accepted(scope),true);
  assert.equal(accepted({...scope,request:{...request,operationId:'other'}}),false);
  assert.equal(accepted(tuple),false);
  return complete();
 });
 assert.equal(accepted(tuple),true);
 for(const change of [{presetSha256:'a'.repeat(64)},{mode:'enqueue-only'},{codec:'h264'},{prBuild:'27.0.2.6'},{aeBuild:'27.0.2.4'},{meBuild:'27.0.2.2'}]){
  assert.equal(accepted({...tuple,...change}),false);
 }
 const db=JSON.parse(fs.readFileSync(ledger,'utf8')),entry=db.entries[0];
 entry.identity.adapterTestVersion='changed';
 entry.checksum=require('../../The bridge/Pr/src/store.cjs').hash([entry.identity,entry.testedAt,entry.outputSha256]);
 fs.writeFileSync(ledger,JSON.stringify(db));assert.equal(accepted(tuple),false);
 fs.writeFileSync(ledger,'{broken');assert.equal(accepted(tuple),false);
});
test('only the matching final negative result consumes a pending direct test without granting a mode',async t=>{
 const {request,tuple,journal}=directFixture(t);
 const {finishFailedTrial}=require('./live-direct-formats.cjs');
 const {hash}=require('../../The bridge/Pr/src/store.cjs');
 const source={version:tuple.meBuild,sessionId:'test-host'};
 const reply={source,operationId:request.operationId,code:'AME_RENDER_FAILED',monitorId:'abc',status:'error',phase:'failed'};
 const receipt={request,source,kind:'media-encoder-export',status:'failed',code:reply.code,monitorId:reply.monitorId,
    outputPath:request.outputPath,fingerprint:hash(request)};
 await q.qualifyDirect(request,tuple.meBuild,async()=>({pending:true,operationId:request.operationId}));
 fs.writeFileSync(journal,JSON.stringify(receipt));
 const finish=delta=>finishFailedTrial(request,tuple.meBuild,{...reply,...delta});
 assert.equal(finish({phase:'interrupted'}),false);
 assert.equal(finish({operationId:'other'}),false);
 assert.throws(()=>finish({monitorId:'wrong'}),/IDENTITY/);
 assert.equal(finish({}),true);
 assert.equal(bm.directCompositionSupported(tuple),false);
 assert.throws(()=>finish({}));
});
test('pending direct proof cannot re-submit, only a completed matching journal can be confirmed',async t=>{
 const {request,tuple,complete,scope}=directFixture(t);
 await q.qualifyDirect(request,tuple.meBuild,async()=>({pending:true,operationId:request.operationId}));
 assert.equal(bm.directCompositionSupported(scope),false);
 await assert.rejects(q.qualifyDirect(request,tuple.meBuild,()=>assert.fail()),/RECONCILE/);
 const proof=complete();
 assert.throws(()=>q.confirmDirect(request,tuple.meBuild,{...proof,sha256:'a'.repeat(64)}),/JOURNAL/);
 assert.equal(bm.directCompositionSupported(tuple),false);
 q.confirmDirect(request,tuple.meBuild,proof);
 assert.equal(bm.directCompositionSupported(tuple),true);
 assert.throws(()=>q.confirmDirect(request,tuple.meBuild,proof));
});
test('failed or interrupted qualification grants no permission',async t=>{
 const {request,tuple,scope,ledger}=directFixture(t);
 await assert.rejects(q.qualifyDirect(request,tuple.meBuild,async()=>{throw Error('probe failed')}),/probe failed/);
 assert.equal(fs.existsSync(ledger),false);assert.equal(bm.directCompositionSupported(scope),false);
 await assert.rejects(q.qualifyDirect(request,tuple.meBuild,async()=>({decoded:true,formatVerified:true})));
 assert.equal(fs.existsSync(ledger),false);assert.equal(bm.directCompositionSupported(scope),false);
});
// Keep fake projects, test-only receipts and source fingerprints entirely in TEMP.
function disposable(t){
 const {tmp,ledger}=local(t),build='27.0.2.22',worker='0.5.12',sessionId='e'.repeat(24);
 const scratch=path.join(tmp,'One time use things'),shared=path.join(tmp,'The bridge','shared');
 fs.mkdirSync(scratch);fs.mkdirSync(shared,{recursive:true});
 const mod=require.resolve('../../The bridge/shared/qualification.cjs');
 const run=require('node:vm').compileFunction(fs.readFileSync(mod,'utf8'),['require','module','__dirname']);
 const out={exports:{}};
 const use=require('node:module').createRequire(mod);
 // The test code executes normally. Only resource lookup points at the temporary installation.
 for(const name of ['shared/build-matrix.cjs','shared/qualification.cjs','Pr/panel.js','Pr/src/clip-speed.cjs','Pr/src/advanced.cjs',
  'Pr/host/advanced.jsx','Pr/tests/live-profiles.cjs','Pr/tests/qe-clock.cjs','Pr/src/timeline-razor.cjs',
  'Pr/host/timeline-razor.jsx','../Development/tests/live-build.cjs']){
  const f=path.resolve(shared,'..',name);fs.mkdirSync(path.dirname(f),{recursive:true});fs.writeFileSync(f,'adapter-'+name);
 }
 run(use,out,shared);
 t.mock.method(tr,'session',()=>({id:sessionId,owner:{build}}));
 return {tmp,scratch,shared,ledger,build,worker,sessionId,api:out.exports};
}
test('a speed trial is bound to one file, exact worker, measured frames and unchanged adapter',t=>{
 const {tmp,scratch,shared,ledger,build,worker,api}=disposable(t);
 const dir=fs.mkdtempSync(path.join(scratch,'pr-advanced-profiles-')),projectPath=path.join(dir,'Fixture.prproj');
 const source=path.join(dir,'fixture.mp4'),outputPath=path.join(tmp,'measured.mp4');
 for(const f of [source,projectPath,outputPath])fs.writeFileSync(f,'simulated data');
 fs.writeFileSync(path.join(dir,'fixture.json'),JSON.stringify({projectPath,operationPrefix:path.basename(dir),source,sourceFrames:192}));
 const input={projectPath,rate:8,reversed:false,worker,sourceFrames:192};
 assert.throws(()=>api.speedTrial({...input,sourceFrames:180}),/INVALID_SPEED/);
 const trial=api.speedTrial(input);
 const supported=(w=worker,project)=>api.recorded('qeLinkedSpeed',{pr:build},w,{mode:'8x-forward'},project);
 assert.equal(supported(worker,projectPath),true);assert.equal(supported(),false);
 assert.equal(supported('0.5.11',projectPath),false);
 const operationId='clock',file=path.join(tmp,'journal.json'),sha256=digest(outputPath);
 const target={projectPath,sequenceId:'sequence-1',documentId:'document-1'};
 t.mock.method(Store.prototype,'journal',()=>file);
 const proof={frames:24,sourceFrames:192,seconds:0.8,audioVerified:true,videoVerified:true,target,operationId,outputPath,sha256};
 fs.writeFileSync(file,JSON.stringify({kind:'production-export',status:'complete',request:{operationId},outputPath,sha256,contentCheck:{framesScanned:24}}));
 assert.throws(()=>trial.pass({...proof,audioVerified:false}),/DECODED_CLOCK_REQUIRED/);
 assert.throws(()=>trial.pass({...proof,sha256:'a'.repeat(64)}),/JOURNAL/);
 assert.equal(fs.existsSync(ledger),false);
 trial.pass(proof);trial.close();assert.equal(supported(),true);assert.equal(supported('0.5.11'),false);
 fs.appendFileSync(path.resolve(shared,'../Pr/tests/qe-clock.cjs'),'different fixture');
 assert.equal(supported(),false);
});
test('linked razor proof requires the reopened fixture and complete delivery hash',t=>{
 const {tmp,build,scratch,sessionId,api}=disposable(t);
 const dir=path.join(scratch,'build-check-'+'a'.repeat(24)),projectPath=path.join(dir,'Qualification.prproj');
 fs.mkdirSync(dir);fs.writeFileSync(projectPath,'simulated razor');
 const outputPath=path.join(tmp,'render.mp4');fs.writeFileSync(outputPath,'simulated delivery');
 const proof={build,output:{decoded:true,frames:240},razor:'qe-relink',last:digest(projectPath),deliveryHash:digest(outputPath)};
 const args={sessionId,build,projectPath,outputPath,proof};
 assert.throws(()=>api.recordRazor({...args,proof:{...proof,deliveryHash:'wrong'}}),/EVIDENCE/);
 api.recordRazor(args);
 assert.equal(api.recorded('qeLinkedRazor',{pr:build},null,{adapter:'qe-relink'}),true);
 assert.equal(api.recorded('qeLinkedRazor',{pr:'27.0.2.23'},null,{adapter:'qe-relink'}),false);
});
