'use strict';
// Run explicitly with an empty AE session. Never replaces an existing project or output.
// Each profile is independent and leaves evidence in its own disposable job.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const tr=require('../../shared/transport.cjs'),jobs=require('../../shared/workspace.cjs'),{performance}=require('node:perf_hooks');
const {execFileSync}=require('node:child_process');
const root=jobs.toolbox;
const sha=file=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
function context(mode,resume){
 const scratch=jobs.physical(path.join(root,'One time use things'));
 if(resume&&(!/^warp-(native|viewer|editable)-(shaky|steady|break|black)$/.test(mode)||
    !new RegExp('^ae-'+mode+'-[a-zA-Z0-9]{6}$').test(resume)))throw Error('INVALID_TEST_RESUME');
 const dir=resume?fs.realpathSync(path.join(scratch,resume)):fs.mkdtempSync(path.join(scratch,'ae-'+mode+'-'));
 if(!jobs.equal(path.dirname(dir),scratch)||resume&&path.basename(dir)!==resume)throw Error('INVALID_TEST_DIRECTORY');
 const file=path.join(dir,'evidence.ndjson'),projectPath=path.join(dir,'SK Test.aep'),base=path.basename(dir);
 let revision,counter=0,session;
 const note=(event,fields={})=>{
  const text=JSON.stringify({event,time:new Date().toISOString(),...fields});
  fs.appendFileSync(file,text+'\n');console.log(text);
 };
 async function state(){
  const row=await tr.request('ae','/state',undefined,session,12000);
  assert.equal(row.status,'success',row.code);
  return row;
 }
 async function call(route,action,p={},save=false){
  const payload={projectPath,action,...p};
  if(save){
   payload.operationId=base+'-'+(++counter)+'-'+action;
   if(revision!=null)payload.expectedRevision=revision;
  }
  const start=performance.now();
  const dispatch=()=>tr.request('ae','/'+route,payload,session,180000);
  const guarded=route==='close-test'||route==='project'&&['create','open','importProject','importMedia'].includes(action)||action==='stabilizeLayer'||action==='trackCamera';
  const a=guarded?await require('../../shared/quiet-boundary.cjs').guarded('ae',dispatch):await dispatch();
  if(guarded){
   note('window',{step:action||route,...a.window});
   if(a.dispatched===false||a.window?.status!=='success'||!a.window.minimized||!a.window.hooksReleased)
    throw Error(a.code||a.window?.code||'WINDOW_NOT_VERIFIED');
  }
  if(a.status!=='success')throw Error(a.code||'UNEXPECTED_STATUS_'+action);
  if(a.afterRevision!=null||a.revision!=null)revision=a.afterRevision??a.revision;
  note(action||route,{ms:Math.round(performance.now()-start),revision,stage:a.persistence});
  return a;
 }
 const set=(route,act,body)=>call(route,act,body,true);
 async function begin(){
  session=tr.session('ae').id;
  const s=await state();
  if(s.projectPath||s.items!==0||s.dirty!==false||!s.fileAccess||s.readiness!=='emptyProject')throw Error('EMPTY_AE_REQUIRED');
  note('begin',{profile:mode,dir,version:s.appVersion});
  await set('project','create',{testOnly:true});
 }
 async function resumeTest(expectedRevision){
  if(!resume)throw Error('TEST_ID_REQUIRED');
  session=tr.session('ae').id;const s=await state();
  if(!jobs.equal(s.projectPath,projectPath)||s.revision!==expectedRevision||s.readiness!=='projectOpen')throw Error('TEST_TARGET_CHANGED');
  revision=s.revision;counter=1000+fs.readFileSync(file,'utf8').split('\n').length*100;
  note('resume',{revision,dir});
 }
 async function save(){
  await set('project','save');
  const s=await state();assert.ok(jobs.equal(s.projectPath,projectPath)&&s.dirty===false);
  assert.equal(revision,s.revision);return sha(projectPath);
 }
 async function close(){
  const s=await state();
  if(!s.projectPath||!jobs.equal(s.projectPath,projectPath)||s.dirty!==false||s.revision!==revision)throw Error('CLOSE_TEST_GUARD');
  await call('close-test',undefined);
  assert.equal((await state()).readiness,'emptyProject');
 }
 async function reopen(){
  const sig=await save();await close();await call('project','open');
  const s=await state();revision=s.revision;assert.equal(sha(projectPath),sig);
  assert.ok(jobs.equal(s.projectPath,projectPath));note('reopened',{revision});
 }
 const comp=async(name,duration=4)=> (await set('composition','addComposition',{composition:{name,width:640,height:360,fps:30,duration}})).composition.id;
 const layers=async(compId,list)=>(await set('layer','addLayers',{compId,layers:list})).layerIds;
 const frame=async(compId,name,at=0)=>{
  const outputPath=path.join(dir,name+'.png');
  const result=await set('preview','preview',{compId,outputPath,at});
  assert.ok(result.bytes>20);
  const ff=path.resolve(root,JSON.parse(fs.readFileSync(path.join(root,'Tools','tools.json'),'utf8').replace(/^\uFEFF/,'')).ffmpeg);
  const bytes=execFileSync(ff,['-v','error','-nostdin','-i',outputPath,'-pix_fmt','rgba','-f','rawvideo','-'],{windowsHide:true,maxBuffer:3e6});
  assert.equal(bytes.length,640*360*4);note('frame',{name,png:result.bytes,sha256:sha(outputPath)});
  return bytes;
 };
 return {dir,base,projectPath,note,call,set,begin,comp,layers,save,close,reopen,frame,state,resumeTest,get session(){return session;}};
}
const plate=(color,duration=4)=>({kind:'rectangle',name:'Plate',position:[320,180],size:[636,356],color,start:0,end:duration});
const text=(str,duration=4)=>({kind:'text',name:'Label',position:[320,182],text:str,fontSize:40,color:[1,1,1],start:0,end:duration});
const opacity=[{matchName:'ADBE Transform Group'},{matchName:'ADBE Opacity'}];
async function movement(t){
 const compId=await t.comp('Motion',101),[layerId]=await t.layers(compId,[{kind:'null',name:'Keys',start:0,end:101,position:[320,180]}]);
 const target={compId,layerId,path:opacity},keys=Array.from({length:3000},(_,i)=>({at:i/30,value:i%100}));
 const start=performance.now();
 const data=await t.set('property','editKeys',{...target,mode:'merge',keys,range:[0,100]});
 assert.equal(data.keyCount,3000);
 assert.equal(data.storedDifferences.length,0);
 t.note('timing',{keys:data.keyCount,bulk:data.bulk,ms:Math.round(performance.now()-start)});
 await t.reopen();
 const s=await t.state();
 for(let i=0;i<3000;i+=300){
  const r=await t.call('property','readKeys',{...target,offset:i,limit:300,expectedRevision:s.revision});
  assert.equal(r.keys.length,300);assert.equal(r.total,3000);
  for(let k=0;k<r.keys.length;k++){
   const a=r.keys[k],b=keys[i+k];
   assert.ok(Math.abs(a.at-b.at)<1e-6);assert.equal(a.value,b.value);
  }
 }
 t.note('all-keys-verified',{count:keys.length});
}


