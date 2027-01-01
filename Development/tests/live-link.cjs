'use strict';
// Tests accept only the signed, previously verified 1V + 3A fixture and an empty pair of editors.
const fs=require('fs'),path=require('path'),assert=require('node:assert/strict'),cp=require('node:child_process');
const [flag,base,folder,profile,extra]=process.argv.slice(2);
const resume=flag==='--resume';
const paired=process.env.SK_TEST_PAIR_PARENT;
if(paired&&profile!=='overlay')throw Error('PAIR_ONLY_ON_TEST_OVERLAY');
if(!['--run','--finish-pair','--verify-pair','--continue-ready','--confirm-save','--continue-plan','--continue-slip','--continue-open','--resume','--check','--retry-read','--verify-open','--repair-test'].includes(flag)||!['overlay','replace','groups','stale','sandwich','recover','handles'].includes(profile))throw Error('LINK_TEST_USAGE');
const box=fs.realpathSync(base),use=require('node:module').createRequire(path.join(box,'The bridge/shared/cli.cjs'));
const tr=use('./transport.cjs'),jobs=use('./workspace.cjs'),policy=use('./policy.cjs');
const {guarded}=use('./quiet-boundary.cjs'),{snapshot}=use('../Pr/src/persistence.cjs');
const read=f=>JSON.parse(fs.readFileSync(f,'utf8').replace(/^\uFEFF/,''));
const save=(f,data)=>fs.writeFileSync(f,JSON.stringify(data,null,1),{flag:'wx'});
const fixture=fs.realpathSync(folder),root=policy.scratch;
assert.ok(path.dirname(fixture)===root&&/^pr-linked-[A-Za-z0-9]+$/.test(path.basename(fixture)));
const meta=read(path.join(fixture,'linked-result.json'));
assert.equal(meta.projectPath,path.join(fixture,'SK Test.prproj'));
assert.equal(meta.sha256,snapshot(meta.projectPath).sha256);assert.equal(meta.audioEach,3);
const dir=extra?fs.realpathSync(extra):fs.mkdtempSync(path.join(root,'dl-'+profile+'-'));
assert.ok(path.dirname(dir)===root&&new RegExp('^dl-'+profile+'-[A-Za-z0-9]+$').test(path.basename(dir)));
const local=name=>path.join(dir,name),op=path.basename(dir);
const projectPath=local('SK Test.prproj'),aepPath=local('SK Link.aep');
const target={projectPath,sequenceId:meta.sequenceId},inputs=local('request.json'),prepared=local('prepared.json');
const note=(event,data={})=>{const line=JSON.stringify({event,time:new Date().toISOString(),...data});console.log(line);fs.appendFileSync(local('evidence.ndjson'),line+'\n')};
const cfg=read(path.join(box,'Tools/tools.json')),ff=path.resolve(box,cfg.ffmpeg);
const python=path.resolve(box,cfg.python||'Tools/In use/Python/python.exe'),quiet=path.join(box,'The bridge/shared/quiet_launch.py');
const workflow=path.join(box,'The bridge/Workflows/Dynamic Link/dynamic-link.py');
const sleep=t=>new Promise(r=>setTimeout(r,t));
const pause=()=>cp.execFileSync(python,['-I','-B',path.join(__dirname,'quiet-interval.py')],{windowsHide:true,timeout:58000});
let prId,aeId,prPid,aePid;
function view(app,args){
 const p=cp.spawnSync(python,['-I','-B',quiet,app,...args],{encoding:'utf8',windowsHide:true,timeout:130000});
 if(!p.stdout)throw Error(p.error?.message||p.stderr?.slice(-300)||'VIEW_FAILED');
 const v=JSON.parse(p.stdout);
 if(v.projectOpen)note('open-proof',{focusFree:v.openFocusFree,minimized:v.minimized,visibleMs:v.projectOpen.visibleMs,foregroundMs:v.projectOpen.foregroundMs,events:v.projectOpen.events});
 if(!v.minimized||v.status!=='success'||!v.hooksReleased||v.blockingDialog)note('window',{app,code:v.code,pid:v.pid,minimized:v.minimized,blocked:v.blockingDialog,events:v.events});
 assert.ok(v.minimized&&v.status==='success'&&v.hooksReleased&&!v.blockingDialog);
 return v.pid;
}
async function request(app,route,p,expectSuccess=true){
 const v=await tr.request(app,'/'+route,p,app==='ae'?aeId:prId,180000);
 fs.appendFileSync(local('receipts.ndjson'),JSON.stringify({app,route,action:p?.action,v})+'\n');
 if(expectSuccess&&v.status!=='success'&&!v.ok)throw Error(v.code||v.status);
 return v;
}
const pr=(route,p)=>request('pr',route,p);
const ae=(route,p)=>request('ae',route,p);
const timeline=()=>pr('timeline',{target,limit:100});
async function protectedCall(app,fn){
 pause();
 const v=await guarded(app,fn,{requireQuiet:true});
 note('guard',{app,...v.window});
 assert.ok(v.window?.hooksReleased&&v.window.minimized&&!v.window.blockingDialog);
 return v;
}
async function open(){
 pause();const s=await pr('project',{action:'status'});assert.ok(!s.projectPath&&!s.unsavedDocument);
 assert.equal(view('pr',['--project',projectPath,'--timeout','82']),prPid);
 const p=await pr('project',{action:'status'});
 assert.ok(p.projectPath===projectPath&&p.activeSequenceId===target.sequenceId&&p.documentId);
 return p;
}
async function close(){
 const s=await pr('project',{action:'status'});
 assert.ok(s.projectPath===projectPath&&s.documentId&&s.dirty!==true);
 const r=await protectedCall('pr',()=>pr('project',{action:'close',projectPath,documentId:s.documentId}));
 assert.ok(r.closed&&r.saveEvidence.after.sha256===snapshot(projectPath).sha256);
 const after=await pr('project',{action:'status'});assert.ok(!after.projectPath&&!after.unsavedDocument);
}
async function arm(tag){
 const s=await pr('project',{action:'status'});
 assert.equal(s.projectPath,projectPath);assert.ok(s.documentId);
 const p=await pr('project',{action:'save',projectPath,documentId:s.documentId,captureRevision:true,operationId:op+'-'+tag});
 const st=(await pr('state?verifySaved=1')).state;
 assert.ok(st.project.dirty===false||st.project.savedRevisionVerified,p.saveEvidence?.revisionIssue||st.project.savedRevisionIssue);
 assert.equal(st.activeSequence.sequenceID,target.sequenceId);assert.equal(st.project.path,projectPath);
 return p.saveEvidence.after.sha256;
}
async function workflowCall(action,file,interrupt){
 const args=interrupt?[path.join(__dirname,'interrupt-link.py'),workflow,file,interrupt]:[workflow,action,file];
 const call=async()=>{
  const p=cp.spawnSync(python,['-I','-B','-X','utf8',...args],{encoding:'utf8',timeout:600000,maxBuffer:16e6,windowsHide:true});
  if(!p.stdout)throw Error(p.error?.message||p.stderr?.slice(-450)||'NO_WORKFLOW_REPLY');
  const reply=JSON.parse(p.stdout);
  const evidence=local('result-'+action+'-'+Date.now()+'.json');
  save(evidence,reply);
  note('workflow',{action,status:reply.status,stage:reply.stage||reply.failedPhase,code:reply.code,groups:reply.completedGroups,receipt:path.basename(evidence)});
  return reply;
 };
 if(['apply','resume'].includes(action))return protectedCall('pr',()=>guarded('ae',call,{requireQuiet:true}).then(v=>{note('guard',{app:'ae',...v.window});assert.ok(v.window?.hooksReleased&&v.window.minimized&&!v.window.blockingDialog);return v}));
 return call();
}
function bytes(f){
 return cp.execFileSync(ff,['-nostdin','-v','error','-i',f,'-vf','scale=180:320:flags=area','-f','rawvideo','-pix_fmt','rgb24','-'],{windowsHide:true,maxBuffer:1e6});
}
function delta(a,b){
 const left=bytes(a),right=bytes(b);assert.equal(left.length,right.length);assert.equal(left.length,180*320*3);
 let difference=0,significant=0;
 for(let i=0;i<left.length;i++){const v=Math.abs(left[i]-right[i]);difference+=v;if(v>12)significant++}
 return {mean:difference/left.length,changed:significant/left.length};
}
async function frames(tag,times){
 const rows=times.map((seconds,i)=>({seconds,outputPath:local(tag+'-'+i+'.png')}));
 const r=await pr('frames',{target,frames:rows,operationId:op+'-'+tag,width:270,height:480});
 assert.equal(r.receipts.length,times.length);assert.ok(r.receipts.every(e=>e.decoded));
 return rows.map(r=>r.outputPath);
}
function sameTimeline(first,now,placed,removed){
 const key=t=>[t.nodeId,t.type,t.track,t.startTicks,t.endTicks,t.inPointTicks,t.outPointTicks,t.sourcePath,t.disabled];
 for(const x of first.items.filter(i=>!removed.has(i.nodeId))){
  const y=now.items.find(i=>i.nodeId===x.nodeId);
  assert.ok(y,'MISSING_ORIGINAL_'+x.nodeId);assert.deepEqual(key(y),key(x));
 }
 assert.equal(now.items.length,first.items.length+placed.length-removed.size);
 for(const x of placed){
  const y=now.items.find(i=>i.nodeId===x.nodeId);
  assert.ok(y,'MISSING_DYNAMIC_LINK');
  assert.deepEqual(key(y),key(x));
 }
}
async function fixtureStack(){
 const original=await timeline();assert.equal(original.items.length,12);
 const files=require('./link-media.cjs').create(profile,dir,ff,path.resolve(box,cfg.ffprobe),process.env.SK_LINK_CALIBRATION);
 const rows=profile==='sandwich'?[[7,6,1],[9,2,1],[7,6,1]]:[[7,5,28]];
 for(const [index,[start,duration,at]] of rows.entries()){
  const out=await protectedCall('pr',()=>pr('place',{target,kind:'media',sourcePath:files[index],start,duration,in:at,
    operationId:op+'-insert-'+index,videoTrack:index,audioTrack:0}));
  assert.equal(out.items.length,profile==='handles'?4:1);
 }
 let t=await timeline();
 for(const i of original.items)assert.deepEqual(t.items.find(v=>v.nodeId===i.nodeId),i);
 if(profile==='sandwich'){
  const top=t.items.find(i=>i.type==='video'&&i.track===2),selector=await opacityQuery(top);
  const before=(await pr('effects',selector)).parameters;
  const p=before.find(v=>v.name==='Opacity');assert.ok(p&&!p.animated&&p.value===100);
  await pr('effects',{...selector,action:'set',operationId:op+'-opacity',parameters:[{index:p.index,name:p.name,expected:100,value:35}]});
  await checkOpacity(top);
 }
 note('calibration',{tracks:rows.length,linkedAudio:profile==='handles'?3:0,opacity:profile==='sandwich'?35:100});
}
async function opacityQuery(top){
 const clip={type:'video',track:top.track,index:0,expected:top};
 const inspection=await pr('effects',{target,clip,action:'inspect'});
 const opacity=inspection.components.find(v=>v.matchName==='AE.ADBE Opacity');
 assert.ok(opacity);
 return {target,clip,action:'parameters',componentIndex:opacity.index,expectedMatchName:opacity.matchName};
}
async function checkOpacity(top){
 const settings=(await pr('effects',await opacityQuery(top))).parameters;
 const value=settings.find(v=>v.name==='Opacity');
 assert.ok(value&&!value.animated&&Math.abs(value.value-35)<.01);
}
async function main(){
 const ps=await tr.state('pr'),as=await tr.state('ae');
 assert.ok(ps.uxpReady&&ps.connected&&as.connected);
 prId=ps.sessionId;aeId=as.sessionId;
 prPid=view('pr',['--inspect']);aePid=view('ae',['--inspect']);
 const health=await tr.request('pr','/health',undefined,prId);
 assert.ok(health.uxpReady&&!health.uxpBusy);
 if(flag==='--finish-pair'||flag==='--verify-pair'){
  assert.ok(paired&&extra&&profile==='overlay'&&ps.projectPath===projectPath&&ps.sequenceId===target.sequenceId);
  assert.ok(as.projectPath===aepPath&&as.dirty===false);
  const events=fs.readFileSync(local('evidence.ndjson'),'utf8').trim().split('\n').map(JSON.parse);
  const saved=events.find(x=>x.event==='mcp-to-cli'),linked=events.find(x=>x.event==='link');
  assert.ok(events[0].dir===dir&&events[0].prPid===prPid&&events[0].aePid===aePid&&events.at(-1).event==='failed');
  assert.ok(events.some(x=>x.event==='integrated-title'&&x.second===71&&x.first===0&&x.wordingVerified)&&events.some(x=>x.event==='reopened'));
  const outputs=events.filter(x=>x.event==='delivery');
  const rows=fs.readFileSync(local('receipts.ndjson'),'utf8').trim().split('\n').map(JSON.parse);
  const origin=rows.filter(x=>x.app==='ae'&&x.action==='save').at(-1).v;
  assert.ok(origin.persistence==='savedVerified'&&origin.afterRevision===as.revision&&origin.projectPath===as.projectPath);
  assert.equal(require('node:crypto').createHash('sha256').update(fs.readFileSync(aepPath)).digest('hex'),process.env.SK_TEST_AEP_SHA);
  assert.equal(snapshot(projectPath).sha256,saved.sha);
  assert.equal((await timeline()).revision,linked.revision);
  if(flag==='--verify-pair'){
   assert.ok(events.some(x=>x.event==='verified-native-links'&&x.threeTracks===2&&x.oneTrack===2));
   const outDir=fs.realpathSync(saved.dir);
   assert.equal(path.dirname(outDir),fs.realpathSync(paired));
   assert.deepEqual(outputs.map(e=>e.tag).sort(),['Landscape','Portrait']);
   assert.ok(outputs.every(e=>fs.realpathSync(e.outputPath)===path.join(outDir,e.tag+'.mp4')&&e.channels===2));
   compareDeliveries(outputs);
   note('paired',{outputs:2,verifiedLinks:4,threeTrackClips:2,rechecked:true});
  }else{
   assert.ok(!outputs.length&&!fs.existsSync(local('deliver-Portrait.json'))&&!fs.existsSync(local('deliver-Landscape.json')));
   await pairedDeliveries(paired,saved);
  }
  await close();
  const current=await ae('state');assert.equal(current.projectPath,aepPath);assert.equal(current.dirty,false);
  await ae('close-test',{projectPath:aepPath});
  assert.equal((await ae('state')).readiness,'emptyProject');assert.equal(meta.sha256,snapshot(meta.projectPath).sha256);
  note('done',{profile,linked:1,videoAndAudioVerified:true,resumed:true});return;
 }
 const stack=profile==='sandwich',long=profile==='handles',testStart=stack||long?7:4;
 const times=stack?[7.1,8+59/60,9,10,10+59/60,11,12.9]:long?[4.25,7.2,8.25,9.25,11.75]:[.25,1.25,4.25,4.75,5.25];
 let first,before,requestSpec,plan,reply,slip;
 const overlay=profile==='overlay'||profile==='stale',multi=['groups','sandwich'].includes(profile);
 const pristine=flag==='--continue-open'||flag==='--continue-ready';
 if(!extra||flag==='--retry-read'||pristine||flag==='--continue-plan'){
  if(flag==='--continue-plan'){
   const saved=fs.readFileSync(local('evidence.ndjson'),'utf8').trim().split('\n').map(JSON.parse);
   assert.ok(saved[0].dir===dir&&saved.at(-1).event==='failed'&&saved.some(i=>i.problem==='EDITOR_NOT_MINIMIZED_OR_BLOCKED'));
   assert.ok(!fs.existsSync(aepPath)&&!as.projectPath&&!as.dirty&&as.readiness==='emptyProject');
   assert.ok(!fs.existsSync(local('SK Runtime/Dynamic Link'))&&saved.every(i=>i.event!=='workflow'||i.action==='prepare'));
   assert.equal(ps.projectPath,projectPath);assert.equal(ps.sequenceId,meta.sequenceId);
   first=read(local('before.json'));before=read(local('before-png.json'));plan=read(prepared);requestSpec=read(inputs);
   assert.equal(requestSpec.operationId,op);assert.ok(requestSpec.testOnly&&multi&&plan.groups.length===2);
   assert.deepEqual(requestSpec,plan.request);assert.equal(ps.documentId,plan.groups[0].prDocumentId);
   assert.equal(snapshot(projectPath).sha256,plan.groups[0].prFile);
   assert.equal(first.revision,(await timeline()).revision);
   assert.equal((await pr('project',{action:'tree',projectPath})).revision,plan.groups[0].projectTreeRevision);
   note('confirmed-before-apply',{revision:first.revision});
  }else{
  if(pristine){
   assert.equal(ps.projectPath,projectPath);assert.equal(ps.sequenceId,meta.sequenceId);
   assert.ok(!as.projectPath&&as.readiness==='emptyProject'&&!as.dirty);
   const log=fs.readFileSync(local('receipts.ndjson'),'utf8').trim().split('\n').map(JSON.parse);
   const hist=fs.readFileSync(local('evidence.ndjson'),'utf8').trim().split('\n').map(JSON.parse);
   assert.ok(hist[0].dir===dir&&hist.at(-1).event==='failed');
   if(flag==='--continue-ready'){
    assert.ok((stack||long)&&hist.some(i=>i.event==='calibration')&&!hist.some(i=>['ready','workflow'].includes(i.event)));
    assert.ok(hist.some(h=>/PROJECT_CHANGED_DURING_PROOF|PROJECT_SESSION_CHANGED/.test(h.problem)));
    for(const f of [inputs,prepared,aepPath,local('before.json')])assert.equal(fs.existsSync(f),false);
    const saved=log.filter(i=>i.action==='save').at(-1).v.saveEvidence;
    assert.ok(saved.after.sha256&&saved.documentId&&saved.treeRevision&&saved.documentId===ps.documentId);
    assert.equal(snapshot(projectPath).sha256,saved.after.sha256);
    assert.equal((await timeline()).revision,log.filter(i=>i.route==='timeline').at(-1).v.revision);
    assert.equal((await pr('project',{action:'tree',projectPath})).revision,saved.treeRevision);
    note('recovered-only-proof',{hash:saved.after.sha256,calibrationRepeated:false});
   }else{
   assert.ok(hist.some(h=>h.code==='MINIMIZE_UNVERIFIED'));
   assert.ok(log.every(x=>x.route==='project'&&x.action==='status')&&!fs.existsSync(inputs)&&!fs.existsSync(prepared)&&!fs.existsSync(aepPath));
   assert.equal(snapshot(projectPath).sha256,meta.sha256);
   note('confirmed-open',{projectPath,originalHash:meta.sha256});
   if(stack||long)await fixtureStack();
   }
  }else if(!extra){
  assert.equal(flag,'--run');
  assert.ok(!ps.projectPath&&as.readiness==='emptyProject'&&!as.projectPath&&as.dirty===false);
  note('begin',{profile,dir,pr:ps.appVersion,ae:as.appVersion,uxp:health.uxpVersion,prPid,aePid});
  fs.copyFileSync(meta.projectPath,projectPath,fs.constants.COPYFILE_EXCL);
  await open();
  if(stack||long)await fixtureStack();
  }else{
   const rec=fs.readFileSync(local('evidence.ndjson'),'utf8').trim().split('\n').map(JSON.parse);
   assert.equal(ps.projectPath,projectPath);assert.equal(as.readiness,'emptyProject');
   assert.ok(rec[0].dir===dir&&rec.at(-1).event==='failed'&&!fs.existsSync(prepared)&&!fs.existsSync(aepPath));
   assert.ok(rec.filter(i=>i.event==='workflow').every(r=>r.action==='prepare'));
   assert.equal(snapshot(projectPath).sha256,rec.filter(r=>r.event==='ready').at(-1).hash);
   assert.equal((await timeline()).revision,read(local('before.json')).revision);
  }
  // Let deferred project events land before acquiring the revision proof.
  if(stack||long)await sleep(1200);
  const prior=extra&&(await pr('state?verifySaved=1')).state.project;
  const hash=prior?.savedRevisionVerified?prior.savedFileSha256:await arm(extra?'rebind-'+Date.now():'initial');
  first=await timeline();assert.equal(first.items.length,stack?15:long?16:12);if(!extra||pristine)save(local('before.json'),first);
  const video=first.items.filter(i=>i.type==='video');
  const source=video.find(i=>i.start===testStart&&i.track===0);
  const links=await pr('timeline-items',{action:'resolve-linked-clips',target,nodeId:source.nodeId});assert.equal(links.items.length,stack?1:4);
  note('ready',{hash,revision:first.revision,links:links.items.length});
  const nodeIds=(stack?[source,video.find(x=>x.track===2&&x.start===7)]:multi?[video.find(x=>x.start===0),source]:[source]).map(s=>s.nodeId);
  requestSpec={operationId:op,mode:'footage',target,nodeIds,compName:'SK '+op,picturePlacement:overlay?'overlay':'replace',
    testOnly:true,aepPath,...(overlay?{videoTrack:1}:{}),...(profile==='replace'||stack||long?{handles:{pre:1,post:1}}:{})};
  if(!extra||pristine)save(inputs,requestSpec);else assert.deepEqual(read(inputs),requestSpec);
  if(multi){
   save(local('blocked.json'),{...requestSpec,singleCompRequired:true,operationId:op+'-blocked'});
   const no=await workflowCall('prepare',local('blocked.json'));
   assert.equal(no.code,stack?'Z_ORDER_SANDWICH_CONFLICT':'SEPARATE_LINK_GROUPS_REQUIRED');
   if(stack)assert.deepEqual(no.interveningNodeIds,[video.find(i=>i.track===1).nodeId]);
   assert.equal(snapshot(projectPath).sha256,hash);assert.ok(!fs.existsSync(aepPath));
  }
  plan=await workflowCall('prepare',inputs);
  assert.equal(plan.status,'success',plan.code);
  assert.ok((plan.groups||[plan]).every(i=>i.prClean));
  if(stack)assert.ok(plan.groups[1].replacement.external.opacity===35);
  if(long)assert.ok(plan.handles.availablePre===28&&plan.handles.availablePost===27);
  save(prepared,plan);
  before=await frames('before',times);save(local('before-png.json'),before);
  if(stack){
   assert.ok(delta(before[0],before[6]).mean<1);
   assert.ok(delta(before[1],before[2]).changed>.5&&delta(before[4],before[5]).changed>.5);
  }
  if(profile==='stale'){
   await pr('project',{action:'create-bin',projectPath,name:'Newer user work',operationId:op+'-change',expectedRevision:plan.projectTreeRevision});
   const updated=snapshot(projectPath).sha256;
   reply=await workflowCall('apply',prepared);assert.equal(reply.code,'DYNAMIC_LINK_PREPARE_STALE');
   assert.ok(!fs.existsSync(aepPath));assert.equal(snapshot(projectPath).sha256,updated);
   await close();note('done',{blocked:reply.code});return;
  }
  }
  const interrupt=multi?'group_verified':profile==='recover'?'comp_imported_saved':null;
  reply=await workflowCall('apply',prepared,interrupt);
  if(interrupt){
   assert.equal(reply.status,'partial');assert.equal(reply.code,'TEST_DISCONNECT');
   const state=await workflowCall('status',inputs);assert.equal(state.stage,interrupt);
   note('resume',{stage:state.stage,completed:state.completedGroups});
   reply=await workflowCall('resume',inputs);
  }
 }else{
  const saved=fs.readFileSync(local('evidence.ndjson'),'utf8').trim().split('\n').map(JSON.parse);
  assert.ok(saved[0].dir===dir&&saved[0].profile===profile&&saved.at(-1).event==='failed');
  assert.equal(ps.projectPath,projectPath);assert.equal(ps.sequenceId,meta.sequenceId);
  assert.ok(!as.projectPath||as.projectPath===aepPath);
  first=read(local('before.json'));before=read(local('before-png.json'));plan=read(prepared);requestSpec=read(inputs);
  assert.equal(requestSpec.operationId,op);
  const state=await workflowCall('status',inputs);note('review',{stage:state.stage,groups:state.completedGroups,pending:state.pendingOperationId});
  assert.equal(state.status,'success');
  if(flag==='--check')return;
  if(flag==='--continue-slip'){
   assert.ok(long&&requestSpec.testOnly&&state.stage==='timeline_saved_verified'&&as.projectPath===aepPath&&!as.dirty);
   assert.equal(snapshot(projectPath).sha256,process.env.SK_APPROVED_TEST_SHA);
   const log=fs.readFileSync(local('receipts.ndjson'),'utf8').trim().split('\n').map(JSON.parse);
   const changes=log.filter(i=>i.action==='slip-video');
   assert.equal(changes.length,1);
   const item=changes[0],after=log.filter(i=>i.route==='timeline').at(-1);
   const original=log.slice(0,log.indexOf(item)).filter(i=>i.route==='timeline').at(-1);
   assert.equal((await timeline()).revision,after.v.revision);
   assert.equal(original.v.revision,saved.filter(i=>i.event==='link').at(-1).revision);
   const completed=saved.filter(i=>i.event==='workflow'&&i.action==='resume'&&i.status==='success').at(-1);
   assert.ok(completed&&path.basename(completed.receipt)===completed.receipt&&saved.some(i=>i.event==='pixel-differences'));
   reply=read(local(completed.receipt));assert.equal(reply.stage,state.stage);
   assert.ok(item.v.operationId===op+'-slip-0'&&item.v.verified&&item.v.saved);
   assert.equal(item.v.clip.inPoint,2);
   slip={change:item.v,original:original.v};
  }else if(flag==='--verify-open'){
   // A warm reopen can succeed even when the window guard observes a restore.
   // Never replay work or reopen again just to re-check this boundary.
   const log=fs.readFileSync(local('receipts.ndjson'),'utf8').trim().split('\n').map(JSON.parse);
   const last=log.filter(i=>i.route==='project'&&i.action==='close'&&i.v.closed).at(-1);
   assert.equal(last.v.saveEvidence.after.sha256,snapshot(projectPath).sha256);
   assert.equal(as.projectPath,aepPath);assert.equal(as.dirty,false);
   const completed=saved.filter(i=>i.event==='workflow'&&['apply','resume'].includes(i.action)&&i.status==='success').at(-1);
   assert.ok(completed&&path.basename(completed.receipt)===completed.receipt&&saved.some(i=>i.event==='pixel-differences'));
   reply=read(local(completed.receipt));
   assert.equal(reply.stage,state.stage);assert.equal(reply.status,'success');
   note('recovered-after-reopen',{sha256:last.v.saveEvidence.after.sha256,applied:false});
  }else if(flag==='--confirm-save'){
   assert.ok(requestSpec.testOnly&&state.stage==='timeline_mutating'&&state.pendingOperationId===op+'-place');
   assert.ok(plan.replacement&&!plan.groups&&as.projectPath===aepPath&&!as.dirty&&ps.documentId===plan.prDocumentId);
   const journal=read(state.journal),now=await timeline(),node=now.items.filter(i=>i.sourcePath===aepPath);
   assert.ok(node.length===1&&journal.pending.itemId===journal.imported.id);
   const placed=node[0],previous=first.items.find(i=>i.nodeId===journal.pending.replacementNodeId);
   assert.ok(previous&&previous.track===placed.track&&previous.startTicks===placed.startTicks&&previous.endTicks===placed.endTicks);
   sameTimeline(first,now,node,new Set([previous.nodeId]));
   const peers=await pr('timeline-items',{action:'resolve-linked-clips',nodeId:placed.nodeId,target});
   assert.deepEqual(peers.items.filter(i=>i.type==='audio').map(i=>i.nodeId).sort(),
    first.items.filter(i=>i.type==='audio'&&i.startTicks===previous.startTicks).map(i=>i.nodeId).sort());
   const jroot=local('SK Runtime/Premiere/operations');
   const find=loc=>fs.readdirSync(loc,{withFileTypes:true}).flatMap(e=>e.isDirectory()?find(path.join(loc,e.name)):
     e.isFile()&&e.name.endsWith('.json')?[read(path.join(loc,e.name))]:[]);
   const items=find(jroot).filter(i=>i.request?.operationId===state.pendingOperationId);
   assert.equal(items.length,1);
   const receipt=items[0],proof=receipt.saveEvidence;
   assert.ok(receipt.status==='complete'&&receipt.kind==='place-project-item');
   assert.deepEqual(receipt.request,journal.pending);
   assert.equal(receipt.item.nodeId,placed.nodeId);assert.equal(proof.documentId,ps.documentId);
   const digest=require('crypto').createHash('sha256').update(fs.readFileSync(aepPath)).digest('hex');
   assert.equal(digest,journal.aepFile);assert.equal(as.revision,journal.aeRevision);
   const tree=await pr('project',{action:'tree',projectPath});assert.equal(tree.revision,proof.treeRevision);
   assert.equal(snapshot(projectPath).sha256,proof.after.sha256);
   fs.copyFileSync(projectPath,local('before-confirm.prproj'),fs.constants.COPYFILE_EXCL);
   assert.equal(snapshot(local('before-confirm.prproj')).sha256,proof.after.sha256);
   const key='confirm-'+now.revision,afterHash=await arm(key);
   assert.equal((await timeline()).revision,now.revision);
   note('confirmed-save',{before:proof.after.sha256,after:afterHash,reviewed:now.revision,placed:placed.nodeId});
  }else if(flag==='--repair-test'){
   assert.equal(state.stage,'timeline_mutating');
   assert.equal(requestSpec.testOnly,true);
   const review=await workflowCall('review-links',inputs);
   assert.equal(review.status,'success',review.code);
   note('verified-link-members',{picture:review.pictureId,peers:review.peerIds,links:review.currentLinks,canUnlink:review.canUnlink});
   assert.deepEqual(review.peerIds.slice().sort(),first.items.filter(i=>i.start===4&&i.type==='audio').map(i=>i.nodeId).sort());
   const repair=local('repair-'+Date.now()+'.json');save(repair,{request:requestSpec,previewRevision:review.previewRevision});
   const outcome=await protectedCall('pr',()=>workflowCall('repair-links',repair));
   assert.ok(outcome.status==='success'&&outcome.verified,outcome.code);
  }else assert.ok(resume);
  if(!slip&&flag!=='--verify-open')reply=await workflowCall('resume',inputs);
 }
 assert.equal(reply.status,'success',reply.code);
 const state=await workflowCall('status',inputs);assert.equal(state.stage,reply.stage);
 const results=reply.groups||[reply],links=results.map(r=>r.replacement||r.overlay);
 const live=await timeline(),removed=new Set(overlay?[]:requestSpec.nodeIds);
 const placed=links.map(x=>(slip?.original||live).items.find(i=>i.nodeId===x.nodeId));
 const check=async rows=>{
  sameTimeline(first,rows,placed,removed);
  if(stack)await checkOpacity(placed.find(i=>i.track===2));
  for(const x of placed){
   assert.ok(x.sourcePath&&jobs.equal(x.sourcePath,aepPath)&&x.type==='video');
   if(overlay)assert.equal(x.track,1);
   else{
    const peers=await pr('timeline-items',{target,action:'resolve-linked-clips',nodeId:x.nodeId});
    const source=first.items.find(i=>i.type==='video'&&i.track===x.track&&i.startTicks===x.startTicks);
    assert.equal(x.endTicks,source.endTicks);
    const expected=first.items.filter(i=>i.type==='audio'&&i.startTicks===x.startTicks).map(i=>i.nodeId).sort();
    assert.deepEqual(peers.items.filter(i=>i.type==='audio').map(i=>i.nodeId).sort(),expected);
   }
  }
 };
 if(slip){
  assert.equal(placed.length,1);
  assert.equal(live.items.find(i=>i.nodeId===placed[0].nodeId).inPointTicks,slip.change.clip.inTicks);
  await slipLinked(placed[0],check,slip.change);
  await close();await sleep(1200);await open();
 }else await check(live);
 if(!slip&&flag!=='--verify-open'){
 const replay=await workflowCall('resume',inputs);
 assert.ok(replay.replayed&&replay.status==='success',replay.code);
 assert.equal((await timeline()).revision,live.revision);
 note('link',{count:placed.length,links:placed.map(x=>[x.nodeId,x.track,x.inPoint,x.outPoint]),replayed:true,revision:live.revision});
 await sleep(700);
 const after=await frames('after',times),diff=before.map((v,i)=>delta(v,after[i]));
 note('pixel-differences',{diff});assert.ok(diff.every(v=>v.mean<4&&v.changed<.03));
 const linked=placed.find(i=>i.start===testStart),result=results.find(r=>(r.overlay||r.replacement).nodeId===linked.nodeId);
 if(profile==='overlay'){
  if(paired)await protectedCall('ae',async()=>{await changeTitle(result,linked,after,times);return {status:'success'}});
  else await changeTitle(result,linked,after,times);
 }
 if(profile==='replace'||long)await slipLinked(linked,check);
 await close();await sleep(1200);await open();
 }
 await check(await timeline());
 const references=times.map((_,i)=>local('after-'+i+'.png'));
 const final=await frames('reopen',times);
 const diff2=references.map((v,i)=>delta(v,final[i]));note('reopened',{diff:diff2});
 if(profile!=='overlay')assert.ok(diff2.every(v=>v.mean<4&&v.changed<.03));
 else assert.ok(diff2[2].changed>.03);
 if(paired)await pairedDeliveries(paired);
 await close();
 const a=await ae('state');assert.equal(a.projectPath,aepPath);assert.equal(a.dirty,false);
 await ae('close-test',{projectPath:aepPath});
 assert.equal((await ae('state')).readiness,'emptyProject');assert.equal(meta.sha256,snapshot(meta.projectPath).sha256);
 note('done',{profile,linked:placed.length,videoAndAudioVerified:true});
}


