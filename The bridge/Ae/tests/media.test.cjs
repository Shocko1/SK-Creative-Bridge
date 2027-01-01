'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const {getAction} = require('../src/commands.cjs');

const host = fs.readFileSync(path.join(__dirname,'../src/host.jsx'),'utf8');
const model = String.raw`
class File {
    constructor(value){ this.fsName=value; this.exists=true; }
}
class FolderItem {
    constructor(id,name,parentFolder){ Object.assign(this,{id,name,parentFolder}); }
}
class FootageItem {
    constructor(id,name,file,parentFolder){
        Object.assign(this,{id,name,file,parentFolder,usedIn:[]});
    }
    remove(){ project.items.splice(project.items.indexOf(this),1); }
}
class CompItem {
    constructor(id,name,layers,parentFolder){
        Object.assign(this,{id,name,layers,parentFolder,numLayers:layers.length});
    }
    layer(id){ return this.layers[id-1]; }
}
const ImportAsType={FOOTAGE:'footage'};
class ImportOptions {
    constructor(file){ this.file=file; }
    canImportAs(type){ return type==='footage' && !this.file.fsName.endsWith('.broken'); }
}
const root = new FolderItem(1,'Root',null);
const folder = new FolderItem(2,'Import destination',root);
const used = new FootageItem(3,'Used',new File('C:/Used.mp4'),root);
const spare = new FootageItem(4,'Spare',new File('C:/Spare.mp4'),root);
const hiddenLayer = {id:5,source:used,enabled:false,numProperties:0,property(){ return null; }};
const composition = new CompItem(6,'Nested comp',[hiddenLayer],root);
const project = {
    rootFolder:root,
    file:new File('C:/Motion.aep'),
    revision:10,
    items:[folder,used,spare,composition],
    get numItems(){ return this.items.length; },
    item(number){ return this.items[number-1]; },
    itemByID(id){ return this.items.find(item=>item.id===id) || null; },
    importFile(options){
        const asset=new FootageItem(7+this.items.length,options.file.fsName,options.file,root);
        this.items.push(asset);
        return asset;
    }
};
const app={project,beginUndoGroup(){},endUndoGroup(){}};
globalThis.run=(action,options={})=>skAfterEffectsHost(action,{projectPath:project.file.fsName,...options});
globalThis.setAlternate=(source)=>hiddenLayer.property=name=>name==='ADBE Layer Overrides'?
    {numProperties:1,property:()=>({canSetAlternateSource:true,alternateSource:source})}:null;
globalThis.setExpression=()=>hiddenLayer.property=name=>name==='ADBE Transform Group'?
    {canSetExpression:true,expression:'value+1'}:null;
globalThis.spare=spare;
`;

function fixture() {
    const context=vm.createContext({});
    vm.runInContext(model+'\n'+host,context);
    return {
        command:(action,options)=>JSON.parse(context.run(action,options)),
        alternate:()=>context.setAlternate(context.spare),
        expression:()=>context.setExpression()
    };
}

test('lists native project items with parent IDs and exact paging',()=>{
    const {command}=fixture();
    const response=command('items',{offset:1,limit:2});
    assert.equal(response.status,'success');
    assert.deepEqual(response.result.items.map(item=>[item.id,item.parentId,item.sourcePath]),[
        [3,1,'C:/Used.mp4'],[4,1,'C:/Spare.mp4']
    ]);
    assert.equal(response.result.nextOffset,3);
    assert.equal(response.result.totalItems,4);
});

test('imports into an identified folder, refuses to reimport its existing reference and reports failures per file',()=>{
    const {command}=fixture();
    const request={sources:['C:/Plate.mov','C:/Bad.broken'],folderId:2};
    const receipt=command('importMedia',request).result;
    assert.equal(receipt.items[0].status,'imported');
    assert.equal(receipt.items[0].items[0].parentId,2);
    assert.equal(receipt.items[1].code,'FOOTAGE_FORMAT_UNSUPPORTED');
    assert.equal(receipt.partial,true);
    const repeated=command('importMedia',request).result;
    assert.equal(repeated.items[0].status,'existing');
    assert.equal(repeated.items[0].items[0].id,receipt.items[0].items[0].id);
    assert.equal(command('importMedia',{...request,folderId:4}).code,'IMPORT_FOLDER_NOT_FOUND');
});

test('requires the reviewed project revision and refuses a used reference in an inactive layer',()=>{
    const {command}=fixture();
    assert.equal(command('previewRemoveFootage',{itemIds:[3]}).result.items[0].references[0].layerId,5);
    assert.equal(command('removeFootage',{itemIds:[3,4],expectedRevision:10}).code,'FOOTAGE_IN_USE');
    assert.equal(command('removeFootage',{itemIds:[4],expectedRevision:9}).code,'PROJECT_REVISION_MISMATCH');
    assert.equal(command('removeFootage',{itemIds:[4],expectedRevision:10}).result.removed[0].sourcePath,'C:/Spare.mp4');
    assert.equal(command('previewRemoveFootage',{itemIds:[4]}).code,'FILE_FOOTAGE_ITEM_NOT_FOUND');
});

test('protects replacement media and references that cannot be proven unused when expressions exist',()=>{
    const {command,alternate,expression}=fixture();
    alternate();
    assert.equal(command('previewRemoveFootage',{itemIds:[4]}).result.items[0].references[0].kind,'mediaReplacement');
    expression();
    assert.equal(command('removeFootage',{itemIds:[4],expectedRevision:10}).code,'FOOTAGE_EXPRESSION_DEPENDENCIES_UNVERIFIED');
});

