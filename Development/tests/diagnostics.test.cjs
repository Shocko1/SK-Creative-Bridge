// Check diagnostics without activating an editor window.
'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const test=require('node:test'),assert=require('node:assert/strict');
const {parse,summary,normalized,checkRuntime,connection,buildEvidence,qualificationGuide}=require('../../The bridge/shared/diagnostics.cjs');
const {extensionStatus}=require('../../The bridge/shared/doctor.cjs');
const {systemRoots}=require('../../The bridge/Me/presets.cjs');
test('diagnostics stays read only without the explicit launch switch',()=>{
 assert.deepEqual(parse([]),{app:'all'});
 assert.deepEqual(parse(['--memory']),{app:'all',memory:true});
 assert.deepEqual(parse(['--app','ae','--json','--verify-host']),{app:'ae',json:true,'verify-host':true});
 for(const args of [['--app','edit'],['--start'],['--details','--summary'],['--media'],['--app','--test-quiet-launch']])
  assert.throws(()=>parse(args));
});
test('version comparison and host readiness distinguish runtime, files, connection and permissions',()=>{
 const rows=[{app:'ae',version:'27.0.1.10',eligible:true,sessions:[{roleKnown:true}]}];
 assert.equal(normalized('27.0.1x10'),'27.0.1.10');assert.equal(normalized('27.0x78'),'27.0.0.78');
 assert.equal(normalized('preview'),null);
 const live={connected:true,readiness:'emptyProject',fileAccess:true,appVersion:'27.0.1x10'};
 assert.equal(checkRuntime(rows,'ae',live).ready,true);
 assert.equal(checkRuntime(rows,'ae',{...live,appVersion:'27.0.1'}).versionEvidence,'prefixOnly');
 for(const patch of [{fileAccess:false},{readiness:'busy'},{connected:false},{appVersion:'27.0.2x10'}])
  assert.equal(checkRuntime(rows,'ae',{...live,...patch}).ready,false);
 assert.equal(checkRuntime([], 'ae', live).ready,false);
});
test('an API connection does not imply readiness behind a startup alert or under a different installation',()=>{
 const {verifySession}=require('../../The bridge/shared/diagnostics.cjs');
 const r={app:'ae',ready:true},view={status:'success',minimized:true,foreground:false},panel={correctRoot:true,matchingIdentity:true};
 assert.equal(verifySession(r,view,panel).canEditQuietly,true);
 for(const problem of [null,{...view,blockingDialog:true},{...view,status:'unverified'}]){
  const result=verifySession(r,problem,panel);
  assert.equal(result.apiReady,true);assert.equal(result.ready,false);
 }
 assert.equal(verifySession(r,view,{...panel,correctRoot:false}).ready,false);
 assert.equal(verifySession(r,{...view,foreground:true},panel).canEditQuietly,false);
});
test('shareable doctor response uses a field allowlist',()=>{
 const sensitive='sensitive.private';const row={name:sensitive,path:sensitive,sessionId:sensitive,token:sensitive};
 const d=summary({root:sensitive,hosts:[row],panels:{Pr:row},registered:{},uxp:row,fonts:row,presets:row,launch:[row],
  connections:[checkRuntime([],'ae',{...row,code:sensitive,readiness:sensitive})]});
 assert.equal(JSON.stringify(d).includes(sensitive),false);
});
test('UXP installed state needs matching metadata, not merely a directory',t=>{
 const home=fs.mkdtempSync(path.join(os.tmpdir(),'sk-state-'));
 const dir=path.join(home,'Adobe/UXP/PluginsInfo/v1');
 fs.mkdirSync(dir,{recursive:true});
 const file=path.join(dir,'premierepro.json');
 t.after(()=>{assert.ok(path.basename(home).startsWith('sk-state-'));fs.rmSync(home,{recursive:true,force:true});});
 const entry={pluginId:'sk',type:'uxp',status:'enabled',versionString:'0.5.0'};
 const run=(plugins,versions=['0.5.0'])=>{fs.writeFileSync(file,JSON.stringify({plugins}));return extensionStatus(home,'sk',versions);};
 assert.equal(run([]).status,'missing');assert.equal(run([entry]).installedVersion,'0.5.0');
 assert.equal(run([entry],[]).status,'filesMissing');
 assert.equal(run([{...entry,status:'disabled'}]).installedVersion,null);
 assert.equal(run([entry,entry]).status,'ambiguous');
});
test('preset roots use eligible hosts on every drive and avoid duplicates',()=>{
 const exe=path.resolve('another folder','Adobe Media Encoder.exe'),me={app:'me',eligible:true,path:exe};
 assert.deepEqual(systemRoots([me,me,{...me,app:'ae'},{...me,eligible:false,path:path.resolve('other.exe')}]),
  [{source:'system',dir:path.join(path.dirname(exe),'MediaIO','systempresets')}]);
});
const running={app:'pr',version:'27.0.1.7',eligible:true,sessions:[{pid:33,startedAtMs:44,roleKnown:true}]};
const live={connected:true,appVersion:'27.0.1',editorPid:33,editorStartedAtMs:44,editorBuild:running.version,
 sessionId:'private-session',uxpReady:true,workspace:'empty',readiness:'emptyProject'};