async function addMotionAndControl(change,compId,layerId,plateId){
 const label={compId,layerId};
 const animator=await change('text','addTextAnimator',{...label,name:'Reveal type',values:{opacity:20},selector:{units:'percent',start:0,end:0}});
 const pathToEnd=[{matchName:'ADBE Text Properties'},{matchName:'ADBE Text Animators'},
  {matchName:'ADBE Text Animator',index:animator.index},{matchName:'ADBE Text Selectors'},
  {matchName:'ADBE Text Selector',index:animator.selectorIndex},{matchName:'ADBE Text Percent End'}];
 await change('property','editKeys',{...label,path:pathToEnd,mode:'merge',range:[0,.8],keys:[{at:0,value:100},{at:.8,value:0}]});
 const plate={compId,layerId:plateId};
 for(let n=0;n<2;n++)await change('layer','addEffect',{...plate,matchName:'ADBE Slider Control',name:'Twin'});
 const effect=k=>[{matchName:'ADBE Effect Parade'},{matchName:'ADBE Slider Control',occurrence:k},{matchName:'ADBE Slider Control-0001'}];
 const readValue=async k=>(await ae('property',{action:'readProperty',projectPath:aepPath,...plate,path:effect(k)})).value.stored;
 const prior=await readValue(1);assert.equal(await readValue(2),prior);
 const preview=await ae('property',{action:'setProperty',phase:'preview',projectPath:aepPath,...plate,path:effect(2),value:71});
 assert.ok(preview.preview);assert.equal(await readValue(2),prior);
 await change('property','setProperty',{...plate,path:effect(2),expectedValue:prior,value:71});
 const first=await readValue(1),second=await readValue(2);
 assert.equal(first,prior);assert.equal(second,71);
 const words=await ae('text',{action:'inspectText',projectPath:aepPath,...label,at:.85});
 assert.equal(words.text,'أهلاً يا Sky ١٢٣ 456');
 note('integrated-title',{compId,layerId,plateId,first,second,wordingVerified:true});
}

