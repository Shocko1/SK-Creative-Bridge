'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{spawn}=require('node:child_process');
const {hash}=require('../../Pr/src/store.cjs');
const api=require('../aerender-supervisor.cjs');
const pause=ms=>new Promise(ok=>setTimeout(ok,ms));
function fixture(t){
 const root=fs.mkdtempSync(path.join(__dirname,'job-'));
 const workers=[];
 t.after(async()=>{
  for(const p of workers){try{api.cancel(p);}catch{}}
  for(let i=0;i<50&&workers.some(p=>p.child.exitCode===null);i++)await pause(100);
  if(workers.every(p=>p.child.exitCode!==null))fs.rmSync(root,{recursive:true,force:true});
 });
 return (operationId,source,early=false)=>{
  const dir=path.join(root,'The bridge','Me','runtime','renders',hash(operationId));
  fs.mkdirSync(dir,{recursive:true});
  const output=path.join(dir,'الاختبار & motion.tmp');
  const js=path.join(dir,'fixture.cjs');
  fs.writeFileSync(js,source);
  const command=[process.execPath,js,output].map(api.quote).join(' ');
  fs.writeFileSync(path.join(dir,'request.json'),JSON.stringify({operationId,exe:process.execPath,command,outputs:[output]}));
  const p={root,operationId,output};
  if(early)api.cancel(p);
  p.child=spawn(process.execPath,[require.resolve('../aerender-supervisor.cjs'),'--supervise',dir],
    {cwd:dir,windowsHide:true,shell:false,detached:true,stdio:'ignore'});
  workers.push(p);return p;
 };
}
async function until(p,predicate){
 for(let i=0;i<200;i++){
  const r=api.status(p);
  if(predicate(r))return r;
  if(r.status!=='pending')throw Error(JSON.stringify(r));
  await pause(100);
 }
 throw Error(JSON.stringify(api.status(p)));
}
test('Windows argument escaping and production executable guard',()=>{
 assert.equal(api.quote('clip & b'),'\"clip & b\"');
 assert.equal(api.quote('C:\\folder\\'),'\"C:\\folder\\\\\"');
 if(process.platform==='win32')assert.throws(()=>api.start({root:os.tmpdir(),operationId:'fixture',exe:process.execPath,
  args:['-output','x'],outputs:[process.execPath]}),/UNVERIFIED_RENDERER/);
});
test('isolated suspended worker and helper cancel without interrupting an independent worker',
 {skip:process.platform!=='win32'||process.env.SK_TEST_RENDER_JOB!=='1',timeout:35000},async t=>{
 const make=fixture(t);
 const a=make('one',String.raw`require('node:fs').writeFileSync(process.argv[2],'partial');
const child=require('node:child_process').spawn(process.execPath,['-e',"require('fs').writeFileSync('helper.started','ready');setTimeout(()=>{},15000)"],{stdio:'ignore',windowsHide:true});
setTimeout(()=>{},15000);`);
 const b=make('two',"setTimeout(()=>require('node:fs').writeFileSync(process.argv[2],'complete'),3500);");
 await until(a,r=>r.activeProcesses>=2&&fs.existsSync(a.output)&&fs.existsSync(path.join(path.dirname(a.output),'helper.started')));
 const holder=fs.openSync(a.output,'r');
 try{
  assert.equal(api.cancel(a).phase,'cancelRequested');
  const waiting=await until(a,r=>r.phase==='checkingOutputs'&&r.outputs?.[0].sharing==='busy');
  assert.equal(waiting.activeProcesses,0);assert.equal(waiting.status,'pending');
 }finally{fs.closeSync(holder);}
 const cancelled=await until(a,r=>r.phase==='cancelled');
 assert.equal(cancelled.outputs[0].sharing,'free');assert.equal(cancelled.activeProcesses,0);
 const completed=await until(b,r=>r.phase==='exited');
 assert.equal(completed.exitCode,0);assert.equal(completed.activeProcesses,0);
 assert.equal(fs.readFileSync(b.output,'utf8'),'complete');
 assert.equal(api.cancel(b).phase,'exited');
});
test('cancel before resume leaves no output and a confirmed empty job',
 {skip:process.platform!=='win32'||process.env.SK_TEST_RENDER_JOB!=='1',timeout:25000},async t=>{
 const make=fixture(t),p=make('early',"require('node:fs').writeFileSync(process.argv[2],'unexpected');",true);
 const result=await until(p,r=>r.phase==='cancelled');
 assert.equal(result.activeProcesses,0);assert.equal(result.outputs[0].sharing,'missing');
 assert.equal(fs.existsSync(p.output),false);
});
test('a sharing violation during status replacement never relaunches or erases the final receipt',t=>{
 const root=fs.mkdtempSync(path.join(__dirname,'job-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const operationId='busy-read',params={root,operationId};
 const dir=path.join(root,'The bridge','Me','runtime','renders',hash(operationId)),file=path.join(dir,'state.json');
 fs.mkdirSync(dir,{recursive:true});
 fs.writeFileSync(path.join(dir,'request.json'),JSON.stringify({operationId}));
 const receipt={operationId,status:'success',phase:'exited',exitCode:0,activeProcesses:0};
 fs.writeFileSync(file,JSON.stringify(receipt));
 const read=fs.readFileSync;
 let attempts=0,busy=2;
 t.mock.method(fs,'readFileSync',function(name,...opts){
  if(name===file&&attempts++<busy)throw Object.assign(Error('short share violation'),{code:'EBUSY'});
  return read.call(fs,name,...opts);
 });
 assert.deepEqual(api.status(params),receipt);assert.equal(attempts,3);
 attempts=0;busy=99;
 const blocked=api.status(params);
 assert.equal(blocked.phase,'readingStatus');assert.equal(blocked.status,'pending');assert.equal(blocked.cancellable,false);
 assert.equal(attempts,6);
 assert.equal(api.cancel(params).code,'RENDER_STATE_BUSY');busy=0;
 assert.deepEqual(api.status(params),receipt);
 assert.equal(fs.existsSync(path.join(dir,'cancel.request')),false);
 fs.writeFileSync(file,'{');
 assert.throws(()=>api.status(params),SyntaxError);
 fs.writeFileSync(file,JSON.stringify({...receipt,operationId:'other'}));
 assert.throws(()=>api.status(params),/RENDER_RECEIPT_MISMATCH/);
});


