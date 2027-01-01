'use strict';
const {test} = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs');
const path = require('node:path'), os = require('node:os'), vm = require('node:vm'), {Readable} = require('node:stream');
const author = require('../author.cjs'), output = require('../src/output.cjs');
const {AEServer} = require('../src/server.cjs'), store = require('../../Pr/src/store.cjs');

test('explicit author output stays external or inside scratch and never replaces an existing file',t=>{
    const base = fs.mkdtempSync(path.join(os.tmpdir(),'sk-output-'));
    t.after(()=>fs.rmSync(base,{recursive:true,force:true}));
    const root = path.join(base,'toolbox'), production = path.join(base,'production');
    fs.mkdirSync(root);
    const paths = output.authorPaths({outputDir:production,projectName:'مشروع.aep',previewPath:path.join(production,'review','shot.png')});
    assert.equal(paths.projectPath,path.join(production,'مشروع.aep'));
    assert.equal(output.prepareNewFile(root,paths.previewPath,'.png'),paths.previewPath);
    fs.writeFileSync(paths.previewPath,'original');
    assert.throws(()=>output.prepareNewFile(root,paths.previewPath,'.png'),/OUTPUT_ALREADY_EXISTS/);
    assert.equal(fs.readFileSync(paths.previewPath,'utf8'),'original');
    assert.throws(()=>output.guard(root,path.join(root,'Backup','overwrite.aep')),/OUTPUT_IN_PROTECTED_TOOLBOX/);
    assert.throws(()=>output.authorPaths({outputDir:production, projectName:'../other.aep'}),/INVALID_OUTPUT_FILENAME/);
    assert.throws(()=>output.authorPaths({outputDir:production, projectName:'CON.aep'}),/INVALID_OUTPUT_FILENAME/);
});

test('output guards resolve directory junctions before writing',t=>{
    const base = fs.mkdtempSync(path.join(os.tmpdir(),'sk-links-'));
    t.after(()=>fs.rmSync(base,{recursive:true,force:true}));
    const root = path.join(base,'toolbox'), production = path.join(base,'production');
    const scratch = path.join(root,'One time use things');
    fs.mkdirSync(scratch,{recursive:true});
    fs.mkdirSync(production);
    try {
        fs.symlinkSync(root,path.join(production,'junction'),process.platform === 'win32' ? 'junction' : 'dir');
        fs.symlinkSync(production,path.join(scratch,'junction'),process.platform === 'win32' ? 'junction' : 'dir');
    } catch (e) {
        if (e.code === 'EPERM' || e.code === 'EACCES') { t.skip('Windows sandbox disallows junction creation'); return; }
        throw e;
    }
    assert.throws(()=>output.guard(root,path.join(production,'junction','The bridge','overwrite.aep')),/OUTPUT_IN_PROTECTED_TOOLBOX/);
    assert.throws(()=>output.guard(root,path.join(scratch,'junction','other.aep')),/OUTPUT_REPARSE_OUTSIDE_SCRATCH/);
});

test('generated author saves the selected filename, exposes its composition identity and writes a preview',()=>{
    const out = path.resolve('motion project');
    const plan = {
        outputDir:out, projectName:'Deliverable.aep', compName:'Transparent Overlay', transparent:true,
        width:640,height:480,fps:30,duration:2,
        layers:[{kind:'text',text:'Caption',start:0,end:2,position:[320,240]}]
    };
    const data = new Map();
    const nodeValues = new Map();
    const layer = {
        id:42,sourceRectAtTime:()=>({left:0,top:0,width:20,height:10}),
        property(group) {
            return {property(key) {
                if (!nodeValues.has(key)) nodeValues.set(key,{value:{},setValue(value){this.value=value;}});
                return nodeValues.get(key);
            }};
        }
    };
    let bgRemoved = false;
    const comp = {
        id:12,name:plan.compName,numLayers:1,
        layers:{addSolid:()=>({remove:()=>{bgRemoved=true;}}),addText:()=>layer},
        saveFrameToPng:(_,file)=>data.set(file.fsName,'image')
    };
    const context = {
        File:function(fsName){
            return {fsName,exists:data.has(fsName),open(){return true;},write:value=>data.set(fsName,value),close(){}};
        },
        app:{
            beginUndoGroup(){},endUndoGroup(){},newProject(){},
            project:{items:{addComp:()=>comp},numItems:0,save:file=>data.set(file.fsName,'project')}
        },
        ParagraphJustification:{CENTER_JUSTIFY:0}
    };
    const dest = path.join(out,plan.projectName);
    vm.runInNewContext(author.build(plan,'result.json','phase.json'),context);
    assert.equal(data.get(dest),'project');
    assert.equal(data.get(path.join(out,'preview.png')),'image');
    assert.deepEqual(JSON.parse(data.get('phase.json')),{stage:'projectSaved',projectPath:dest,compId:12,compName:plan.compName});
    assert.equal(JSON.parse(data.get('result.json')).compId,12);
    assert.equal(bgRemoved,true);
});