function compareDeliveries(outputs){
 const times=[.25,1.25,4.25,4.75,5.25],probe=f=>JSON.parse(cp.execFileSync(path.resolve(box,cfg.ffprobe),
  ['-v','error','-select_streams','v:0','-show_streams','-of','json',f],{windowsHide:true,timeout:30000})).streams[0];
 assert.equal(outputs.length,2);
 const means=[];
 for(const result of outputs){
  const {width,height,outputPath}=result,video=probe(outputPath);
  assert.equal(video.width,width);assert.equal(video.height,height);
  assert.equal(video.avg_frame_rate,'60/1');assert.equal(+video.nb_frames,360);
  assert.equal(require('node:crypto').createHash('sha256').update(fs.readFileSync(outputPath)).digest('hex'),result.sha);
  const diffs=times.map((t,i)=>{
   const ref=local('reopen-'+i+'.png'),basis=probe(ref);
   assert.equal(basis.color_primaries,'bt709');assert.equal(basis.color_transfer,'bt709');
   // The fixture is SDR Rec.709. A tagged output must agree with it.
   // For an untagged MP4 report the explicit comparison assumption.
   assert.ok(!video.color_space||['unknown','bt709'].includes(video.color_space),'COLOR_SPACE_MISMATCH');
   const filter=(width>height?'crop=404:720:(iw-404)/2:0,':'')+'scale=180:320:flags=area:in_color_matrix=bt709';
   const pixels=cp.execFileSync(ff,['-nostdin','-v','error','-xerror','-ss',String(t),'-i',outputPath,'-frames:v','1','-vf',filter,
     '-pix_fmt','rgb24','-f','rawvideo','-'],{windowsHide:true,timeout:30000});
   const raw=bytes(ref);assert.equal(pixels.length,raw.length);
   return pixels.reduce((sum,v,k)=>sum+Math.abs(v-raw[k]),0)/raw.length;
  });
  means.push(...diffs);
  note('reference-samples',{tag:result.tag,times,diffs,matrix:'bt709',declared:video.color_space||'unknown'});
 }
 assert.ok(means.every(v=>v<12),'DELIVERY_FRAME_REVIEW_REQUIRED');
}

