'use strict';
const {test} = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs');
const path = require('node:path'), vm = require('node:vm'), commands = require('../src/commands.cjs');

const projectPath=path.resolve('track.aep');
const target={projectPath,compId:4,layerId:8};

test('camera tracking selects the native command target and reads Adobe solve evidence',()=>{
    class AVLayer {}
    class CompItem {}
    class FootageItem {}
    const layer=Object.assign(new AVLayer(),{
        id:8,hasVideo:true,enabled:true,width:640,height:360,source:Object.assign(new FootageItem(),{
            mainSource:{isStill:false},pixelAspect:1
        })
    });
    let tracker=null;
    layer.property=()=>({property:match=>match==='ADBE 3D Tracker' ? tracker : null});
    const other={id:9,selected:true};
    const comp=Object.assign(new CompItem(),{
        id:4,numLayers:2,width:640,height:360,pixelAspect:1,layer:index=>index===1 ? layer : other,
        openInViewer(){}
    });
    Object.defineProperty(comp,'selectedLayers',{get:()=>[layer,other].filter(item=>item.selected)});
    let commandsRun=0;
    const error={name:'Average Error: -'};
    const method={name:'Method Used: Typical'};
    const app={
        version:'27.0x78',
        project:{file:{fsName:projectPath},revision:12,itemByID:()=>comp},
        findMenuCommandId:name=>name==='Track Camera' ? 3983 : 0,
        executeCommand(command){
            commandsRun++;
            assert.equal(command,3983);
            assert.equal(layer.selected,true);
            assert.equal(other.selected,false);
            tracker={property:match=>({'ADBE 3D Tracker-0311':error,'ADBE 3D Tracker-0313':method})[match]};
        }
    };
    const context=vm.createContext({app,AVLayer,CompItem,FootageItem,File:function(fsName){this.fsName=fsName;}});
    vm.runInContext(fs.readFileSync(path.join(__dirname,'../src/host.jsx'),'utf8'),context);
    const command=(action,input=target)=>JSON.parse(context.skAfterEffectsHost(action,input));
    assert.equal(command('trackCamera',{...target,expectedRevision:11}).code,'PROJECT_REVISION_MISMATCH');
    const start=command('trackCamera').result;
    assert.equal(start.tracking.state,'unsolved');
    assert.equal(layer.selected,true);
    assert.equal(other.selected,false);
    assert.equal(command('trackCamera').code,'AE_CAMERA_TRACKER_ALREADY_PRESENT');
    error.name='Average Error: %.2f pixels';
    assert.equal(command('cameraTrackStatus').result.tracking.state,'unverified');
    error.name='Average Error: 0,27 pixels';
    assert.deepEqual(command('cameraTrackStatus').result.tracking,{
        state:'solved',averageErrorPixels:0.27,averageErrorLabel:'Average Error: 0,27 pixels',methodLabel:'Method Used: Typical'
    });
    assert.equal(command('trackCamera').result.tracking.state,'solved');
    assert.equal(commandsRun,1);
    assert.equal(command('restoreCameraTrackSelection',{...target,previousSelection:start.previousSelection}).status,'success');
    assert.equal(layer.selected,false);
    assert.equal(other.selected,true);
});

test('typed camera tracking requires stable IDs and a bounded timeout',()=>{
    const call=extra=>commands.getAction('/layer',{...target,action:'trackCamera',operationId:'camera',...extra});
    assert.equal(call({timeoutSeconds:10}),'trackCamera');
    assert.throws(()=>call({layerId:0}),/INVALID_LAYER_ID/);
    assert.throws(()=>call({timeoutSeconds:241}),/INVALID_CAMERA_TRACK_TIMEOUT/);
});

test('native tracking waits for solve evidence without rechecking the old revision',async ()=>{
    const input={...target,expectedRevision:12,timeoutSeconds:10};
    const commandsRun=[];
    const tracking={state:'solved',averageErrorPixels:0.27};
    const result=await commands.runCameraTrack(input,{
        command(action,body) {
            commandsRun.push({action,body});
            return {tracking:action==='trackCamera' ? {state:'unsolved'} : tracking};
        }
    },stage=>commandsRun.push(stage));
    assert.deepEqual(commandsRun,[
        {action:'trackCamera',body:input},
        {stage:'analyzingCamera',compId:4,layerId:8},
        {action:'cameraTrackStatus',body:target},
        {tracking}
    ]);
    assert.deepEqual(result,{tracking});
});

test('immediate solve restores the prior selection without another tracker command',async()=>{
    const actions=[];
    const input={...target,expectedRevision:12,timeoutSeconds:10};
    await commands.runCameraTrack(input,{async command(action,p){
        actions.push(action);
        if(action==='trackCamera')return {tracking:{state:'solved'},previousSelection:[9]};
        assert.deepEqual(p,{...target,previousSelection:[9]});
    }},()=>{});
    assert.deepEqual(actions,['trackCamera','restoreCameraTrackSelection']);
});
