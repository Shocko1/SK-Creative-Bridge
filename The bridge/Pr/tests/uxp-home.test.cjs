'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('fs'),os=require('os'),path=require('path');
const {execute}=require('../uxp/library.js'),{guard}=require('../src/persistence.cjs');
const guid='1edaf012-3456-4567-8901-234567890abc',alt=guid.replace('1eda','2eba');
const projectPath='F:\\A demo\\Test.prproj';
function fixture(){
 const calls=[],project={path:projectPath,guid,async close(options){calls.push(options);api.active=null;return true}};
 const api={active:project,Project:{
  getActiveProject:async()=>api.active,getProject:async id=>api.active?.guid===id?api.active:null,
  open:async(file,opts)=>{calls.push(opts);return api.active={guid,path:file}},
  createProject:async file=>{calls.push(file);return api.active={guid,path:file}}
 },CloseProjectOptions:class{
  setShowCancelButton(v){this.showCancelButton=v}
  setPromptIfDirty(v){this.promptIfDirty=v}
  setSaveWorkspace(v){this.saveWorkspace=v}
  setIsAppBeingPreparedToQuit(v){this.isAppBeingPreparedToQuit=v}
 },OpenProjectOptions:class{
  setAddToMRUList(v){this.add=v}
  setShowWarningDialog(v){this.warning=v}
  setShowLocateFileDialog(v){this.locate=v}
  setShowConvertProjectDialog(v){this.convert=v}
 }};
 const run=(action,params)=>execute(api,{action,projectPath,projectGuid:'{'+guid.toUpperCase()+'}',...params});
 return {calls,project,api,run};
}
test('Last saved close verifies identity and Home, keeps dirty confirmation and Cancel',async()=>{
 const f=fixture();
 const r=await f.run('close-saved');
 assert.deepEqual({...f.calls[0]},{promptIfDirty:true,showCancelButton:true,isAppBeingPreparedToQuit:false,saveWorkspace:false});
 assert.equal(r.after.home,true);assert.equal(r.closed,true);assert.equal(r.documentId,guid);
 assert.equal((await f.run('open-from-home')).documentId,guid);
 assert.deepEqual({...f.calls[1]},{warning:false,convert:false,locate:false,add:false});
 await assert.rejects(f.run('create-from-home'),/CLOSE_EXISTING_PROJECT_FIRST/);
 f.api.active=null;
 assert.equal((await f.run('create-from-home')).projectPath,projectPath);
});
test('No second close on cancel, no optimistic confirmation or close after project switch',async()=>{
 const f=fixture();
 await assert.rejects(f.run('close-saved',{projectGuid:alt}),/PROJECT_ID_CHANGED/);
 await assert.rejects(f.run('close-saved',{projectPath:'F:\\other.prproj'}),/PROJECT_TARGET_MISMATCH/);
 f.api.CloseProjectOptions.prototype.setPromptIfDirty=()=>{};
 await assert.rejects(f.run('close-saved'),/CLOSE_OPTIONS_UNVERIFIED/);
 assert.equal(f.calls.length,0);
 const g=fixture();
 g.project.close=async()=>false;
 await assert.rejects(g.run('close-saved'),/PROJECT_CLOSE_NOT_CONFIRMED/);
 g.project.close=async()=>true;
 await assert.rejects(g.run('close-saved'),/PROJECT_STILL_OPEN/);
 let count=0;f.api.active={path:'',guid:alt};
 f.api.Project.open=f.api.Project.createProject=async()=>{count++};
 const s=await f.run('document-state');
 assert.equal(s.unsavedDocument,true);assert.equal(s.home,false);
 for(const action of ['open-from-home','create-from-home'])await assert.rejects(f.run(action),/CLOSE_EXISTING_PROJECT_FIRST/);
 assert.equal(count,0);
});
test('Only a qualified last document uses UXP, uncertain reply cannot fall through to another close',async t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'uxp-close-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const projectPath=path.join(root,'demo.prproj');
 fs.writeFileSync(projectPath,'<PremiereData>bytes</PremiereData>');
 for(const [qualified,count,mode,code] of [[false,1,'normal'],[true,2,'normal'],[true,1,'normal'],[true,1,'lost','HOST_REPLY_UNCERTAIN'],[true,1,'another','HOST_REPLY_UNCERTAIN'],[true,1,'other-id','HOST_REPLY_UNCERTAIN']]){
  let saves=0,cep=0,uxp=0;
  const project={projectPath,projectCount:count,documentId:guid,dirty:null};
  const run=guard(async(action,p)=>{
   if(action==='projectTree')return {ok:true,project,items:[]};
   if(action==='projectLifecycle'){assert.equal(p.action,'save');saves++;return {ok:true,...project,saveResult:0}}
   if(action==='projectCloseSaved'){cep++;return {ok:true,closed:true}}
   throw Error(action);
  },{canCloseLast:file=>qualified&&file===projectPath,async call(op,p){
   assert.equal(op,'library');assert.equal(p.action,'close-saved');uxp++;
   if(mode==='lost')throw Error('UXP_TIMEOUT');
   return {ok:true,closed:true,documentId:mode==='other-id'?alt:guid,after:{home:mode!=='another',projectPath:null,unsavedDocument:false}};
  }});
  const out=await run('projectLifecycle',{projectPath,action:'close'});
  assert.equal(out.code,code);assert.equal(out.ok,!code);assert.equal(saves,1);
  assert.equal(uxp,qualified&&count===1?1:0);assert.equal(cep+uxp,1);
  if(!code)assert.equal(out.saveEvidence.after.sha256,out.saveEvidence.afterClose.sha256);
 }
});
