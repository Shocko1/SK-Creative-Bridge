'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const test=require('node:test'),assert=require('node:assert/strict');
const {run}=require('../../The bridge/shared/maintenance.cjs'),{atomic}=require('../../The bridge/Pr/src/store.cjs');
const jobs=require('../../The bridge/shared/workspace.cjs');
function make(t){
 const base=fs.mkdtempSync(path.join(os.tmpdir(),'sk-maint-')),box=path.join(base,'Bridge'),home=path.join(base,'user');
 const job=path.join(base,'المشروع & archives'),dest=path.join(base,'Collection');
 for(const d of [box,job,home,dest])fs.mkdirSync(d);
 const project=path.join(job,'Untouched.aep');fs.writeFileSync(project,'media');
 const log=path.join(box,'logs','Issues','1'.repeat(24)+'.json');
 const local=path.join(job,'SK Logs','Reports','f'.repeat(32)+'.detail.json');
 const receipt=path.join(job,'SK Runtime','Premiere','operations','8'.repeat(64)+'.json');
 atomic(path.join(home,'access.json'),{roots:[{dir:job,permissions:['edit','read']}]});
 jobs.register(job,home);
 atomic(log,{type:'issue'});atomic(local,{detail:'secret'});atomic(receipt,{status:'complete'});
 fs.writeFileSync(path.join(box,'logs','Issues','notes.json'),'must be retained');
 const call=(...args)=>run(args,{box,home,authorize:(file)=>{assert.equal(file,project);return file;}});
 t.after(()=>{assert.equal(path.dirname(base),os.tmpdir());assert.match(path.basename(base),/^sk-maint-/);fs.rmSync(base,{recursive:true,force:true});});
 return {base,box,home,job,dest,project,log,local,receipt,call,args:['--scope','job','--projectPath',project]};
}
test('completed DL backup can be removed only after its journal unpins the transfer',async t=>{
 const {job,call,args}=make(t), id='a'.repeat(64);
 const record=path.join(job,'SK Runtime','Dynamic Link',id,'receipt.json');
 const backup=path.join(job,'SK Checkpoints','Dynamic Link',id,'before.prproj');
 atomic(record,{stage:'composition_saved',pinned:true});
 fs.writeFileSync(path.join(path.dirname(record),'receipt.lock'),'');
 atomic(backup,{x:1});
 const scope=[...args,'--group','checkpoints'];
 const v=await call(...scope);
 assert.equal(v.files,1);
 const action=[...scope,'--action','delete','--confirm',v.plan,'--finished'];
 await assert.rejects(call(...action),/UNRESOLVED/);
 atomic(record,{stage:'timeline_saved_verified',pinned:false});
 const done=await call(...action);
 assert.equal(done.files,1);assert.equal(done.originalsKept,false);
 assert.ok(fs.existsSync(record)&&!fs.existsSync(backup));
});
test('inventory reads metadata without parsing a report and copy verifies both copies',async t=>{
 const {call,log,local,dest}=make(t);
 fs.writeFileSync(log,'not JSON');
 const v=await call();
 assert.equal(v.files,1);assert.equal(v.skipped.other,1);assert.equal(v.bytes,8);
 assert.doesNotMatch(JSON.stringify(v),/secret|sk-maint/);
 const copy=await call('--action','collect','--destination',dest,'--confirm',v.plan);
 assert.equal(fs.readFileSync(path.join(copy.folder,'issues',path.basename(log)),'utf8'),'not JSON');
 assert.ok(fs.existsSync(local)&&fs.existsSync(log));
});
test('one job moves into a fresh folder with no action on assets, projects or technical issues',async t=>{
 const {call,job,project,log,local,receipt,dest,args}=make(t);
 const assets=path.join(job,'footage.mov');fs.writeFileSync(assets,'footage');
 const v=await call(...args);
 assert.equal(v.files,2);assert.equal(v.totals.runtime.files,1);
 const result=await call(...args,'--action','move','--finished','--destination',dest,'--confirm',v.plan);
 assert.ok(fs.existsSync(log)&&fs.existsSync(project)&&fs.existsSync(assets));
 assert.ok(!fs.existsSync(local)&&!fs.existsSync(receipt));
 assert.equal(result.files,2);
 assert.ok(fs.existsSync(path.join(result.folder,'reports',path.basename(local))));
 assert.ok(fs.existsSync(path.join(job,'SK Runtime','.sk-job.json')));
});
test('stale plans, live operations, locks and unsafe destinations block destructive steps',async t=>{
 const {call,receipt,local,box,args}=make(t);
 const group=[...args,'--group','reports'],plan=(await call(...group)).plan;
 const request=[...group,'--action','delete','--confirm',plan];
 await assert.rejects(call(...request),/CONFIRM_FINISHED_WORK/);
 atomic(receipt,{status:'interrupted'});
 await assert.rejects(call(...request,'--finished'),/UNRESOLVED_OPERATIONS/);
 atomic(receipt,{status:'success'});
 const lock=path.join(box,'The bridge','Pr','runtime','mutation.lock');atomic(lock,{});
 await assert.rejects(call(...request,'--finished'),/ACTIVE_BRIDGE_LOCK/);
 fs.unlinkSync(lock);
 await assert.rejects(call(...group,'--action','move','--confirm',plan,'--finished','--destination',path.dirname(local)),/SEPARATE_DESTINATION/);
 atomic(local,{changed:true,anotherField:5});
 await assert.rejects(call(...request,'--finished'),/RECHECK_MAINTENANCE_PLAN/);
 assert.ok(fs.existsSync(local));
});
test('manual delete affects only the selected generated category and never follows a directory link',async t=>{
 const {call,job,log,box,local}=make(t);
 const folder=path.join(box,'logs','Issues');
 const junction=path.join(folder,'linked');
 try{fs.symlinkSync(job,junction,'junction');}catch(e){if(e.code==='EPERM')return t.skip('ENV_JUNCTION_PRIVILEGE_DENIED');throw e;}
 const plan=await call();
 assert.equal(plan.files,1);assert.equal(plan.skipped.links,1);
 fs.unlinkSync(junction);
 const result=await call('--action','delete','--confirm',plan.plan,'--finished');
 assert.equal(result.files,1);
 assert.ok(fs.existsSync(local)&&!fs.existsSync(log));
 assert.equal(fs.readFileSync(path.join(folder,'notes.json'),'utf8'),'must be retained');
});
test('live job locators and arbitrary scratch data cannot be erased by cleanup shorthand',async t=>{
 const {call}=make(t);
 const plan=await call('--scope','index');
 assert.equal(plan.files,1);
 await assert.rejects(call('--scope','index','--action','delete','--finished','--confirm',plan.plan),/STILL_EXISTS/);
 await assert.rejects(call('--scope','scratch','--action','delete','--finished'),/INVENTORY_ONLY/);
 await assert.rejects(call('--scope','job'),/CHOOSE_ONE/);
});

test('clean checkout ignores only the empty top-level Git placeholders',async t=>{
 const {box,call}=make(t),scratch=path.join(box,'One time use things');
 fs.mkdirSync(scratch);
 fs.writeFileSync(path.join(scratch,'.gitkeep'),'');
 fs.writeFileSync(path.join(box,'logs','Issues','.gitkeep'),'');
 assert.equal((await call('--scope','scratch')).files,0);
 assert.equal((await call()).skipped.other,1); // notes.json from make()
 fs.writeFileSync(path.join(scratch,'.gitkeep'),'work');
 assert.equal((await call('--scope','scratch')).files,1);
});
