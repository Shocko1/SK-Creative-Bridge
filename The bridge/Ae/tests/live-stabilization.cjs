'use strict';
// Isolated live probe. Only use after an empty AE session and a quiet desktop are verified.
const path=require('node:path'),assert=require('node:assert/strict'),fs=require('node:fs'),crypto=require('node:crypto');
const {execFileSync}=require('node:child_process'),{setTimeout:delay}=require('node:timers/promises');
const {context}=require('./live-deep.cjs'),tr=require('../../shared/transport.cjs');
const quiet=require('../../shared/quiet-boundary.cjs'),motion=require('../src/motion.cjs');
const root=path.resolve(__dirname,'../../..'),py=path.resolve(__dirname,'../env/Scripts/python.exe');
const ff=path.resolve(root,JSON.parse(fs.readFileSync(path.join(root,'Tools','tools.json'),'utf8').replace(/^\uFEFF/,'')).ffmpeg);
const sha=file=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
async function main(){
 const [mode='native',profile='shaky']=process.argv.slice(2);
 assert.ok(['native','viewer','editable'].includes(mode)&&['shaky','steady','black','break'].includes(profile));
 const verify=async()=>{
  const code=await quiet.desktopCheck();if(code)throw Error(code);
  const owner=tr.session('ae').owner;
  const v=JSON.parse(execFileSync(path.join(root,'Tools/In use/Python/python.exe'),['-I','-B',path.join(root,'The bridge/shared/quiet_launch.py'),'ae','--inspect','--expected-pid',String(owner.pid)],{windowsHide:true,encoding:'utf8'}));
  if(v.pid!==owner.pid||v.version!==owner.build||v.status!=='success'||!v.minimized||v.blockingDialog||!v.hooksReleased||
    !['outside-editor','offscreen-owned','hidden','iconic'].includes(v.foregroundKind))throw Error('AE_MINIMIZED_REQUIRED');
 };
 await verify();
 const resume=process.argv[4],t=context('warp-'+mode+'-'+profile,resume);
 const probe=(arg,op='measure')=>JSON.parse(execFileSync(py,['-I','-B','-X','utf8',path.join(__dirname,'measure_stabilization.py'),op,t.dir,profile,arg],{windowsHide:true,encoding:'utf8'}));
 const {source,frames}=resume?{source:path.join(t.dir,'test.mp4'),frames:[0,2,5,9,14,19,22,26,31,37,41,46,51,54,57,59]}:probe(ff,'generate');
 const stamp=sha(source);
 let correction;
 if(mode==='editable'){
    const outputPath=path.join(t.dir,'solution.json');
    try{
       if(resume){
          const solved=JSON.parse(fs.readFileSync(outputPath,'utf8'));
          assert.equal(solved.sourceSha256,stamp);
          correction={outputPath,mode:solved.mode,solutionSha256:sha(outputPath),requiresReview:true};
       }else correction=await motion.run('stabilize-2d',{sourcePath:source,outputPath});
    }
    catch(e){if(profile==='black'&&e.message==='INSUFFICIENT_TEXTURE'||profile==='break'&&e.message==='CUT_OR_TRACK_LOSS_AT_FRAME_24'){
       t.note('rejected',{profile,reason:e.message});return}
     throw e}
    t.note('solution',{mode:correction.mode,review:correction.requiresReview});
    if(['black','break'].includes(profile))throw Error('EXPECTED_REJECTION');
    if(profile==='steady'){assert.equal(correction.mode,'steady');t.note('steady',{noChange:true});return}
 }
 let compId,layerId,prior,applied=false;
 if(resume){
   const events=fs.readFileSync(path.join(t.dir,'evidence.ndjson'),'utf8').trim().split('\n').map(s=>JSON.parse(s));
   const pin=events.find(x=>x.event==='target');assert.equal(pin.stamp,stamp);
   prior=events.find(x=>x.event==='measured'&&x.prefix==='input');assert.ok(prior);
   const last=events.findLast(x=>x.revision!=null);
   applied=events.some(x=>x.event==='started'&&x.added===true);
   const observed=await tr.state('ae');
   if(applied){
     if(mode==='editable'||events.some(x=>x.event==='measured'&&x.prefix==='output'))throw Error('UNSUPPORTED_TEST_RESUME');
     const snapshot=JSON.parse(fs.readFileSync(path.join(t.dir,'observed.json'),'utf8'));
     const status=await tr.request('ae','/layer',{projectPath:t.projectPath,action:'stabilizationStatus',compId:pin.compId,layerId:pin.layerId},observed.sessionId);
     assert.equal(status.status,'success');assert.deepEqual(status.stabilization.target,snapshot.target);
     assert.equal(status.revision,observed.revision);
   }
   await t.resumeTest(applied?observed.revision:last.revision);
   compId=pin.compId;layerId=pin.layerId;
 }else{
 await t.begin();
 const items=await t.set('project','importMedia',{sources:[source]});
 compId=await t.comp('SK movement '+profile,2);
 const created=await t.set('layer','addItemLayer',{itemId:items.items[0].items[0].id,compId});
 layerId=created.createdLayerId;
 await t.save();
 t.note('target',{layerId,compId,stamp});
 }
 const ref={layerId,compId};
 const measure=async prefix=>{
   await verify();
   for(const i of frames){
    if(i===0||i===26||i===46){const blocked=await quiet.desktopCheck();if(blocked)throw Error(blocked)}
    const outputPath=path.join(t.dir,prefix+'-'+i+'.png');
    await t.set('preview','preview',{compId,outputPath,at:i/30});
   }
   const r=probe(prefix);t.note('measured',{prefix,...r});return r;
 };
 const info=async tag=>{
   const {stabilization:s}=await t.call('layer','stabilizationStatus',{...ref,verifySource:true});
   fs.writeFileSync(path.join(t.dir,tag+'.json'),JSON.stringify(s,null,2),{flag:'wx'});
   t.note('inspection',{tag,analysis:s.state,viewer:s.viewerActive,count:s.controls.length});
   return s;
 };
 const before=prior||await measure('input');
 if(!applied&&(await t.state()).dirty)await t.save();
 if(applied){
   await info('resume-analysis');
 }else if(mode!=='editable'){
   const initial=await info(resume?'resumed-before':'before');
   assert.equal(initial.state,'missing');
   await verify();
   const r=await t.set('layer','stabilizeLayer',{...ref,openViewer:mode==='viewer',...(mode==='viewer'?{settings:{result:1,smoothness:25,method:2,framing:3}}:{})});
   assert.equal(r.effectAdded,true);
   assert.equal(r.stabilization.analysisVerified,false);
   t.note('started',{added:r.effectAdded,viewer:r.stabilization.viewerActive,checkpoint:!!r.checkpointId});
   const observed=await info('started');
   if(mode==='viewer'){
    for(const [suffix,value] of [['0019',1],['0020',25],['0028',2],['0022',3]])
     assert.equal(observed.controls.find(c=>c.id.endsWith('-'+suffix)).value,value);
   }
   // Release the host between samples. No completion claim from timing or a static control.
   let unchanged=0,lastRevision=0;
   for(let sample=1;sample<=9&&unchanged<3;sample++){
    await delay(5000);
    const s=await t.call('layer','stabilizationStatus',ref);
    assert.equal(s.stabilization.target.path.toLowerCase(),source.toLowerCase());
    unchanged=s.revision===lastRevision?unchanged+1:0;lastRevision=s.revision;
   }
   await info('observed');
   if(unchanged<3)throw Error('UNVERIFIED_NATIVE_ANALYSIS');

 }else{
   const r=await t.set('layer','applyMotionSolution',{...ref,sourcePath:source,solutionPath:correction.outputPath,solutionSha256:correction.solutionSha256});
   assert.equal(r.mode,'similarity');assert.ok(Object.values(r.counts).every(n=>n>0));
   t.note('control',{layerId:r.createdLayerId,counts:r.counts});
 }
 const first=await measure('output');
 let fingerprint;
 if(mode!=='editable')fingerprint=(await info('savepoint')).fingerprint;
 await t.reopen();
 assert.equal(sha(source),stamp);
 const after=await measure('restored');
 if(mode!=='editable'){
   const restored=await info('restored');
   assert.ok(fingerprint&&restored.fingerprint===fingerprint,'STABILIZATION_CHANGED_ON_REOPEN');
   if(profile==='shaky'){
     await t.set('layer','updateLayer',{...ref,values:{outPoint:1.5}});
     const {stabilization:changed}=await t.call('layer','stabilizationStatus',{...ref,expectedFingerprint:fingerprint});
     assert.equal(changed.state,'invalidated');
     t.note('invalidated',{reason:'duration',verified:true});
     await t.set('layer','updateLayer',{...ref,values:{outPoint:2}});
   }
 }
 const verdict=!!before.usable&&[first,after].every(m=>m.usable&&m.maxZoom<=1.15&&m.localError95Px<=1.5&&
 (profile==='steady'?m.jitterRmsPx<=.6:m.jitterRmsPx<before.jitterRmsPx*.45&&m.panErrorPx<=4));
 const unchanged=frames.filter(n=>sha(path.join(t.dir,'restored-'+n+'.png'))===sha(path.join(t.dir,'output-'+n+'.png'))).length;
 t.note('result',{mode,profile,verdict,unchanged,samples:frames.length});
 if((await t.state()).dirty)await t.save();
 await t.close();
 if(mode==='editable'&&!verdict)throw Error('NO_MEASURED_IMPROVEMENT');
}
main().catch(e=>{console.error(e.stack.split('\n').slice(0,6).join('\n'));process.exitCode=1}).finally(tr.close);