async function pairedDeliveries(parent,saved){
 const outRoot=fs.realpathSync(parent);
 assert.ok(outRoot!==path.parse(outRoot).root&&!policy.inside(box,outRoot));
 const dir=saved?fs.realpathSync(saved.dir):fs.mkdtempSync(path.join(outRoot,'dl-proof-'));
 assert.ok(path.dirname(dir)===outRoot&&/^dl-proof-[a-zA-Z0-9]+$/.test(path.basename(dir))&&!fs.readdirSync(dir).length);
 const {Client}=use('../Mcp/node_modules/@modelcontextprotocol/sdk/dist/cjs/client/index.js');
 const {StdioClientTransport}=use('../Mcp/node_modules/@modelcontextprotocol/sdk/dist/cjs/client/stdio.js');
 const sdk=new Client({name:'sk-test-handoff',version:'1.0.0'});
 const env=Object.fromEntries(['APPDATA','LOCALAPPDATA','SystemRoot','ProgramFiles','USERPROFILE','TEMP','TMP','Path'].filter(k=>process.env[k]).map(k=>[k,process.env[k]]));
 const pipe=new StdioClientTransport({command:process.execPath,args:[path.join(box,'The bridge/Mcp/server.cjs')],env,stderr:'pipe'});
 const cli=(cmd,p)=>{
  const r=cp.spawnSync(process.execPath,[path.join(box,'The bridge/shared/cli.cjs'),cmd,'--stdin'],{windowsHide:true,input:JSON.stringify(p),encoding:'utf8',timeout:210000});
  if(!r.stdout)throw Error(r.error?.message||'NO_CLI_RESPONSE');
  const result=JSON.parse(r.stdout);fs.appendFileSync(local('delivery-receipts.ndjson'),JSON.stringify(result)+'\n');
  return result;
 };
 const state=await tr.state('pr');
 assert.equal(state.projectPath,projectPath);assert.equal(state.sessionId,prId);assert.equal(state.sequenceId,target.sequenceId);
 const bound={...target,sessionId:prId,documentId:state.documentId};
 const plan={action:'pr.project.save',input:{},operationId:op+'-handoff',target:bound,return:'summary'};
 if(!saved)try{
  await sdk.connect(pipe);
  const reply=await sdk.callTool({name:'adobe_execute',arguments:plan});
  const r=JSON.parse(reply.content[0].text);
  assert.equal(r.status,'success',r.code);
  assert.ok(r.last.savedRevision&&r.last.savedRevision===snapshot(projectPath).sha256);
 }finally{await sdk.close()}
 const onDisk=snapshot(projectPath),originalTimeline=await timeline();
 const repeated=cli('execute',plan);
 assert.ok(repeated.status==='success'&&repeated.replayed&&repeated.last.savedRevision===onDisk.sha256);
 assert.deepEqual(snapshot(projectPath),onDisk);
 assert.equal(originalTimeline.revision,(await timeline()).revision);
 note('mcp-to-cli',{id:plan.operationId,dir,sha:onDisk.sha256,replayed:true,keptFileStamp:true});
 const inventory=read(local('before.json')).items;
 const clips=inventory.filter(x=>x.type==='video'&&x.track===0);
 assert.equal(clips.length,4);
 let three=0;
 for(const v of clips){
  const linked=await pr('timeline-items',{action:'resolve-linked-clips',target,nodeId:v.nodeId});
  const expected=inventory.filter(x=>x.type==='audio'&&x.startTicks===v.startTicks&&x.endTicks===v.endTicks).map(x=>x.nodeId).sort();
  assert.deepEqual(linked.items.filter(x=>x.type==='audio').map(x=>x.nodeId).sort(),expected);
  assert.ok(expected.length===1||expected.length===3);
  if(expected.length===3)three++;
 }
 assert.equal(three,2);note('verified-native-links',{oneTrack:clips.length-three,threeTracks:three});
 const hash=f=>require('node:crypto').createHash('sha256').update(fs.readFileSync(f)).digest('hex');
 const aehash=hash(aepPath);
 const presets=path.join(path.dirname(tr.session('pr').owner.exePath),'MediaIO/systempresets/4E49434B_48323634');
 const outputs=[];
 policy.grant(dir,['export']);
 try{
  for(const [tag,preset,width,height] of [['Portrait','00 - Match Source - High bitrate',1080,1920],
      ['Landscape','High Quality 720 HD',1280,720]]){
   const outputPath=path.join(dir,tag+'.mp4'),presetPath=path.join(presets,preset+'.epr');
   const id=op+'-'+tag,expected={width,height,audioChannels:2,videoStreams:1,audioStreams:1,videoCodec:'h264'};
   const plan={action:'pr.export.start',operationId:id,target:bound,input:{presetPath,presetSha256:hash(presetPath),
     outputPath,range:{kind:'full'},expect:expected},return:'summary'};
   save(local('deliver-'+tag+'.json'),plan);
   pause();let r=cli('execute',plan);
   for(let k=0;k<16&&r.status==='pending';k++)r=cli('operations',{id,action:'wait',projectPath,waitMs:18000});
   assert.equal(r.status,'success',r.code);assert.equal(r.last.sha256,hash(outputPath));
   assert.equal(cli('execute',plan).replayed,true);
   const probed=JSON.parse(cp.execFileSync(path.resolve(box,cfg.ffprobe),['-v','error','-show_streams','-of','json',outputPath],
    {windowsHide:true,timeout:60000})).streams;
   const v=probed.find(x=>x.codec_type==='video'),a=probed.find(x=>x.codec_type==='audio');
   assert.equal(v.width,width);assert.equal(v.height,height);assert.equal(a.channels,2);
   assert.ok(Math.abs(+v.duration-6)<.05);
   const mix=cli('execute',{action:'local.media.inspect-mix',input:{sourcePath:outputPath,expect:{channels:2}},return:'summary'});
   assert.equal(mix.status,'success');assert.equal(mix.last.matches,true);assert.ok(Number.isFinite(mix.last.integratedLufs));
   const result={tag,frames:v.nb_frames,width,height,channels:a.channels,sha:r.last.sha256,
     lufs:mix.last.integratedLufs,peak:mix.last.truePeakDbtp,outputPath};
   note('delivery',result);outputs.push(result);
  }
  assert.equal(hash(aepPath),aehash);assert.equal((await timeline()).revision,originalTimeline.revision);
  assert.equal(snapshot(projectPath).sha256,onDisk.sha256);
  compareDeliveries(outputs);
  note('paired',{outputs:outputs.length,verifiedLinks:4,threeTrackClips:three});
 }finally{policy.grant(dir,[],true)}
}

