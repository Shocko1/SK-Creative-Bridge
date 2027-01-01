'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path'),fs=require('node:fs'),os=require('node:os');
const {execute}=require('../src/project.cjs');
test('project count separates the empty host placeholder from an unsaved project, empty bin and an active timeline',()=>{
 const vm=require('node:vm'),ctx={app:{project:{},projects:{numProjects:0}}};
 vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../host/base.jsx'),'utf8'),ctx);
 const get=()=>JSON.parse(ctx.PrBridgeBase.getPremiereState());
 const home=get();
 assert.equal(home.workspace,'empty');assert.equal(home.code,'NO_PROJECT');
 assert.equal(home.homeVisible,undefined);
 ctx.app.projects.numProjects=1;
 assert.equal(get().workspace,'unsavedDocument');
 ctx.app.projects={};
 assert.equal(get().workspace,'unknown');
 ctx.app.project.path='C:\\work\\Example.prproj';
 assert.equal(get().workspace,'projectWithoutSequence');assert.equal(get().code,'NO_ACTIVE_SEQUENCE');
 ctx.app.project.activeSequence={name:'seq',sequenceID:'7',timebase:'8467200000',getPlayerPosition:()=>({ticks:'0',seconds:0}),
  videoTracks:{numTracks:0},audioTracks:{numTracks:0}};
 assert.equal(get().workspace,'activeSequence');
 ctx.app.project=null;
 assert.equal(get().workspace,'unknown');
});
function fixture(t,mode='ok'){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'SK home '));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const projectPath=path.join(dir,'عينة & test.prproj');fs.writeFileSync(projectPath,'<PremiereData></PremiereData>');
 const doc={ok:true,projectPath,documentId:'a1c1de80-4163-46a4-8600-42939e0210ae'};
 const empty={ok:true,projectPath:null,unsavedDocument:false};
 let live=mode==='untitled'?{...empty,unsavedDocument:true}:mode==='other'?{...doc,projectPath:'another.prproj'}:empty;
 const stats={opens:0,legacy:0,locks:0};
 const host=async action=>{
  if(action==='projectStatus')return live;
  if(action==='projectLifecycle'){stats.legacy++;return doc}
  throw Error('UNEXPECTED_'+action);
 };
 const uxp={qualifiedHomeOpen:mode!=='deployed',heartbeat:()=>({workerVersion:mode==='old'?'0.5.3':'0.5.4'}),call:async(code,p)=>{
  stats.opens++;assert.equal(code,'library');assert.equal(p.action,'open-from-home');assert.equal(p.projectPath,projectPath);
  if(mode==='rejected')throw Error('UXP_OPEN_REFUSED');
  live=doc;
  if(mode==='lost')throw Error('REPLY_LOST');
  return mode==='id'?{...doc,documentId:'other'}:doc;
 }};
 const run=()=>execute({lock:()=>{stats.locks++;return ()=>stats.locks--}},host,{action:'open',projectPath},false,uxp);
 return {run,stats};
}
test('Home can use the UXP project API once and attach to the exact live result',async t=>{
 for(const kind of ['ok','lost']){
  const f=fixture(t,kind),r=await f.run();assert.equal(r.status,'success');assert.equal(r.confirmedByReadback,kind==='lost');
  assert.equal((await f.run()).attached,true);assert.deepEqual(f.stats,{opens:1,legacy:0,locks:0});
 }
});
test('a mismatched/untitled project or an uncertain call cannot cause a second open',async t=>{
 for(const [kind,code,n] of [['other','PROJECT_TARGET_MISMATCH',0],['untitled','CLOSE_EXISTING_PROJECT_FIRST',0],['rejected','UXP_OPEN_REFUSED',1],['id','PROJECT_OPEN_ID_MISMATCH',1]]){
  const f=fixture(t,kind);assert.equal((await f.run()).code,code);assert.deepEqual(f.stats,{opens:n,legacy:0,locks:0});
 }
 const old=fixture(t,'old');assert.equal((await old.run()).status,'success');
 assert.deepEqual(old.stats,{opens:0,legacy:1,locks:0});
});
test('a new worker heartbeat alone is insufficient to select Home UXP on a deployed build',async t=>{
 const current=fixture(t,'deployed');assert.equal((await current.run()).status,'success');
 assert.deepEqual(current.stats,{opens:0,legacy:1,locks:0});
});
