'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path'),os=require('node:os'),fs=require('node:fs');
const vm=require('node:vm'),crypto=require('node:crypto'),{getAction,writes}=require('../src/commands.cjs');
const {prepare}=require('../src/motion.cjs'),{schemas}=require('../../shared/schemas/catalog.cjs');
const projectPath=path.resolve('One time use things','AE disposable','work.aep');
const edit={projectPath,expectedRevision:5,operationId:'expand-readback',compId:2};
const target={...edit,layerId:1};
const run=(route,action,options={})=>getAction('/'+route,{action,...target,...options});
const sha=file=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
function env(t){
 const dir=fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()),'sk-ae-expansion-'));
 const files=[];
 const create=(name,data='test')=>{const file=path.join(dir,name);fs.writeFileSync(file,data,{flag:'wx'});files.push(file);return file;};
 t.after(()=>{assert.equal(fs.realpathSync.native(dir),dir);for(const file of files)fs.unlinkSync(file);fs.rmdirSync(dir);});
 return create;
}
function host(){
 const sandbox=vm.createContext({projectPath});
 const evaluate=source=>vm.runInContext(source,sandbox);
 evaluate(String.raw`
    var $={global:{}},PropertyType={PROPERTY:1},PropertyValueType={OneD:1,LAYER_INDEX:2},KeyframeInterpolationType={LINEAR:1};
    function CameraLayer(){} function ShapeLayer(){} function TextLayer(){} function FootageItem(){}
    function File(p){this.fsName=p;this.exists=true;this.name='fixture.ffx';this.length=48;}
    function Property(value,name){
        this.propertyType=1;this.propertyValueType=1;this.canSetExpression=true;this.expression='';this.expressionEnabled=false;
        this.value=value;this.canVaryOverTime=true;this.matchName=this.name=name;
        this.frames=[];this.numKeys=0;this.setValue=function(v){this.value=v;};
        this.setValueAtTime=function(t,v){this.frames.push([t,v]);this.numKeys=this.frames.length};
        this.nearestKeyIndex=t=>this.frames.findIndex(k=>Math.abs(k[0]-t)<1e-6)+1;
        this.keyValue=i=>this.frames[i-1][1];this.keyTime=i=>this.frames[i-1][0];
        this.keyInInterpolationType=this.keyOutInterpolationType=()=>1;
        this.setInterpolationTypeAtKey=()=>{};this.removeKey=i=>{this.frames.splice(i-1,1);this.numKeys=this.frames.length;};
        this.valueAtTime=t=>this.value;
    }
    function AVLayer(id){
        this.id=id;this.name='Source';this.index=id;this.startTime=0;this.input=0;this.output=4;
        Object.defineProperty(this,'inPoint',{get:()=>this.startTime+this.input,set:x=>{this.input=x-this.startTime}});
        Object.defineProperty(this,'outPoint',{get:()=>this.startTime+this.output,set:x=>{this.output=x-this.startTime}});
        this.stretch=100;this.source={id:400,pixelAspect:1};
        this.controls=['Opacity','Position','Scale','Anchor Point','Rotate Z'].map((name,i)=>new Property([100,[100,120],[100,100],[0,0],0][i],'ADBE '+name));
        this.t={name:'Transform',matchName:'ADBE Transform Group',numProperties:5,
            property:k=>typeof k==='number'?this.controls[k-1]:this.controls.find(p=>p.name===k)};
        this.numProperties=0;this.property=x=>x==='ADBE Transform Group'?this.t:null;
        this.duplicate=function(){var copy=new AVLayer(2);Object.setPrototypeOf(copy,Object.getPrototypeOf(this));copy.index=1;copy.source=this.source;this.index=2;ls.unshift(copy);return copy;};
        this.sourceRectAtTime=()=>({left:0,top:0,width:200,height:160});
    }
    var layer=new AVLayer(1),ls=[layer],comp=new CompItem();
    function CompItem(){
        this.id=2;this.duration=4;this.time=0;this.width=640;this.height=360;this.frameRate=30;this.frameDuration=1/30;
        this.pixelAspect=1;this.layer=i=>ls[i-1];Object.defineProperty(this,'numLayers',{get:()=>ls.length});
        this.workAreaStart=0;this.workAreaDuration=4;
    }
    var footage=Object.assign(new FootageItem(),{id:3,name:'shot',mainSource:{isStill:false,conformFrameRate:30},
        usedIn:[comp],proxySource:null,useProxy:false,file:new File('primary'),footageMissing:true,
        replace(f){this.file=f;this.footageMissing=false;},setProxy(f){this.proxySource={file:f};this.useProxy=true;},
        setProxyToNone(){this.proxySource=null;this.useProxy=false;}});
    var project={file:new File(projectPath),dirty:false,revision:5,numItems:2,item:i=>i===1?comp:footage,itemByID:id=>id===2?comp:id===3?footage:null};
    var app={project,beginUndoGroup(){},endUndoGroup(){}};
    var output={templates:['H.264','PNG'],applyTemplate(n){this.name=n;},getSettings(){return {format:this.name}}};
    var row={comp,render:true,templates:['Best'],numOutputModules:1,outputModule:()=>output,remove(){queue.numItems=0}};
    var queue=project.renderQueue={numItems:0,rendering:false,items:{add(){queue.numItems++;return row}}};
    var GetSettingsFormat={STRING:1};
`);
 for(const module of ['src/layers','src/host','host/base','host/properties','host/project','host/compositions','host/layers','host/render-queue','host/effects-presets','host/text'])
  evaluate(fs.readFileSync(path.join(__dirname,'..',module+'.jsx'),'utf8'));
 function call(name,body={}){
  const input={...target,...body};
  const reply=JSON.parse(evaluate('skAfterEffectsHost('+JSON.stringify(name)+','+JSON.stringify(input)+')'));
  if(reply.status!=='success')throw Error(reply.code);return reply.result;
 }
 return {sandbox,call,evaluate};
}
test('catalog, operation checks, host routes and preview permissions are consistent',()=>{
 const {routes,read}=require('../src/native-expansion.cjs');
 for(const [route,names] of Object.entries(routes))for(const name of names){
  const item=schemas['ae.'+route.slice(1)+'.'+name];
  assert.ok(item,name);assert.equal(item.route,route);assert.equal(item.access,read.includes(name)?'read':'edit');
  assert.equal(writes.has(name),!read.includes(name));
  if(item.access==='edit')assert.throws(()=>getAction(route,{action:name,projectPath,operationId:'missing'}),/EXPECTED_PROJECT_REVISION/);
 }
 assert.equal(schemas['ae.preview.frames'].access,'export');
});
test('complete ordered sequence rejects a gap, a hidden sibling and a renamed unrelated source',t=>{
 const create=env(t),a=create('clip000.png'),b=create('clip001.png');
 assert.equal(run('project','importSequence',{sources:[a,b],frameRate:25}),'importSequence');
 assert.throws(()=>run('project','importSequence',{sources:[b,a]}),/NOT_CONTIGUOUS/);
 const other=create('other002.png');
 assert.throws(()=>run('project','importSequence',{sources:[a,b,other]}),/NOT_CONTIGUOUS/);
 const d=create('clip003.png');
 assert.throws(()=>run('project','importSequence',{sources:[a,b,d]}),/NOT_CONTIGUOUS/);
 assert.throws(()=>run('project','importSequence',{sources:[a,b]}),/UNDECLARED/);
});
test('word selector finds a nested control without a named Advanced group and rejects ambiguous labels',()=>{
 const {evaluate,call}=host();
 evaluate(`
  function branch(name,list){
   return {matchName:'ADBE Text '+name,get numProperties(){return list.length;},
    canAddProperty:()=>true,property:k=>typeof k==='number'?list[k-1]:list.find(p=>p.matchName===k),
    addProperty:k=>{const p=k==='ADBE Text Animator'?ani:new Property(100,k);p.propertyIndex=list.push(p);p.remove=()=>list.pop();return p;}};
  }
  const units=new Property(1,'ADBE Text Range Units'),words=new Property(1,'ADBE Text Unnamed');
  words.name='Based On';
  const fields=[units,words],advanced=branch('Options',fields);
  const start=new Property(0,'ADBE Text Index Start'),end=new Property(8,'ADBE Text Index End');
  const selector=branch('Selector',[start,end,advanced]),selectors=branch('Selectors',[selector]);
  const ani=branch('Animator',[selectors,branch('Animator Properties',[])]),animators=branch('Animators',[]);
  const props=branch('Properties',[animators,new Property(0,'ADBE Text Document')]);
  const prev=layer.property;layer.property=x=>x===props.matchName?props:prev(x);
 `);
 const apply=()=>call('addTextAnimator',{name:'Words',values:{opacity:30},selector:{type:'range',basedOn:'words',units:'index',start:0,end:1}});
 const r=apply();
 assert.equal(r.selector.basedOn,'words');assert.equal(evaluate('words.value'),3);
 assert.equal(evaluate('units.value'),2);assert.equal(evaluate('end.value'),1);
 evaluate('fields.push(words)');
 assert.throws(apply,/SELECTOR_CONTROL_UNAVAILABLE/);assert.equal(evaluate('animators.numProperties'),1);
});
test('footage SHA, offline relink and proxy cycle preserve underlying media and use sites',t=>{
 const file=env(t)('replacement.mp4');
 const body={mode:'relink',itemId:3,sourcePath:file,expectedSha256:sha(file)};
 assert.equal(run('project','manageFootage',body),'manageFootage');
 fs.appendFileSync(file,'changed');
 assert.throws(()=>run('project','manageFootage',body),/DIGEST_MISMATCH/);
 const {call,sandbox}=host();
 const manage=(mode,options)=>call('manageFootage',{itemId:3,mode,...options});
 const preview=manage('relink',{sourcePath:file,phase:'preview'});assert.deepEqual(preview.diff.before.usedIn,[2]);
 assert.equal(sandbox.footage.footageMissing,true);
 assert.equal(manage('relink',{sourcePath:file}).after.offline,false);
 assert.throws(()=>manage('relink',{sourcePath:file}),/RELINK_REQUIRES/);
 assert.equal(manage('attachProxy',{sourcePath:'proxy'}).after.proxyEnabled,true);
 assert.equal(manage('toggleProxy',{settings:{enabled:false}}).after.proxyEnabled,false);
 assert.equal(manage('clearProxy').after.proxy,null);
 assert.equal(manage('interpret',{settings:{conformFrameRate:24}}).after.source.conformFrameRate,24);
});
test('split accepts concrete source-free ShapeLayer and TextLayer but leaves camera layers alone',()=>{
 for(const type of ['ShapeLayer','TextLayer','CameraLayer']){
  const {call,evaluate}=host();
  evaluate('Object.setPrototypeOf(layer,'+type+'.prototype);layer.source=null');
  assert.equal(evaluate('layer instanceof AVLayer'),false);
  if(type==='CameraLayer'){
   assert.throws(()=>call('splitLayer',{at:2}),/SPLIT_NEEDS_FORWARD_AV_LAYER/);
   assert.equal(evaluate('ls.length'),1);
  }else{
   assert.deepEqual(call('splitLayer',{at:2,phase:'preview'}).diff.left,[0,2]);
   assert.equal(call('splitLayer',{at:2}).rightLayerId,2);
  }
 }
});
test('split refuses off-frame edits, children, expressions and confirmed dependent references',()=>{
 for(const [state,code] of [['layer.parent={}',/LINKED/],['layer.controls[0].expression="x"',/EXPRESSION/],['layer.controls[0].propertyValueType=2;layer.controls[0].value=1',/REFERENCE/]]){
  const {call,evaluate}=host();evaluate(state);assert.throws(()=>call('splitLayer',{at:2}),code);assert.equal(evaluate('ls.length'),1);
 }
 const {call}=host();assert.throws(()=>call('splitLayer',{at:2.009}),/SPLIT_FRAME_REQUIRED/);
});
test('split tolerates virtual source IDs and trim origins only on static generated layers',()=>{
 for(const state of ['static','animated','footage']){
  const {call,evaluate}=host();
  if(state!=='footage')evaluate('Object.setPrototypeOf(layer,ShapeLayer.prototype)');
  if(state==='animated')evaluate('layer.controls[0].setValueAtTime(1,90)');
  evaluate(`
   const duplicate=layer.duplicate;
   layer.duplicate=function(){
    const copy=duplicate.call(this);
    copy.remove=()=>{ls.shift();layer.index=1;};
    copy.source={id:999};
    if(layer instanceof ShapeLayer){copy.startTime=2;copy.input=-2;copy.output=2;}
    return copy;
   };
  `);
  if(state==='static')assert.deepEqual(call('splitLayer',{at:2}).origins,[0,2]);
  else{
   assert.throws(()=>call('splitLayer',{at:2}),state==='animated'?/ORIGIN_UNVERIFIED/:/SOURCE_CHANGED/);
   assert.equal(evaluate('ls.length'),1);assert.equal(evaluate('layer.outPoint'),4);
  }
 }
});
test('split, opacity transition and duration review preserve identities and refuse a changed preview',()=>{
 const {call,evaluate}=host();
 assert.deepEqual(call('splitLayer',{at:2,phase:'preview'}).diff.left,[0,2]);assert.equal(evaluate('ls.length'),1);
 const split=call('splitLayer',{at:2});assert.equal(split.leftLayerId,1);assert.equal(split.rightLayerId,2);
 const l=call('sequenceLayers',{layerIds:[1,2],start:0,overlap:.5,settings:{dissolve:'front'}});
 assert.equal(l.ramps.length,1);assert.deepEqual(l.ramps[0].values,[0,100]);assert.deepEqual(l.ramps[0].times,[1.5,2]);
 const next={values:{duration:1.8}};
 const review=call('updateComposition',{...next,phase:'preview'}).diff.review;
 assert.equal(review.keysPastEnd,1);assert.deepEqual(review.affectedLayerIds,[2,1]);
 assert.throws(()=>call('updateComposition',{...next,settings:{...review,keysPastEnd:2}}),/REVIEW_DURATION/);
 const result=call('updateComposition',{...next,settings:review});assert.equal(result.composition.duration,1.8);
 assert.equal(result.composition.workArea.duration,1.8);
});
test('fit and center preserve ratio and verify after writes',()=>{
 const {call}=host();
 assert.deepEqual(call('layerAction',{mode:'centerAnchor'}).after.position,[200,200]);
 assert.deepEqual(call('layerAction',{mode:'fit'}).after.scale,[225,225]);
 assert.deepEqual(call('layerAction',{mode:'fitWidth'}).after.scale,[320,320]);
 assert.throws(()=>run('layer','layerAction',{mode:'executeScript'}),/UNSUPPORTED_LAYER_ACTION/);
});
test('reverse keys mirrors both values and times with one stable match path',()=>{
 const {call,evaluate}=host();evaluate('var p=layer.controls[0];p.setValueAtTime(0,5);p.setValueAtTime(1,10);p.setValueAtTime(3,20);');
 const settings={path:[{matchName:'ADBE Transform Group'},{matchName:'ADBE Opacity'}],range:[0,3]};
 assert.equal(call('layerAction',{mode:'reverseKeys',settings}).count,3);
 assert.equal(evaluate('JSON.stringify(p.frames)'),'[[0,20],[2,10],[3,5]]');
});
test('restricted templates use a disposable queue row, support property filtering and leave no rows',()=>{
 const {call,sandbox}=host();
 const search={settings:{kind:'output',disposable:true,filter:{format:'PNG'}}};
 assert.equal(call('probeRenderTemplates',{...search,phase:'preview'}).preview,true);assert.equal(sandbox.queue.numItems,0);
 const result=call('probeRenderTemplates',search);assert.equal(result.matches.length,1);assert.equal(result.matches[0].name,'PNG');
 assert.equal(sandbox.queue.numItems,0);sandbox.queue.numItems=1;
 assert.throws(()=>call('probeRenderTemplates',search),/EMPTY_RENDER_QUEUE/);assert.equal(sandbox.queue.numItems,1);
});
test('FFX diff identifies changed expression and keyframe including values, and restores selection',()=>{
 const {call,evaluate}=host();
 evaluate('layer.selected=true;layer.applyPreset=function(){project.revision++;var p=this.controls[0];p.expression="value+1";p.expressionEnabled=true;p.setValueAtTime(.2,15)}');
 const result=call('applyPreset',{at:.2,presetPath:'fixture.ffx',verifiedBytes:48});
 assert.equal(result.changes.expressionChanges,1);assert.equal(result.changes.keyChanges,1);
 assert.equal(result.changes.rows[0].after.keyframes[0].value,15);
 assert.equal(evaluate('comp.time'),0);assert.equal(evaluate('layer.selected'),true);
});
test('vector styles and selector contracts refuse arbitrary script or unsupported stop values',()=>{
 const style=items=>run('shape','buildShape',{settings:{name:'test',items}});
 assert.ok(style([{kind:'group',group:{items:[{kind:'polygon',points:6,outerRadius:18}]}},
   {kind:'gradientFill',type:'linear',start:[0,0],end:[4,9]},
   {kind:'stroke',width:1,dashes:[1,2],color:[1,1,1,1]}]));
 assert.throws(()=>style([{kind:'gradientFill',stops:[]}]),/GRADIENT_STOPS/);
 assert.throws(()=>style([{kind:'star',innerRadius:9,outerRadius:7,points:3}]),/INVALID_POLYSTAR/);
 const animate=selector=>run('text','addTextAnimator',{name:'timing',values:{opacity:10},selector});
 for(const selector of [{type:'expression',template:'alternate',basedOn:'lines'},{type:'wiggly',rate:1},
  {type:'range',basedOn:'words',start:0,end:1,units:'index',randomSeed:2}])assert.ok(animate(selector));
 assert.throws(()=>animate({type:'expression',template:'custom',expression:'value'}),/INVALID_UPDATE/);
});
test('batch previews require unique destinations and the native size limit',()=>{
 const item={at:0,outputPath:path.resolve('one.png')};
 assert.equal(run('preview','preview',{frames:[item]}),'preview');
 assert.throws(()=>run('preview','preview',{frames:[item,item]}),/DUPLICATE_OUTPUT/);
 assert.throws(()=>run('preview','preview',{frames:Array(13).fill(item)}),/INVALID_FRAME_BATCH/);
});
test('corner pin requires independent validation, a separate input plate, and non-folding corners',async t=>{
 const create=env(t),sourcePath=create('plate.mov'),solutionPath=create('solve.json');
 const presentationTimes=[0,.04,.08];
 const data={mode:'cornerPin',width:640,height:360,fps:25,pixelAspect:1,frameCount:3,duration:.12,
  sourcePath,sourceSha256:sha(sourcePath),presentationTimes,holdoutUsedForFit:false,depthVerified:false,
  quality:{samples:100,p95Px:.3,edge:{p95Px:.4},worstFrameP90Px:.5},thresholdPx:1,cornerOrder:'TL TR BR BL',
  corners:presentationTimes.map(at=>({at,corners:[[0,0],[640,0],[640,360],[0,360]]}))};
 function payload(){fs.writeFileSync(solutionPath,JSON.stringify(data));return {sourcePath,solutionPath,solutionSha256:sha(solutionPath),layerId:2,settings:{plateLayerId:3}};}
 assert.equal((await prepare(payload())).solution.corners.length,3);
 await assert.rejects(prepare({...payload(),layerId:3}),/SEPARATE_OVERLAY/);
 data.corners[1].corners.reverse();await assert.rejects(prepare(payload()),/FOLDED/);
});