async function visuals(t){
 const compId=await t.comp('Title');
 const words='أهلاً يا Sky ١٢٣ 456';
 const fonts=await t.call('text','fonts',{query:'ArialMT',limit:10});
 const face=fonts.items.filter(x=>x.font==='ArialMT'&&!x.substitute);
 const [plateId,layerId]=await t.layers(compId,[plate([0.05,0.1,0.25]),{...text(words),...(face.length===1?{font:face[0].font}:{})}]);
 const label={compId,layerId},background={compId,layerId:plateId};
 const title=await t.set('text','updateText',{...label,values:{direction:'rtl',fontCapsOption:'normal',justification:'center',fontSize:37}});
 assert.equal(title.after.text,words);
 assert.notEqual(title.style.substituted,true);
 t.note('type',{font:title.after.font,bounds:title.bounds});
 let mask={closed:true,vertices:[[-245,-105],[245,-105],[245,105],[-245,105]],
  inTangents:[[0,25],[-25,0],[0,-25],[25,0]],outTangents:[[25,0],[0,25],[-25,0],[0,-25]]};
 const made=await t.set('mask','addMask',{...background,name:'test',mode:'ADD',geometry:mask,opacity:100,feather:[1,1],color:[1,0,0]});
 const shift={...mask,vertices:mask.vertices.map(([x,y])=>[x+36,y])};
 const maskPath=[{matchName:'ADBE Mask Parade'},{matchName:'ADBE Mask Atom',index:made.maskIndex},{matchName:'ADBE Mask Shape'}];
 await t.set('property','editKeys',{...background,path:maskPath,mode:'add',range:[0,2],
  keys:[{at:0,value:mask,interpolation:'LINEAR'},{at:2,value:shift,interpolation:'LINEAR'}]});
 const maskRead=await t.call('mask','masks',{...background,at:1});
 assert.equal(maskRead.items[0].keyCount,2);assert.ok(Math.abs(maskRead.items[0].geometry.vertices[0][0]+227)<0.03);
 const marker=async(at,comment)=>t.set('layer','editMarker',{...label,at,mode:'add',values:{comment,duration:0.01,chapter:'Keep'}});
 await marker(0.25,'One');await marker(0.5,'Two');
 await t.set('layer','editMarker',{...label,at:0.25,mode:'update',expectedComment:'One',values:{comment:'Changed'}});
 const animator=await t.set('text','addTextAnimator',{...label,name:'Title reveal',values:{opacity:20},selector:{units:'percent',start:0,end:0}});
 const pathToEnd=[{matchName:'ADBE Text Properties'},{matchName:'ADBE Text Animators'},
  {matchName:'ADBE Text Animator',index:animator.index},{matchName:'ADBE Text Selectors'},
  {matchName:'ADBE Text Selector',index:animator.selectorIndex},{matchName:'ADBE Text Percent End'}];
 await t.set('property','editKeys',{...label,path:pathToEnd,mode:'merge',range:[0,1],keys:[{at:0,value:100},{at:1,value:0}]});
 const a=await t.frame(compId,'early',0);
 await t.reopen();
 const b=await t.frame(compId,'title',1);
 const index=(x,y)=>(y*640+x)*4;
 assert.ok(a[index(8,8)+3]===0&&b[index(340,90)+3]>220);
 let pixels=0;
 for(let y=110;y<240;y++)for(let x=70;x<570;x++)if(b[index(x,y)]-a[index(x,y)]>40)pixels++;
 assert.ok(pixels>40);
 const m=await t.call('layer','markers',label);
 assert.deepEqual(m.items.map(v=>[v.comment,v.chapter]),[['Changed','Keep'],['Two','Keep']]);
 const restored=await t.call('text','inspectText',{...label,at:1});assert.equal(restored.text,words);
 const keys=await t.call('property','readKeys',{...background,path:maskPath});assert.equal(keys.total,2);
 t.note('visuals-verified',{changedPixels:pixels,markers:m.total,maskKeys:keys.total});
}
async function effects(t){
 const compId=await t.comp('Controls'),[layerId]=await t.layers(compId,[plate([1,0.2,0.1])]),target={compId,layerId};
 for(let i=0;i<2;i++)await t.set('layer','addEffect',{...target,matchName:'ADBE Slider Control',name:'Twin'});
 const selector=k=>[{matchName:'ADBE Effect Parade'},{matchName:'ADBE Slider Control',occurrence:k},{matchName:'ADBE Slider Control-0001'}];
 const read=async i=>(await t.call('property','readProperty',{...target,path:selector(i)})).value.stored;
 const prior=await read(1);
 const preview=await t.call('property','setProperty',{...target,path:selector(2),value:71,phase:'preview'});
 assert.equal(preview.preview,true);assert.equal(await read(2),prior);
 await t.set('property','setProperty',{...target,path:selector(2),value:71,expectedValue:prior});
 await t.set('layer','editEffect',{...target,mode:'update',index:2,expectedName:'Twin',matchName:'ADBE Slider Control',values:{name:'Other'}});
 await t.set('property','expressionTemplate',{...target,path:selector(2),mode:'posterize',frameRate:12});
 await t.reopen();
 assert.equal(await read(1),prior);assert.equal(await read(2),71);
 const result=await t.call('property','inspectExpression',{...target,path:selector(2)});
 assert.equal(result.enabled,true);assert.equal(result.expressionError,'');
 t.note('effects-verified',{first:prior,second:71});
}
async function template(t){
 const compId=await t.comp('Plate'),[layerId]=await t.layers(compId,[plate([1,0.5,0])]);
 await t.set('composition','nameTemplate',{compId,name:'Plate'});
 const result=await t.set('composition','addTemplateControl',{compId,layerId,path:opacity,name:'Visibility'});
 assert.equal(result.template.count,1);
 await t.save();
 const outputPath=path.join(t.dir,'Plate.mogrt');
 const out=await t.set('composition','exportTemplate',{compId,outputPath});
 assert.ok(out.archive.definition);
 t.note('mogrt-verified',{entries:out.archive.entries,bytes:out.archive.size,sha256:sha(outputPath)});
}
async function preset(t){
 const host=require('../../shared/adobe-discovery.cjs'),selected=host.select(host.discover(),'ae');
 const dir=path.join(path.dirname(selected.path),'Presets');
 const options=fs.readdirSync(dir,{recursive:true}).filter(x=>path.basename(x)==='Fade In.ffx');
 assert.equal(options.length,1);
 const presetPath=path.join(dir,options[0]);
 const compId=await t.comp('One layer only'),[a,b]=await t.layers(compId,[text('A'),text('B')]);
 const proof=await t.set('layer','applyPreset',{compId,layerId:b,at:0.5,presetPath,presetSha256:sha(presetPath)});
 assert.ok(proof.selectionRestored&&proof.timeRestored);
 await t.reopen();
 const tree=async layerId=>(await t.call('property','inspectTree',{compId,layerId,depth:10,limit:500})).items.filter(k=>k.keyCount>0);
 const before=await tree(a),after=await tree(b);
 assert.equal(before.length,0);assert.ok(after.length);
 t.note('preset-verified',{first:before.length,second:after.length});
}


