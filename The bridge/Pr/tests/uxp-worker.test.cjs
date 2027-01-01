'use strict';

const {test}=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {UXPTransport}=require('../src/uxp-transport.cjs');
const {execute:renderFrames}=require('../src/frames.cjs');
const {Store}=require('../src/store.cjs');
const worker=fs.readFileSync(path.join(__dirname,'../uxp/worker.js'),'utf8');
const id='a'.repeat(32),hostVersion='27.0.0',startedAt=12345;

function launch(job,claim){
 const entries=new Map([['endpoint.json',{transport:'file-v2'}],['request.json',job]]);
 if(claim)entries.set('claim.json',claim);
 let setup,finish,mutations=0,exported;
 const response=new Promise(resolve=>{finish=resolve;});
 const folder={
  name:'bridge-v2',isFolder:true,nativePath:'C:\\PluginData\\bridge-v2',
  async getEntry(name){
   if(!entries.has(name))throw Error('not found');
   return {read:async()=>JSON.stringify(entries.get(name))};
  },
  async createFile(name){
   return {write:async text=>{
    entries.set(name,JSON.parse(text));
    if(name==='response.json'){setup.plugin.destroy();finish(entries.get(name));}
   }};
  }
 };
 const forbidden=()=>{throw Error('Worker cannot request permission to user folders');};
 const context={
  console:{info(){},error(e){throw Error(e);}},Date:{now:()=>startedAt},setTimeout:callback=>{queueMicrotask(callback);return 1;},
  require:name=>{
   if(name==='uxp')return {host:{version:hostVersion},storage:{localFileSystem:{
    getDataFolder:async()=>({getEntries:async()=>[],createFolder:async name=>{assert.equal(name,folder.name);return folder;}}),
    getFolder:forbidden,getEntryForPersistentToken:forbidden,createPersistentToken:forbidden
   }},entrypoints:{setup:value=>{setup=value;}}};
   if(name==='premierepro')return {};
   return {effect:async()=>{mutations++;return {};},exportFrames:async (_,p)=>{exported=p.frames;return {frames:p.frames};}};
  }
 };
 vm.runInNewContext(worker,context);
 setup.plugin.create();
 return {response,entries,setup,mutations:()=>mutations,exported:()=>exported};
}

const request={protocol:2,hostVersion,workerStartedAt:startedAt,id,action:'effects',payload:{}};
for(const complete of [true,false])test('private worker '+(complete?'reuses persisted result':'refuses an interrupted claim')+' without another mutation',async()=>{
 const f=launch(request,{id,complete,response:{id,ok:true,result:{added:'blur'}}});
 const r=await f.response;
 assert.equal(f.mutations(),0);
 assert.equal(r.id,id);
 assert.equal(r.ok,complete);
 if(!complete)assert.equal(r.code,'RECOVERY_REQUIRED');
 assert.equal(typeof f.setup.commands['status-sk'],'function');
 assert.equal(f.setup.panels,undefined);
 assert.equal(f.entries.get('heartbeat.json').workerVersion,require('../uxp/manifest.json').version);
 assert.equal(f.entries.get('heartbeat.json').hostVersion,hostVersion);
});

test('worker rejects a request for a prior host session before mutating',async()=>{
 const f=launch({...request,workerStartedAt:startedAt-1});
 assert.equal((await f.response).code,'UXP_WORKER_SESSION_CHANGED');
 assert.equal(f.mutations(),0);
});

test('worker rewrites a frame request to its own private name at startup',async()=>{
 const f=launch({...request,action:'frames',payload:{frames:[{seconds:3,outputPath:'F:\\production.png'}]}});
 assert.equal((await f.response).ok,true);
 assert.equal(f.exported()[0].seconds,3);
 assert.equal(f.exported()[0].outputPath,'C:\\PluginData\\bridge-v2/'+id+'-0.png');
});

test('CEP uses only the correct Premiere application major and does not forward output paths to UXP',async t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'sk-uxp-protocol-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const transport=new UXPTransport(root,{appVersion:'27.0.0',appData:root});
 const path26=new UXPTransport(root,{appVersion:'26.5.2',appData:root}).privateDir;
 fs.mkdirSync(path26,{recursive:true});
 fs.writeFileSync(path.join(path26,'heartbeat.json'),JSON.stringify({protocol:2,hostVersion:'26.5.2',time:Date.now(),startedAt}));
 assert.equal(transport.ready(),false);
 fs.mkdirSync(transport.privateDir,{recursive:true});
 fs.writeFileSync(path.join(transport.privateDir,'heartbeat.json'),JSON.stringify({protocol:2,hostVersion,time:Date.now(),startedAt}));
 assert.equal(transport.ready(),true);
 const outputPath=path.join(root,'requested.png'),promise=transport.call('frames',{frames:[{seconds:4,outputPath}]});
 const job=JSON.parse(fs.readFileSync(path.join(transport.privateDir,'request.json'),'utf8'));
 assert.deepEqual(job.payload.frames,[{seconds:4}]);
 assert.equal(job.workerStartedAt,startedAt);
 fs.writeFileSync(path.join(transport.privateDir,'response.json'),JSON.stringify({id:job.id,ok:true,result:{frames:[{seconds:4,outputPath:'ignored'}]}}));
 const result=await promise;
 assert.deepEqual(result.frames,[{seconds:4,outputPath}]);
 assert.deepEqual(result.privateFrames,[path.join(transport.privateDir,job.id+'-0.png')]);
});

test('a verified private frame is copied exclusively to the caller scratch path',async t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'sk-uxp-copy-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const scratch=path.join(root,'One time use things'),source=path.join(root,'render.png');
 fs.mkdirSync(scratch);
 const {PNG}=require('../vendor/pngjs');
 const img=PNG.sync.write(new PNG({width:1920,height:1080,fill:true}));
 fs.writeFileSync(source,img);
 const frames=[{seconds:0,outputPath:path.join(scratch,'published.png')}];
 const transport={ready:()=>true,call:async()=>({frames,privateFrames:[source],playheadBefore:4,playheadAfter:4})};
 const p={target:{projectPath:'P',sequenceId:'S'},frames,width:1920,height:1080};
 const result=await renderFrames(new Store(root),transport,p);
 assert.equal(result.status,'success',JSON.stringify(result));
 assert.deepEqual(result.frames,frames);
 assert.deepEqual(fs.readFileSync(frames[0].outputPath),img);
 assert.equal(fs.existsSync(source),false);
 assert.equal((await renderFrames(new Store(root),transport,p)).code,'FRAME_OUTPUT_EXISTS');
});