test('authenticated background author exposes progress while AE is busy and replays from journal',async t=>{
    const root = fs.mkdtempSync(path.join(os.tmpdir(),'sk-progress-'));
    t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
    const scratch = path.join(root,'production');
    const projectPath = path.join(scratch,'named.aep');
    let complete;
    let progress;
    const server = new AEServer(root,{state:async()=>({appVersion:'27.0',projectPath:'',items:0,fileAccess:true})},store,{
        validate(){},
        async run(_plan,_unused,_host,onProgress){
            progress=onProgress;
            await new Promise(resolve=>{complete=resolve;});
            fs.mkdirSync(scratch);
            fs.writeFileSync(projectPath,'created');
            return {status:'success',projectPath};
        }
    },{appVersion:'27.0'});

    function call(method,url,value,authenticated=true) {
        const request = Readable.from(value ? [Buffer.from(JSON.stringify(value))] : []);
        request.method=method;
        request.url=url;
        request.headers = authenticated ? {authorization:'Bearer '+server.token} : {};
        let status;
        return new Promise(resolve=>{
            const response={writeHead(code){status=code;},end(body){resolve({status,body:JSON.parse(body)});}};
            server.handle(request,response);
        });
    }
    const request = {operationId:'test author',plan:{outputDir:scratch,projectName:'named.aep'}};
    assert.equal((await call('GET','/state',null,false)).status,401);
    assert.equal((await call('GET','/state')).body.readiness,'emptyProject');
    assert.equal((await call('POST','/author?wait=false',request)).status,202);
    progress({stage:'exportingMogrt',projectPath});
    assert.equal((await call('GET','/state')).body.readiness,'busy');
    assert.equal((await call('GET','/operation?operationId=test%20author')).body.operation.stage,'exportingMogrt');
    complete();
    // The reply is withheld until verification of the saved file and durable journal update finish.
    const deadline=Date.now()+3000;
    while(server.active&&Date.now()<deadline)await new Promise(resolve=>setTimeout(resolve,10));
    assert.equal((await call('GET','/operation?operationId=test%20author')).body.operation.stage,'complete');
    assert.equal((await call('POST','/author',request)).body.replayed,true);
});


test('AE waits for a fully written preview PNG after host returns',async t=>{
    const scratch=fs.mkdtempSync(path.join(os.tmpdir(),'sk-preview-'));
    const png=path.join(scratch,'frame.png');
    t.after(()=>{fs.unlinkSync(png);fs.rmdirSync(scratch)});
    const {PNG}=require('../../Pr/vendor/pngjs'),expected={width:2,height:1};
    const bytes=PNG.sync.write({...expected,data:Buffer.from([0,0,255,255,255,0,0,255])});
    fs.writeFileSync(png,bytes.subarray(0,-12));
    const ready=output.waitForPng(png,1000,expected);
    await new Promise(resolve=>setTimeout(resolve,30));
    fs.appendFileSync(png,bytes.subarray(-12));
    assert.equal(await ready,bytes.length);
    await assert.rejects(output.waitForPng(png,60,{width:1,height:2}),/PREVIEW_DIMENSIONS_MISMATCH/);
    bytes[bytes.length-14]^=1;
    fs.writeFileSync(png,bytes);
    await assert.rejects(output.waitForPng(png,60),/PREVIEW_DECODE_FAILED/);
    fs.writeFileSync(png,Buffer.concat([bytes.subarray(0,8),bytes.subarray(-12)]));
    await assert.rejects(output.waitForPng(png,60),/INVALID_PREVIEW_PNG/);
});