test('request validation requires real local media, stable identities, and matching revision for removal',t=>{
    const scratch=fs.mkdtempSync(path.join(os.tmpdir(),'sk-ae-media-'));
    t.after(()=>fs.rmSync(scratch,{recursive:true,force:true}));
    const projectPath=path.join(scratch,'Project.aep');
    const media=path.join(scratch,'media.mov');
    fs.writeFileSync(media,'fixture');
    const importRequest={action:'importMedia',projectPath,operationId:'import',sources:[media]};
    assert.equal(getAction('/project',importRequest),'importMedia');
    assert.equal(importRequest.sources[0],fs.realpathSync(media));
    assert.throws(()=>getAction('/project',{...importRequest,sources:[scratch]}),/FILE_IS_NOT_FOOTAGE/);
    assert.throws(()=>getAction('/project',{...importRequest,sources:[media,media]}),/DUPLICATE_IMPORT_SOURCE/);
    assert.throws(()=>getAction('/project',{action:'removeFootage',projectPath,operationId:'remove',itemIds:[4]}),
        /EXPECTED_PROJECT_REVISION_REQUIRED/);
});


test('creates a native draft, publishes it exclusively, and opens the final blank project',async t=>{
    const root=fs.mkdtempSync(path.join(os.tmpdir(),'sk-ae-create-'));
    t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
    const target=path.join(root,'One time use things','New Project.aep');
    const {createProject}=require('../src/commands.cjs');
    const calls=[];
    const host={command(action,request){
        calls.push(action);
        if(action==='createEmpty'){
            fs.writeFileSync(request.projectPath,'native project',{flag:'wx'});
            return {projectPath:request.projectPath};
        }
        assert.equal(action,'activateCreatedProject');
        assert.equal(fs.readFileSync(request.destinationPath,'utf8'),'native project');
        return {projectPath:request.destinationPath,items:0,dirty:false};
    }};
    assert.equal(getAction('/project',{action:'create',projectPath:target,operationId:'blank'}),'create');
    assert.equal((await createProject(root,{projectPath:target},host)).bytes,14);
    assert.deepEqual(calls,['createEmpty','activateCreatedProject']);
    await assert.rejects(createProject(root,{projectPath:target},host),/OUTPUT_ALREADY_EXISTS/);
    assert.equal(fs.readFileSync(target,'utf8'),'native project');
    assert.deepEqual(fs.readdirSync(path.dirname(target)),[path.basename(target)]);
});

test('refuses an output that appeared during native project creation',async t=>{
    const root=fs.mkdtempSync(path.join(os.tmpdir(),'sk-ae-race-'));
    t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
    const target=path.join(root,'One time use things','New Project.aep');
    const {createProject}=require('../src/commands.cjs');
    const host={command(action,request){
        assert.equal(action,'createEmpty');
        fs.writeFileSync(request.projectPath,'native draft');
        fs.writeFileSync(target,'external project',{flag:'wx'});
    }};
    await assert.rejects(createProject(root,{projectPath:target},host),{code:'EEXIST'});
    assert.equal(fs.readFileSync(target,'utf8'),'external project');
});

function renderPreview(resolution,fail=false) {
    const writes=[],context=vm.createContext({resolution,writes,fail});
    vm.runInContext(model+'\n'+host+'\n'+`
        File=class {constructor(value){this.fsName=value;this.exists=false}};
        project.dirty=false;
        const a={id:18,selected:true},b={id:23,selected:false},c={id:39,selected:true};
        composition.time=.25;composition.width=32;composition.height=18;composition.duration=2;
        Object.defineProperties(composition,{
            resolutionFactor:{get:()=>resolution,set:value=>{writes.push(value.join('x'));resolution=value;project.dirty=true}},
            selectedLayers:{get:()=>[a,b,c].filter(item=>item.selected)}
        });
        composition.saveFrameToPng=()=>{
            if (resolution.join('x')!=='1x1') throw Error('EXPECTED_FULL');
            composition.time=1;
            a.selected=false;b.selected=true;
            if (fail) throw Error('PREVIEW_TEST_FAILURE');
        };
        globalThis.previewFrame=()=>run('preview',{compId:6,at:1,outputPath:'C:/review.png'});
        globalThis.view=()=>[resolution.join('x'),composition.time,composition.selectedLayers.map(s=>s.id).join(','),project.dirty];
    `,context);
    return {response:JSON.parse(context.previewFrame()),view:Array.from(context.view()),writes};
}
test('a full-resolution AE preview avoids redundant writes and restores a partially changed selection',()=>{
    const {response,view,writes}=renderPreview([1,1]);
    assert.equal(response.status,'success');assert.equal(response.result.dirty,false);
    assert.deepEqual(writes,[]);assert.deepEqual(view,['1x1',.25,'18,39',false]);
});
test('a reduced AE view regains its exact resolution, time and selection on success or failure',()=>{
    for(const fail of [false,true]){
        const {response,view,writes}=renderPreview([3,2],fail);
        if (fail) assert.equal(response.code,'PREVIEW_TEST_FAILURE');
        else assert.equal(response.result.warning,'AE_PREVIEW_CHANGED_DIRTY_STATE');
        assert.deepEqual(writes,['1x1','3x2']);assert.deepEqual(view,['3x2',.25,'18,39',true]);
    }
});

