'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const jobs=require('../../The bridge/shared/workspace.cjs'),{journal}=require('../../The bridge/shared/journal.cjs');
const {Store,atomic,read,hash}=require('../../The bridge/Pr/src/store.cjs');
const {indexFile,readById}=require('../../The bridge/Ae/src/receipts.cjs');
function fixture(t){
 const base=fs.mkdtempSync(path.join(os.tmpdir(),'sk-route-'));
 const home=path.join(base,'session'),box=path.join(base,'bridge');
 const roots=['الفيديو & A','another project'].map(s=>path.join(base,s));
 const files=roots.map(root=>path.join(root,'Editing Project','same.prproj'));
 for(const file of files){
  fs.mkdirSync(path.dirname(file),{recursive:true});
  fs.writeFileSync(file,'<PremiereData></PremiereData>');
 }
 atomic(path.join(home,'access.json'),{roots:roots.map(dir=>({dir,permissions:['read','edit','export']}))});
 const store=new Store(box,{useJobPaths:true,userDirectory:home});
 const options={home,box},ledger=journal(undefined,options);
 const target={projectPath:files[0],sequenceId:'1'};
 t.after(()=>{assert.ok(jobs.within(os.tmpdir(),base)&&path.basename(base).startsWith('sk-route-'));fs.rmSync(base,{recursive:true,force:true})});
 return {store,options,ledger,target,files,roots,home,box};
}
test('identical project names, distinct roots and independent Adobe diagnostics',t=>{
 const {store,files,roots,home,box}=fixture(t);
 for(let i=0;i<2;i++){
  const target={projectPath:files[i],sequenceId:'same'};
  for(const [app,name] of [['pr','Premiere'],['me','Media Encoder'],['ae','After Effects']]){
   const adapter=store.recorder(app);
   const file=adapter.journal(target,'same');
   assert.ok(file.startsWith(path.join(roots[i],'SK Runtime',name,'operations')+path.sep));
   atomic(file,{status:'complete',app});
   const result=adapter.report(target,'same',{app,secret:'should not be retained'});
   assert.ok(result.reportPath.startsWith(path.join(roots[i],'SK Logs','Reports')));
   assert.equal(read(result.reportPath).secret,'[REDACTED]');
   const e=adapter.error('TARGET_MISMATCH','this is local',{journalPath:file});
   assert.equal(path.dirname(e),path.join(roots[i],'SK Logs','Errors'));
  }
 }
 assert.equal(jobs.roots(home,box).length,2);
 const issue=store.error('ADAPTER_OFFLINE','technical',{unexpectedPath:files[0]});
 assert.equal(path.dirname(issue),path.join(box,'logs','Issues'));
 assert.equal(JSON.stringify(read(issue)).includes('same.prproj'),false);
 assert.equal(store.error('ADAPTER_OFFLINE','different message'),issue);
});
test('new client finds interrupted work and replays the original result after completion',t=>{
 const {ledger,target,options,roots,home,files}=fixture(t);
 const plan={operationId:'handoff-7',target};
 const {row}=ledger.begin(plan,['pr']);row.stage='cut';ledger.commit(row);
 const restarted=journal(undefined,options);
 assert.equal(restarted.list({action:'audit-applying'}).total,1);
 assert.ok(restarted.file(plan.operationId).startsWith(path.join(roots[0],'SK Runtime','Shared Operations')));
 const last=restarted.get({id:plan.operationId});
 assert.equal(last.stage,'cut');
 last.status='success';restarted.commit(last);
 assert.equal(fs.readdirSync(path.join(home,'active-operations')).length,0);
 assert.equal(restarted.list({action:'audit-applying'}).total,0);
 assert.equal(ledger.begin(plan,['pr']).replayed,true);
 assert.equal(ledger.get({id:plan.operationId,projectPath:files[0]}).status,'success');
 assert.throws(()=>ledger.begin({...plan,target:{...target,projectPath:files[1]}},['pr']),/CONFLICT/);
 assert.equal(ledger.list({projectPath:files[1]}).total,0);
 assert.equal(fs.existsSync(path.join(home,'operations')),false);
});
test('narrowing or removing the grant cannot silently split an existing job',t=>{
 const {target,options,ledger,home,roots}=fixture(t);
 const id='old-session'; const plan={operationId:id,target};
 const {row}=ledger.begin(plan,['pr']);row.status='success';ledger.commit(row);
 const dir=path.dirname(target.projectPath);
 for(const next of [[{dir,permissions:['read','edit']}],[]]){
  atomic(path.join(home,'access.json'),{roots:next});
  assert.equal(jobs.job(target.projectPath,options),roots[0]);
  assert.equal(ledger.get({id,projectPath:target.projectPath}).status,'success');
  assert.throws(()=>jobs.job(target.projectPath,{...options,create:true}),/RESTORE_ORIGINAL_JOB_GRANT/);
  assert.throws(()=>ledger.begin({operationId:'next',target},['pr']),/RESTORE_ORIGINAL_JOB_GRANT|PROJECT_SCOPE_REQUIRED/);
  assert.equal(fs.existsSync(path.join(dir,'SK Runtime')),false);
 }
 atomic(path.join(home,'access.json'),{roots:[{dir:roots[0],permissions:['read','edit']}]});
 assert.equal(jobs.job(target.projectPath,{...options,create:true}),roots[0]);
 assert.equal(ledger.begin(plan,['pr']).replayed,true);
});
test('normal editor startup inspects active references for open jobs and skips all completed and unrelated work',t=>{
 const {ledger,target,home,files}=fixture(t);
 const recent=ledger.begin({operationId:'live',target},['pr']);
 ledger.commit(recent.row);
 const complete=ledger.begin({operationId:'done',target},['pr']);
 complete.row.status='success';ledger.commit(complete.row);
 const other=ledger.begin({operationId:'other',target:{...target,projectPath:files[1]}},['ae']);
 ledger.commit(other.row);
 const old=path.join(home,'operations','5'.repeat(64)+'.json');
 fs.mkdirSync(path.dirname(old),{recursive:true});fs.writeFileSync(old,'broken old receipt');
 const protectedFiles=[old,ledger.file('done'),ledger.file('other')];
 const read=fs.readFileSync,opened=[];
 t.mock.method(fs,'readFileSync',function (file,...args){opened.push(file);return read(file,...args)});
 assert.equal(ledger.startup([], 'all').total,0);
 const scope=ledger.startup([{...target,connected:true}],'all');
 assert.equal(scope.status,'success');assert.equal(scope.total,1);
 assert.deepEqual(scope.items.map(i=>i.operationId),['live']);
 assert.ok(!protectedFiles.some(file=>opened.includes(file)));
 assert.equal(ledger.startup([{...target,connected:true}],'ae').total,0);
});
test('a job audit sees all three native writers without loading other job receipts',t=>{
 const {store,files,roots,options,box}=fixture(t);
 const audit=require('../../The bridge/shared/native-audit.cjs').auditNative;
 for(const projectPath of files)for(const app of ['pr','me','ae']){
  const file=store.recorder(app).journal({projectPath,sequenceId:'seq'},'x');
  atomic(file,{status:'pending',projectPath,operationId:'one',request:{token:'sensitive'}});
 }
 const all=audit({},path.join(box,'The bridge'),options);
 assert.equal(all.total,6);
 const scoped=audit({projectPath:files[0]},path.join(box,'The bridge'),options);
 assert.equal(scoped.total,3);
 assert.equal(scoped.byApp.me.otherOpen,1);
 assert.ok(scoped.items.every(v=>v.scope==='project'));
 assert.equal(JSON.stringify(scoped).includes('sensitive'),false);
 assert.equal(JSON.stringify(scoped).includes(roots[1]),false);
});
test('all hosts share a short-lived output reservation, including legacy collisions',t=>{
 const {home,roots,box,store}=fixture(t);fs.mkdirSync(box,{recursive:true});
 const {reserve,release}=require('../../The bridge/Me/delivery.cjs');
 const outputPath=path.join(roots[0],'out.mov'),job={outputPath,fingerprint:'ours'};
 const other={outputPath,fingerprint:'other'};
 reserve(store,job);
 assert.throws(()=>reserve(store.recorder('ae'),other),/EXPORT_OUTPUT_RESERVED/);
 release(store.recorder('me'),other);
 assert.throws(()=>reserve(store.recorder('me'),other),/EXPORT_OUTPUT_RESERVED/);
 release(store,job);
 assert.equal(fs.readdirSync(path.join(home,'export-reservations')).length,0);
 const legacy=new Store(box,{component:'aftereffects-bridge'});
 reserve(legacy,other);
 assert.throws(()=>reserve(store,job),/EXPORT_OUTPUT_RESERVED/);
 release(store,job);
 assert.throws(()=>reserve(store,job),/EXPORT_OUTPUT_RESERVED/);
 release(legacy,other);reserve(store,job);release(store,job);
});
test('legacy operation locations are readable and a new operation uses the job',t=>{
 const {store,target,box}=fixture(t);
 const old=new Store(box).journal(target,'old');
 atomic(old,{status:'applying'});
 assert.equal(store.journal(target,'old'),old);
 assert.ok(!jobs.within(box,store.journal(target,'fresh')));
});
test('AE indexes contain the target only inside its own job',t=>{
 const {store,target,roots}=fixture(t);
 const server={store:store.recorder('ae'),storage:{hash,read}};
 const index=indexFile(server,'one',target);
 assert.ok(index.startsWith(path.join(roots[0],'SK Runtime','After Effects','by-id')));
 atomic(index,{target,operationId:'one',fingerprint:'fp'});
 atomic(server.store.journal(target,'one'),{operationId:'one',target,fingerprint:'fp'});
 assert.deepEqual(readById(server,'one').target,target);
});
test('export staging belongs to the approved job and never lives in the toolbox',t=>{
 const {target,options,roots}=fixture(t);
 const dir=jobs.stage(target.projectPath,path.join(roots[0],'out.mp4'),'ame',options);
 assert.equal(path.dirname(dir),path.join(roots[0],'SK Temporary','Exports'));
 assert.throws(()=>jobs.safe(roots[0],'..','other'),/INVALID_JOB_COMPONENT/);
 assert.throws(()=>jobs.job(path.join(options.home,'private.prproj'),options),/PROTECTED_JOB_ROOT/);
});
test('no route is created outside the authorized workspace',t=>{
 const {options,ledger,home}=fixture(t);
 const projectPath=path.join(home,'private.prproj');
 assert.throws(()=>ledger.begin({operationId:'out',target:{projectPath}},['pr']),/PROJECT_SCOPE_REQUIRED/);
 assert.equal(fs.existsSync(path.join(home,'SK Runtime')),false);
});