test('advanced motion validation supports typed footage offsets and camera controls',()=>{
    const plan={outputDir:path.resolve('output'),width:640,height:360,fps:30,duration:2,pixelAspect:1.2,
        layers:[
            {kind:'footage',sourcePath:__filename,start:0.5,end:2,sourceOffset:1,position:[320,180],audioEnabled:false},
            {kind:'null',name:'Rig',threeD:true,start:0,end:2,position:[320,180,0]},
            {kind:'camera',name:'Camera',start:0,end:2,position:[320,180,-700],pointOfInterest:[320,180,0],zoom:700,
                animation:{zoom:[{at:0,value:700},{at:1,value:800}]}}
        ]};
    assert.doesNotThrow(()=>new vm.Script(author.build(plan,'result.json')));
    plan.layers[2].animation.zoom[1].value=[800];
    assert.throws(()=>author.validate(plan),/INVALID_KEYFRAME/);
    plan.layers[2].animation.zoom[1].value=800;
    plan.layers[0].sourceOffset=-1;
    assert.throws(()=>author.validate(plan),/INVALID_SOURCE_OFFSET/);
});

test('AE Media Encoder submits one handoff per request and refuses any unqualified pair or global start',async t=>{
    const root=fs.mkdtempSync(path.join(os.tmpdir(),'sk-ae-ame-'));
    t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
    const scratch=path.join(root,'One time use things');
    fs.mkdirSync(scratch);
    const projectPath=path.join(scratch,'project.aep');
    const destinationPath=path.join(scratch,'movie.mp4');
    fs.writeFileSync(projectPath,'fixture');
    let version='26.5.3x9', sends=0;
    const host={
        state:async()=>({appVersion:version,projectPath,dirty:false,fileAccess:true,revision:7,documentInstance:'fixture'}),
        async command(action,input){
            assert.equal(action,'queueInMediaEncoder');
            assert.equal(input.compId,3);
            assert.equal(input.startQueue,false);
            assert.equal(input._skQueueProof.compId,3);
            assert.equal(input.expectedRevision,7);
            sends++;
            return {projectPath,requestedOutputPath:destinationPath,handoff:'requested',jobId:null};
        }
    };
    const server=new AEServer(root,host,store,author);
    async function send(overrides={}){
        const body={action:'queueInMediaEncoder',projectPath,destinationPath,operationId:'export',compId:3,startQueue:false,...overrides};
        const request=Readable.from([Buffer.from(JSON.stringify(body))]);
        request.method='POST';
        request.url='/composition';
        request.headers={authorization:'Bearer '+server.token};
        return new Promise(resolve=>server.handle(request,{
            writeHead(){},
            end(response){resolve(JSON.parse(response));}
        }));
    }
    assert.equal((await send()).code,'AE_TO_AME_REQUIRES_VERIFIED_BUILD');
    assert.equal(sends,0);
    version='27.0x78';
    assert.equal((await send({presetPath:'example.epr'})).code,'AE_TO_AME_CUSTOM_PRESET_UNAVAILABLE');
    assert.equal((await send()).code,'AE_TO_AME_REQUIRES_VERIFIED_BUILD');
    assert.equal((await send({startQueue:true})).code,'AME_SHARED_QUEUE_UNSAFE');
    assert.equal((await send({_skQueueProof:{}})).code,'INVALID_AME_QUEUE_POLICY');
    assert.equal((await send({phase:'preview'})).code,'PREVIEW_UNAVAILABLE');
    assert.equal(sends,0);
    const gate=require('../src/queue-gate.cjs'), real=gate.prove;
    server.session={owner:{build:'27.0.0.78'}};
    const probes={
        pairs:[{ae:'27.0.0.78',hostVersion:version,me:'27.0.0.72',evidence:'d'.repeat(64),cleanExit:true,enqueueOnly:true}],
        getEncoder:()=>({app:'me',eligible:true,processCheck:true,pid:91,version:'27.0.0.72'}),
        readQueue:async build=>({sessionId:'private',version:build,hash:'f'.repeat(64)})
    };
    t.mock.method(gate,'prove',(...args)=>real(...args,probes));
    const first=await send();
    assert.equal(first.handoff,'requested');
    assert.equal(first.replayed,false);
    assert.equal(fs.existsSync(destinationPath),false);
    assert.equal((await send()).replayed,true);
    assert.equal(sends,1);
});