async function targets(t,parallel=false){
 const ids=[];
 for(let i=0;i<2;i++){
  const {item}=await t.set('project','createFolder',{name:i?'Blue':'Red'}),compId=await t.comp('Twin');
  const placed=await t.set('project','updateItem',{itemId:compId,folderId:item.id});assert.equal(placed.item.parentId,item.id);
  await t.layers(compId,[plate(i?[0,0,1]:[1,0,0]),text(i?'2':'1')]);ids.push(compId);
 }
 const compId=ids[1],row=await t.set('composition','createRenderTarget',{compId});
 assert.equal(row.templates.enabled,false);assert.equal(row.templates.compId,compId);
 t.note('templates',row.templates);
 const {queueIndex,outputModules,renderTemplates}=row.templates;
 await t.reopen();
 const q=await t.call('composition','renderTemplates',{compId,queueIndex});
 assert.equal(q.templates.compId,compId);
 const frame=await t.frame(compId,'control',0.5);
 const pixel=(640*30+30)*4;
 assert.ok(frame[pixel+2]>200&&frame[pixel]<20);
 const module=outputModules.find(n=>n==='PNG Sequence')||outputModules.find(n=>/^PNG\b.+/i.test(n))||outputModules.find(n=>n==='TIFF Sequence with Alpha');
 const ext=module==='TIFF Sequence with Alpha'?'tif':'png';
 const settings=renderTemplates.find(n=>n==='Best Settings');
 assert.ok(module,'No supported lossless sequence template');
 if((await t.state()).dirty)await t.save();
 t.note('module',{module,ext,settings});
 const projectPath=t.projectPath,before=sha(projectPath);
 const request=(name,range)=>({projectPath,operationId:t.base+'-'+name,compId,queueIndex,imageSequence:true,outputModule:module,
  ...(settings?{renderSettings:settings}:{}),outputPath:path.join(t.dir,name),startFrame:range[0],endFrame:range[1],expect:{width:640,height:360}});
 const start=r=>tr.request('ae','/render?wait=false',r,t.session,60000);
 const command=(r,action='status')=>tr.request('ae','/render-control',{operationId:r.operationId,projectPath,action},t.session,60000);
 const wait=async(r,start)=>{
  let last;
  for(let i=0;i<160;i++){
   const result=await command(r),phase=result.operation.stage;
   if(last!==phase)t.note('observe',{id:r.operationId,stage:phase,job:result.job,code:result.code,ms:Math.round(performance.now()-start)});
   if(['complete','failed','canceled','writerUnverified'].includes(phase))return result;
   last=phase;await new Promise(ok=>setTimeout(ok,Math.min(6000,400+i*140)));
  }
  throw Error('INSPECT_ORIGINAL_RENDER');
 };
 const good=request('accepted',[3,6]);
 const bad={...request('wrong-target',[0,1]),compId:ids[0]};
 await assert.rejects(start(bad),/RENDER_QUEUE_TARGET_MISMATCH/);
 assert.equal(fs.existsSync(bad.outputPath),false);
 const clock=performance.now();
 const a=await start(good);assert.equal(a.status,'accepted');
 const replay=await start(good);assert.equal(replay.replayed,true);
 if(parallel){
  const b=request('cancelled',[0,119]);
  assert.equal((await start(b)).status,'accepted');
  const signal=await command(b,'cancel');
  t.note('cancel-request',{queued:signal.job?.phase});
  const end=await wait(b,clock);
  assert.equal(end.operation.stage,'canceled');
  assert.ok(!fs.existsSync(b.outputPath));assert.ok(end.job?.isolated);assert.equal(end.job.activeProcesses,0);
 }
 const end=await wait(good,clock);
 assert.equal(end.operation.stage,'complete');
 assert.equal(end.verified,true);assert.equal(sha(projectPath),before);
 assert.deepEqual(fs.readdirSync(good.outputPath).sort(),[3,4,5,6].map(n=>'frame_00000'+n+'.'+ext));
 const ff=path.resolve(root,JSON.parse(fs.readFileSync(path.join(root,'Tools','tools.json'),'utf8').replace(/^\uFEFF/,'')).ffmpeg);
 const b=execFileSync(ff,['-v','error','-nostdin','-i',path.join(good.outputPath,'frame_000003.'+ext),'-pix_fmt','rgba','-f','rawvideo','-'],{windowsHide:true,maxBuffer:3e6});
 assert.ok(b[pixel+2]>200&&b[pixel]<20);assert.equal((await t.state()).dirty,false);
 const pass=await start(good);assert.equal(pass.replayed,true);assert.equal(pass.verified,true);
 t.note('blue-verified',{compId,queueIndex,frames:4,blue:b[pixel+2],red:b[pixel],parallel});
}
async function importProject(t){
 const lib=path.join(t.dir,'Asset.aep');
 const compId=await t.comp('Library Source');
 await t.layers(compId,[plate([0,0.5,0.4])]);await t.save();
 fs.copyFileSync(t.projectPath,lib,fs.constants.COPYFILE_EXCL);const digest=sha(lib);
 const imported=await t.set('project','importProject',{sourcePath:lib,compName:'Library Source'});
 assert.ok(imported.importedFolderId&&imported.candidates.length===1&&imported.resolvedCompId);
 await t.reopen();
 const state=await t.call('project','items',{limit:50});
 assert.equal(sha(lib),digest);
 assert.equal(state.items.filter(i=>i.kind==='composition'&&i.name==='Library Source').length,2);
 t.note('library-verified',{folder:imported.importedFolderId,assetSha256:digest});
}