const worker={status:'success',uxpReady:true,uxpBusy:false,uxpStartedAt:88,uxpTransport:'websocket-v3',uxpVersion:'0.5.10'};
const uxp={installedVersion:worker.uxpVersion,sourceVersion:worker.uxpVersion};
async function mockPremiere(state={},health={}){
 const result=await connection([running],'pr',true,{state:async()=>({...live,...state}),request:async()=>({...worker,...health})});
 return {...result,registeredHere:true};
}
test('verify-host binds a read-only health lookup to the current Premiere session',async()=>{
 const calls=[],transport={state:async()=>live,request:async(...args)=>{calls.push(args);return worker;}};
 await connection([running],'pr',false,transport);
 assert.deepEqual(calls,[]);
 const v=await connection([running],'pr',true,transport);
 assert.deepEqual(calls,[['pr','/health',undefined,live.sessionId,3500]]);
 assert.equal(v.worker,'0.5.10');assert.equal(v.ready,true);
 assert.ok(!JSON.stringify(v).includes(live.sessionId));
 const unavailable=await connection([running],'pr',true,{state:async()=>live,request:async()=>{throw Error('STALE_SESSION');}});
 assert.equal(unavailable.worker,null);assert.equal(unavailable.ready,false);
 for(const patch of [{uxpStartedAt:null},{uxpBusy:true},{uxpVersion:'private-session'},{uxpReady:false},{dispatch:{fault:{}}}]){
  const broken=await mockPremiere({},patch);
  assert.equal(broken.ready,false);assert.ok(!JSON.stringify(broken).includes(live.sessionId));
 }
});
test('recorded Premiere capabilities distinguish file builds and live worker pairs',async()=>{
 const v=await mockPremiere();
 const current=buildEvidence([v]);
 assert.equal(current.pr.build,running.version);assert.equal(current.pr.worker,worker.uxpVersion);
 assert.equal(current.pr.qeLinkedRazor,true);assert.equal(current.pr.nativeLinkedRazor,false);
 assert.equal(current.pr.uxpLastClose,true);assert.equal(current.pr.coldLaunchFocusFree,false);
 assert.deepEqual(current.pr.linkedSpeed,['2x-forward','1x-reverse']);
 const changed=buildEvidence([{...v,worker:'0.5.999'}]);
 assert.equal(changed.pr.uxpLastClose,false);
 assert.deepEqual(changed.pr.linkedSpeed,[]);
 assert.equal(changed.pr.qeLinkedRazor,true);
 for(const patch of [{editorIdentity:'legacy'},{channel:'file-v2'},{worker:null},{connected:false},{versionEvidence:'mismatch'}]){
  const unknown=buildEvidence([{...v,...patch}]).pr;
  assert.equal(unknown.uxpLastClose,null);assert.equal(unknown.linkedSpeed,null);
 }
 const newBuild=buildEvidence([{...v,fileVersion:'27.0.1.9999'}]).pr;
 assert.equal(newBuild.recordedActions,null);assert.equal(newBuild.uxpLastClose,false);
 assert.equal(newBuild.booleanSave,false);assert.equal(newBuild.qeLinkedRazor,false);
});
test('direct composition evidence requires all three exact files',async()=>{
 const v=await mockPremiere(),ae={app:'ae',fileVersion:'27.0.1.10'},me={app:'me',fileVersion:'27.0.1.6'};
 assert.equal(buildEvidence([v,ae,me]).me.directComposition,true);
 assert.equal(buildEvidence([v,ae,me]).ae.queueInAME,false);
 assert.equal(buildEvidence([v,ae,{...me,fileVersion:'27.0.1.8'}]).me.directComposition,false);
 assert.equal(buildEvidence([v,ae,{...me,fileVersion:null}]).me.directComposition,null);
});
test('fresh baseline help uses only the supported Premiere fixture arguments and stays out of shareable output',async()=>{
 const v=await mockPremiere();
 assert.equal(qualificationGuide([v],buildEvidence([v]),uxp).status,'baseline-recorded');
 const missing=buildEvidence([v],{evidence:[],premiere:{}});
 const guide=qualificationGuide([v],missing,uxp);
 assert.equal(guide.status,'developer-fixture-required');
 assert.ok(guide.powershell.at(-1).endsWith('live-build.cjs" --run $install 27.0.1.7 $outputParent'));
 const shareable=summary({hosts:[],panels:{},registered:{},uxp,connections:[v],checks:{evidence:missing},premiereQualification:guide});
 assert.ok(!JSON.stringify(shareable).includes('live-build.cjs'));
 assert.ok(!JSON.stringify(shareable).includes(live.sessionId));
 for(const patch of [{emptyWorkspace:false},{registeredHere:false},{ready:false},{worker:'0.5.8'}]){
  assert.equal(qualificationGuide([{...v,...patch}],missing,uxp).powershell,undefined);
 }
 assert.equal(qualificationGuide([],{},uxp),undefined);
});