async function changeTitle(result,link,before,times){
 const compId=result.afterEffects.compId;
 let turn=0;
 const change=async(route,action,body)=>{
  const s=await ae('state');assert.equal(s.projectPath,aepPath);
  return ae(route,{action,projectPath:aepPath,expectedRevision:s.revision,operationId:op+'-update-'+(++turn),...body});
 };
 const labels=await change('layer','addLayers',{compId,layers:[
  {kind:'rectangle',name:'Plate',position:[540,960],size:[940,480],color:[.12,.07,.6],start:0,end:1},
  {kind:'text',name:'Mixed',text:'أهلاً يا Sky ١٢٣ 456',position:[540,960],fontSize:66,color:[1,1,1],start:0,end:1}]});
 const [plateId,layerId]=labels.layerIds;
 await change('text','updateText',{compId,layerId,values:{direction:'rtl',fontCapsOption:'normal',justification:'center',fontSize:66}});
 const shape={closed:true,vertices:[[-386,-173],[386,-173],[386,173],[-386,173]],inTangents:[[0,28],[-28,0],[0,-28],[28,0]],
  outTangents:[[28,0],[0,28],[-28,0],[0,-28]]};
 const made=await change('mask','addMask',{compId,layerId:plateId,name:'Reveal',mode:'ADD',geometry:shape,opacity:100,feather:[1,1],color:[1,0,0]});
 await change('property','editKeys',{compId,layerId:plateId,path:[{matchName:'ADBE Mask Parade'},{matchName:'ADBE Mask Atom',index:made.maskIndex},{matchName:'ADBE Mask Shape'}],
  mode:'add',range:[0,.9],keys:[{at:0,value:shape,interpolation:'LINEAR'},{at:.9,value:{...shape,vertices:shape.vertices.map(([x,y])=>[x+38,y])},interpolation:'LINEAR'}]});
 if(paired)await addMotionAndControl(change,compId,layerId,plateId);
 await change('project','save',{});
 const refresh=await request('pr','timeline-items',{action:'refresh-dynamic-link',target,nodeId:link.nodeId,sourcePath:aepPath},false);
 note('refresh',{success:refresh.refreshRequested,code:refresh.code});
 for(let i=1;i<=4;i++){
  await sleep(i*1000);
  const after=await frames('updated-'+i,[times[2]]);
  const diff=delta(before[2],after[0]);note('update',{i,...diff});
  if(diff.changed>.03)return;
 }
 throw Error('DYNAMIC_LINK_FRAME_NOT_REFRESHED');
}
async function slipLinked(link,check,confirmed=null){
 const {nodeId}=link;
 for(const [i,offset] of [60,-60,-60,60].entries()){
  let change=i===0?confirmed:null;
  if(!change){
  const speed=await pr('precision',{action:'inspect-speed',target,nodeId});
  change=await pr('precision',{action:'slip-video',nodeId,target,frames:offset,operationId:op+'-slip-'+i,previewRevision:speed.previewRevision});
  }
  assert.equal(change.clip.inTicks,String([2,1,0,1][i]*254016000000));
  assert.equal(change.clip.startTicks,link.startTicks);
  const current=(await timeline()).items.find(v=>v.nodeId===nodeId);
  assert.equal(current.startTicks,link.startTicks);
  assert.equal(current.endTicks,link.endTicks);
  const before=await pr('timeline-items',{action:'resolve-linked-clips',nodeId,target});
  assert.equal(before.items.filter(x=>x.type==='audio').length,3);
  if(profile==='handles'){
   const [frame]=await frames('slip-'+i,[7.2]);
   const changePixels=delta(frame,read(local('before-png.json'))[1]).changed;
   assert.ok(i%2?changePixels<.03:changePixels>.08);
   note('slipped-frame',{i,changePixels});
  }
  note('slip',{frames:offset,inTicks:change.clip.inTicks,alreadyApplied:!!confirmed&&i===0});
 }
 await check(await timeline());
}
main().catch(e=>{note('failed',{problem:e.message.slice(0,320),where:e.stack?.split('\n').slice(-4)});process.exitCode=1}).finally(tr.close);