async function shutter(t){
 const compId=await t.comp('Vertical',2),toRadians=d=>d*Math.PI/180;
 const [targetId,cameraId]=await t.layers(compId,[
  {kind:'rectangle',threeD:true,name:'Track',size:[80,80],color:[1,1,1],start:0,end:2,position:[320,-1020,-600],
   animation:{xRotation:[{at:0,value:90}]}},
  {kind:'camera',oneNode:true,name:'Tilt',position:[320,180,-600],zoom:600,start:0,end:2,easing:'linear',
   animation:{xRotation:[{at:0,value:78},{at:1,value:90},{at:1.9,value:100.8}]}}]);
 await t.set('composition','updateComposition',{compId,values:{motionBlur:true,shutterAngle:180}});
 await t.set('layer','updateLayer',{compId,layerId:targetId,values:{motionBlur:true}});
 await t.reopen();
 const frames=[6,17,29,30,31,44,54],times=frames.flatMap(n=>[-.25,-.125,0,.125,.25,.5].map(a=>(n+a)/30));
 const result=await t.call('layer','cameraSamples',{compId,layerId:cameraId,times});
 assert.equal(result.samples.length,times.length);
 let maxDegrees=0;
 for(const s of result.samples){
  assert.equal(s.zoom,600);assert.deepEqual(s.position,[320,180,-600]);assert.deepEqual(s.orientation,[0,0,0]);
  maxDegrees=Math.max(maxDegrees,Math.abs(s.xyz[0]-(78+12*s.at)),Math.abs(s.xyz[1]),Math.abs(s.xyz[2]));
 }
 assert.ok(maxDegrees<.01);
 const errors=[];
 for(const n of frames){
  const img=await t.frame(compId,'tilt-'+n,n/30);
  let sy=0,sw=0;
  for(let i=0;i<img.length;i+=4){const w=img[i+3];sy+=(Math.floor(i/(640*4))+.5)*w;sw+=w;}
  assert.ok(sw>40*255,'Expected a visible reference shape');
  const observed=sy/sw,predicted=180-600/Math.tan(toRadians(78+12*n/30));
  errors.push(Math.abs(observed-predicted));t.note('projection',{n,observed,predicted});
 }
 t.note('shutter-verified',{maxDegrees,frames:frames.length,times:times.length,maxPixels:Math.max(...errors)});
 assert.ok(Math.max(...errors)<2.5);
}

async function main(){
 const profile=process.argv[2],fn={shutter,movement,visuals,effects,template,preset,targets,parallel:t=>targets(t,true),importProject}[profile];
 if(typeof fn!=='function'||!['shutter','movement','visuals','effects','template','preset','targets','parallel','importProject'].includes(profile))
  throw Error('SELECT_A_FIXTURE');
 const t=context(profile);
 await t.begin();
 try{
  await fn(t);await t.save();await t.close();
  t.note('complete',{profile});
 }catch(e){
  t.note('failed',{message:e.message.slice(0,230)});
  // Keep the exact failure available. Never auto-dismiss a modal or close any user project.
  throw e;
 }
}
if(require.main===module)main().catch(e=>{console.error(e.stack.split('\n').slice(0,6).join('\n'));process.exitCode=1;}).finally(tr.close);
module.exports={context,plate,text,opacity};
