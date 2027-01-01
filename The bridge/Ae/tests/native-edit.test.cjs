'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm'),os=require('node:os'),path=require('node:path');
const {Readable}=require('node:stream');
const {getAction}=require('../src/commands.cjs'),{AEServer}=require('../src/server.cjs');
const store=require('../../Pr/src/store.cjs'),author=require('../author.cjs');
const projectPath=path.resolve('AE motion.aep');
test('isolated render requires a successful exit, released output and empty process group',async()=>{
    const {monitorRender}=require('../src/commands.cjs');
    const completed={status:'success',phase:'exited',activeProcesses:0,exitCode:0,outputs:[{sharing:'free'}]};
    const pending={status:'pending',phase:'cancelRequested',cancellable:false};
    const stages=[];
    const job=await monitorRender(pending,{status:()=>completed},{},progress=>stages.push(progress.stage));
    assert.equal(job.exitCode,0);assert.deepEqual(stages,['cancelRequested']);
    await assert.rejects(monitorRender({...completed,activeProcesses:1}),/RENDER_FAILED/);
    await assert.rejects(monitorRender({...completed,outputs:[{sharing:'busy'}]}),/RENDER_OUTPUT_UNVERIFIED/);
    await assert.rejects(monitorRender({status:'error',exitCode:2,code:'RENDER_CANCELLED'}),/RENDER_CANCELLED/);
});
const fixture=String.raw`
var $={global:{}},PropertyType={PROPERTY:1,INDEXED_GROUP:2,NAMED_GROUP:3};
var PropertyValueType={OneD:1,TwoD:2,ThreeD:3,TwoD_SPATIAL:4,SHAPE:5};
var KeyframeInterpolationType={BEZIER:'BEZIER',LINEAR:'LINEAR',HOLD:'HOLD'};
function KeyframeEase(speed,influence){this.speed=speed;this.influence=influence;}
function File(name){this.fsName=name;this.exists=true;}
function CameraLayer(){}
function FootageItem(){}
function FolderItem(){}
function AVLayer(){}
function TextLayer(){}
function ShapeLayer(){}
function CompItem(){}
function Property(value){
    this.name='Amount';this.matchName='Blur-001';this.propertyType=1;this.propertyValueType=1;
    this.value=value;this.canVaryOverTime=true;this.numKeys=0;this.frames=[];
    this.valueAtTime=function(t,raw){var found=this.frames.find(f=>f.at===t);return found?found.value:(raw?this.value:this.value+1);};
    this.setValue=function(v){this.value=v;project.revision++;};
    this.setValueAtTime=function(t,v){
        this.frames=this.frames.filter(f=>f.at!==t);
        this.frames.push({at:t,value:v});this.frames.sort((a,b)=>a.at-b.at);
        this.numKeys=this.frames.length;
    };
    this.keyTime=i=>this.frames[i-1].at;
    this.keyValue=i=>this.frames[i-1].value;
    this.nearestKeyIndex=t=>this.frames.findIndex(f=>f.at===t)+1;
    this.removeKey=i=>{this.frames.splice(i-1,1);this.numKeys--;};
    this.keyInInterpolationType=this.keyOutInterpolationType=i=>'LINEAR';
    this.isInterpolationTypeValid=()=>true;
    this.setInterpolationTypeAtKey=()=>{};
    this.setTemporalEaseAtKey=(i,a)=>{this.ease=a;};
}
function group(matchName,items){
    return {matchName,name:matchName,propertyType:2,numProperties:items.length,
        property:i=>typeof i==='number'?items[i-1]:items.find(x=>x.matchName===i)};
}
var first=new Property(14),second=new Property(22),opacity=new Property(100);
var effects=group('ADBE Effect Parade',[group('Blur',[first]),group('Blur',[second])]);
var transform=group('ADBE Transform Group',[opacity]);
var layer={id:3,name:'duplicate',index:1,numProperties:1,inPoint:0,outPoint:2,startTime:0,
    property:i=>i===1||i==='ADBE Effect Parade'?effects:i==='ADBE Transform Group'?transform:null};
var comp=Object.assign(new CompItem(),{id:2,name:'main',time:0,duration:10,numLayers:1,layer:()=>layer});
var project={file:new File(file),revision:5,numItems:1,item:()=>comp,itemByID:id=>id===2?comp:null};
var app={project,beginUndoGroup(){},endUndoGroup(){},effects:[]};
`;
function editor(){
    const context=vm.createContext({file:projectPath});
    vm.runInContext(fixture,context);
    for(const name of ['src/layers','src/host','host/base','host/properties','host/keyframes','host/project','host/compositions',
        'host/layers','host/shapes','host/masks','host/text','host/controls','host/effects-presets','host/timing','host/render-queue'])vm.runInContext(fs.readFileSync(path.join(__dirname,'../'+name+'.jsx'),'utf8'),context);
    assert.equal(context.$.global.SK_AE.moduleCount,12);
    function call(action,body={},route='/property'){
        const request={action,projectPath,compId:2,layerId:3,...body};
        getAction(route,request);
        return JSON.parse(vm.runInContext('skAfterEffectsHost('+JSON.stringify(action)+','+JSON.stringify(request)+')',context));
    }
    return {call,context};
}
const target=[{matchName:'ADBE Effect Parade'},{matchName:'Blur',occurrence:2},{matchName:'Blur-001'}];
const edit={path:target,expectedRevision:5,operationId:'edit'};
test('metadata includes named groups, typed selectors, paging and no key payload',()=>{
    const {call,context}=editor();context.second.numKeys=8000;
    const page=call('inspectTree',{limit:2,depth:4});
    assert.equal(page.result.nextOffset,2);
    assert.throws(()=>call('inspectTree',{limit:2,depth:4,offset:2}),/EXPECTED_PROJECT_REVISION/);
    const next=call('inspectTree',{depth:4,offset:2,expectedRevision:5});
    const prop=next.result.items.find(v=>v.keyCount===8000);
    assert.equal(prop.path[1].occurrence,2);assert.equal(prop.keys,undefined);
    assert.ok(next.result.items.some(v=>v.matchName==='ADBE Transform Group'));
    assert.equal(call('inspectTree',{expectedRevision:4}).code,'PROJECT_REVISION_MISMATCH');
});
test('ambiguous siblings refuse edits, preview stays clean, exact write reads stored and evaluated separately',()=>{
    const {call,context}=editor();
    assert.equal(call('readProperty',{path:[target[0],{matchName:'Blur'},target[2]]}).code,'AMBIGUOUS_PROPERTY_SELECTOR');
    assert.equal(call('setProperty',{phase:'preview',path:target,value:10}).result.diff.before.stored,22);
    assert.equal(context.second.value,22);
    assert.equal(call('setProperty',{...edit,expectedValue:21,value:10}).code,'PROPERTY_VALUE_CHANGED');
    assert.equal(call('setProperty',{...edit,expected:21,value:10}).code,'PROPERTY_VALUE_CHANGED');
    const changed=call('setProperty',{...edit,expectedValue:22,value:10});
    assert.equal(changed.result.after.stored,10);assert.equal(changed.result.after.evaluated,11);
    assert.equal(context.first.value,14);assert.equal(context.second.value,10);
    assert.equal(call('setProperty',{...edit,value:20}).code,'PROJECT_REVISION_MISMATCH');
});
test('locks, expression overrides and animated values stay protected',()=>{
    const {call,context}=editor();context.layer.locked=true;
    const set=()=>call('setProperty',{...edit,value:20});
    assert.equal(set().code,'LAYER_LOCKED');context.layer.locked=false;
    context.second.expressionEnabled=true;assert.equal(set().code,'PROPERTY_UNSUPPORTED');
    context.second.expressionEnabled=false;context.second.numKeys=1;assert.equal(set().code,'PROPERTY_ALREADY_ANIMATED');
});
test('range key replacement preserves outside keys, dimensions checked before removal',()=>{
    const {call,context}=editor();
    for(const t of [0,2,4,6])context.second.setValueAtTime(t,t);
    const request={...edit,mode:'replace',range:[2,4],keys:[{at:3,value:28,interpolation:'BEZIER',ease:[{speed:1,influence:45}]}]};
    context.second.propertyValueType=2;
    assert.equal(call('editKeys',request).code,'INVALID_EASE_DIMENSIONS');
    assert.equal(context.second.numKeys,4);
    context.second.propertyValueType=1;
    const result=call('editKeys',request);
    assert.equal(result.result.removed,2);
    assert.equal(result.result.midpoint.stored,28);
    assert.deepEqual(call('readKeys',{path:target}).result.keys.map(k=>k.at),[0,3,6]);
});
test('bulk write of 3,000 keys uses one host call, with exact readback, pages and no phantom keys',()=>{
 const {call,context}=editor(),n=3000;context.comp.duration=101;
 let calls=0;
 context.second.setValuesAtTimes=(times,values)=>{
  calls++;context.second.frames=times.map((at,i)=>({at,value:values[i]}));context.second.numKeys=times.length;
 };
 const keys=Array.from({length:n},(_,i)=>({at:i/30,value:i%100}));
 const result=call('editKeys',{...edit,mode:'merge',range:[0,100],keys}).result;
 assert.equal(calls,1);assert.equal(result.bulk,true);assert.equal(result.keyCount,n);
 assert.equal(result.storedDifferences.length,0);
 assert.equal(call('readKeys',{...edit,offset:2999,limit:1}).result.keys[0].value,99);
});
test('text range guard preserves surrogate pairs, proves caps on readback and projects corners',()=>{
 const {call,context}=editor();
 vm.runInContext("var text={text:'أهلا 🙂 7 Sky',font:'MockFont',fontSize:40,tracking:0,applyFill:true,fontObject:{isSubstitute:false},characterRange:function(a,b){return this;}};"+
  "var FontCapsOption={FONT_ALL_CAPS:2},doc={propertyValueType:7,valueAtTime:()=>text,get value(){return {...text}},setValue(v){text=v;},numKeys:0};"+
  "PropertyValueType.TEXT_DOCUMENT=7;layer.property=n=>({property:()=>doc});layer.sourceRectAtTime=()=>({left:5,top:1,width:55,height:13});"+
  "layer.sourcePointToComp=p=>[p[0]+20,p[1]+4];comp.width=160;comp.height=90;",context);
 const old=call('inspectText',{},'/text').result;
 assert.equal(old.text,'أهلا 🙂 7 Sky');assert.deepEqual(old.bounds.projected.corners[3],[25,18]);
 assert.equal(call('updateText',{...edit,values:{tracking:2},characterRange:[5,6]},'/text').code,'CHARACTER_RANGE_SPLITS_TEXT');
 const preview=call('updateText',{phase:'preview',values:{fontCapsOption:'allCaps'}},'/text');
 assert.equal(preview.result.preview,true);assert.equal(context.text.fontCapsOption,undefined);
 const actual=call('updateText',{...edit,values:{fontCapsOption:'allCaps'}},'/text');
 assert.equal(actual.result.style.fontCapsOption,'2');
 assert.throws(()=>call('updateText',{...edit,values:{allCaps:true}},'/text'),/INVALID_UPDATE_FIELD/);
});
test('single-mask edits preserve unrelated paths, require identity and guard locked masks',()=>{
 const {call,context}=editor();
 vm.runInContext("var MaskMode={ADD:1,SUBTRACT:2};"+
  "function fake(name){return {matchName:'ADBE Mask Atom',name,locked:false,maskMode:1,property:k=>({propertyValueType:k==='ADBE Mask Shape'?5:1,numKeys:0,valueAtTime:()=>k==='ADBE Mask Shape'?{vertices:[[1,2],[3,4]],closed:false}:22})}};"+
  "var masks=[fake('mask1'),fake('mask2')];layer.property=k=>({numProperties:2,property:i=>masks[i-1]});",context);
 const input={...edit,index:2,mode:'update',expectedName:'mask2',values:{mode:'SUBTRACT',locked:true}};
 assert.equal(call('masks',{},'/mask').result.total,2);
 assert.equal(call('editMask',{...input,expectedName:'mask1'},'/mask').code,'MASK_TARGET_CHANGED');
 assert.equal(call('editMask',input,'/mask').result.after.mode,'2');
 assert.equal(context.masks[0].maskMode,1);
 assert.equal(call('editMask',input,'/mask').code,'MASK_LOCKED');
 assert.equal(call('editMask',{...input,values:{locked:false}},'/mask').result.after.locked,false);
});
test('exact matching protects effect siblings and ordinary writes cannot unlock a layer',()=>{
 const {call,context}=editor();
 context.layer.locked=true;
 assert.equal(call('editEffect',{...edit,index:2,expectedName:'Blur',matchName:'Blur',mode:'update',values:{name:'Unique'}},'/layer').code,'LAYER_LOCKED');
 assert.equal(call('setLayerLock',{...edit,expectedLocked:true,locked:false},'/layer').result.locked,false);
 const res=call('editEffect',{...edit,index:2,expectedName:'Blur',matchName:'Blur',mode:'update',values:{name:'Unique'}},'/layer');
 assert.equal(res.result.after.name,'Unique');
 assert.equal(context.effects.property(1).name,'Blur');
});
test('expression templates reject external code, protect prior work and revert invalid results',()=>{
 const {call,context}=editor();
 vm.runInContext("Object.assign(second,{canSetExpression:true,expression:'old',expressionEnabled:true,expressionError:''});",context);
 assert.throws(()=>call('expressionTemplate',{...edit,mode:'wiggle',frequency:3,amplitude:2,expression:'custom'}),/RAW_SCRIPT/);
 const cmd={...edit,mode:'posterize',frameRate:12};
 assert.equal(call('expressionTemplate',cmd).code,'EXPRESSION_CHANGED');
 context.second.expressionError='not supported';
 assert.equal(call('expressionTemplate',{...cmd,expectedExpression:'old'}).code,'EXPRESSION_UNVERIFIED');
 assert.equal(context.second.expression,'old');
 context.second.expressionError='';
 const result=call('expressionTemplate',{...cmd,expectedExpression:'old'}).result;
 assert.equal(result.after.expression,'posterizeTime(12);\nvalue');
 assert.equal(result.before.expression,'old');
});
test('rejects invalid shapes, unsafe precompose and accidental preview writes',()=>{
    const {call}=editor();
    assert.throws(()=>call('addMask',{...edit,geometry:{closed:true,vertices:[[0,0],[1,2],[1,3]],inTangents:[[1,2]]}},'/mask'),/INVALID_PATH_TANGENTS/);
    assert.throws(()=>call('precompose',{...edit,name:'a',layerIds:[2,3],moveAllAttributes:false},'/layer'),/LEAVE_ATTRIBUTES_REQUIRES_ONE_LAYER/);
    assert.throws(()=>call('setParent',{...edit,parentLayerId:null,dryRun:true},'/layer'),/PREVIEW_UNAVAILABLE/);
    assert.throws(()=>call('updateLayer',{...edit,values:{remove:true}},'/layer'),/INVALID_UPDATE_FIELD/);
    assert.throws(()=>call('updateLayer',{...edit,expectedRevision:undefined,values:{name:'x'}},'/layer'),/EXPECTED_PROJECT_REVISION/);
});
test('one second relative to a five second layer lands at six without forcing Bezier',()=>{
    const {context}=editor();const result=vm.runInContext("comp.layers={addNull:()=>({id:7,property:()=>({property:()=>second})})};addMotionLayers(comp,[{kind:'null',start:5,end:8,position:[0,0],animation:{opacity:[{at:1,value:35}]}}],false,[]);second.keyTime(1)",context);
    assert.equal(result,6);assert.equal(context.second.ease,undefined);
});
test('effect catalog is paginated past 500 matches',()=>{
    const {context,call}=editor();context.app.effects=Array.from({length:503},(_,i)=>({displayName:'Test '+i}));
    const result=call('effectCatalog',{expectedRevision:5,offset:500},'/layer').result;
    assert.equal(result.effects.length,3);assert.equal(result.total,503);assert.equal(result.nextOffset,null);
});
test('open project memory replay checks target, session, revision and current value',async t=>{
    const root=fs.mkdtempSync(path.join(os.tmpdir(),'ae-memory-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
    const state={projectPath,items:1,revision:5,documentInstance:'one',dirty:true};let writes=0;
    let stored=12;
    const host={state:async()=>({...state}),command:async action=>{
        if(action==='readProperty')return {value:{stored}};
        assert.equal(action,'setProperty');writes++;
        return {after:{stored},revision:++state.revision};
    }};
    const server=new AEServer(root,host,store,author);
    function send(s,url,data){
        const req=Readable.from([Buffer.from(JSON.stringify(data))]);
        Object.assign(req,{method:'POST',url,headers:{authorization:'Bearer '+s.token}});
        return new Promise(resolve=>s.handle(req,{writeHead(){},end(body){resolve(JSON.parse(body));}}));
    }
    const body={...edit,projectPath,compId:2,layerId:3,action:'setProperty',value:12};
    const call=()=>send(server,'/property',body);
    assert.equal((await call()).persistence,'appliedInMemory');
    assert.equal((await call()).replayed,true);
    stored=17;assert.equal((await call()).code,'REPLAY_PROPERTY_CHANGED');
    state.documentInstance='two';assert.equal((await call()).code,'REPLAY_RECONCILIATION_REQUIRED');
    state.projectPath='different.aep';assert.equal((await call()).code,'PROJECT_TARGET_MISMATCH');
    const restart=new AEServer(root,host,store,author);
    const status=await send(restart,'/operations',{projectPath,operationId:'edit',action:'inspect'});
    assert.equal(status.operation.persistence,'appliedInMemory');
    assert.equal((await send(restart,'/operations',{projectPath,action:'list'})).operations.length,1);
    assert.equal(writes,1);
});
test('author replay verifies file contents after process restart even for same-size replacements',async t=>{
    const root=fs.mkdtempSync(path.join(os.tmpdir(),'ae-artifact-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
    const host={state:async()=>({})};
    const processJob=()=>new AEServer(root,host,store,author);
    const target={projectPath:path.join(root,'film.aep'),sequenceId:'AE-MOTION'};
    let count=0;
    function run(){return processJob().runTracked('same','motion',{plan:{}},target,async()=>{
        count++;fs.writeFileSync(target.projectPath,'first');return target;
    });}
    assert.equal((await run()).replayed,false);
    assert.equal((await run()).replayed,true);
    fs.writeFileSync(target.projectPath,'false');
    await assert.rejects(run(),/REPLAY_ARTIFACT_CHANGED/);assert.equal(count,1);
});
