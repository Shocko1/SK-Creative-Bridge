'use strict';
// Continue a test after its cut was already committed. Read the receipt, never repeat the edit.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process');
const [install,base]=process.argv.slice(2),root=fs.realpathSync(install);
const use=require('node:module').createRequire(path.join(root,'The bridge/shared/cli.cjs'));
const tr=use('./transport.cjs'),pol=use('./policy.cjs'),{snapshot}=use('../Pr/src/persistence.cjs');
assert.match(base,/^pr-linked-[A-Za-z0-9]+$/);
const dir=path.join(pol.scratch,base),projectPath=path.join(dir,'SK Test.prproj');
assert.equal(pol.allowed(projectPath,'edit'),projectPath);
const rows=fs.readFileSync(path.join(dir,'receipts.ndjson'),'utf8').trim().split('\n').map(JSON.parse);
const receipt=rows.find(r=>r.action==='linked-razor'&&r.r.replayed===false).r;
assert.ok(receipt.verified&&receipt.saved&&receipt.left.length===4&&receipt.right.length===4);
const untouched=rows.find(r=>r.route==='timeline').r.items;
assert.equal(untouched.length,4);
const python=path.join(root,'Tools/In use/Python/python.exe');
const view=(...args)=>JSON.parse(cp.execFileSync(python,['-I','-B',path.join(root,'The bridge/shared/quiet_launch.py'),'pr',...args],{windowsHide:true,timeout:110000,encoding:'utf8'}));
async function main(){
 const a=await tr.state('pr'),target={projectPath,sequenceId:a.sequenceId};
 assert.ok(a.connected&&a.projectPath===projectPath&&a.sequenceId);
 assert.equal(snapshot(projectPath).sha256,receipt.saveEvidence.after.sha256);
 const req=(route,body)=>tr.request('pr','/'+route,body,a.sessionId,65000);
 const inspect=async()=>{
  const page=await req('timeline',{target,limit:20});
  assert.equal(page.totalItems,12);
  for(const row of untouched)assert.deepEqual(page.items.find(i=>i.nodeId===row.nodeId),row);
  for(const [i,ids] of [receipt.left,receipt.right].entries()){
   const k=i+4,nodeId=page.items.find(x=>x.start===k&&x.type==='video').nodeId;
   const links=await req('timeline-items',{target,action:'resolve-linked-clips',nodeId});
   assert.deepEqual(links.items.map(x=>x.nodeId).sort(),ids.slice().sort());
   assert.ok(links.items.every(x=>x.startTicks===String(254016000000*k)&&x.endTicks===String(254016000000*(k+1))&&
    x.inTicks===String(254016000000*(k-3))&&x.outTicks===String(254016000000*(k-2))));
  }
  return page.revision;
 };
 const close=async()=>{
  const s=await req('project',{action:'status'});
  assert.ok(s.projectPath===projectPath&&s.documentId&&s.dirty!==true);
  const save=await use('./quiet-boundary.cjs').guarded('pr',()=>req('project',{action:'close',projectPath,documentId:s.documentId}),{requireQuiet:true});
  assert.ok(save.closed&&save.window.minimized&&save.window.hooksReleased&&!save.window.blockingDialog);
  assert.ok(!(await tr.state('pr')).projectPath);
 };
 const v=view('--inspect');assert.ok(v.minimized&&!v.blockingDialog);
 const revision=await inspect();
 await close();
 const w=view('--project',projectPath,'--timeout','70');
 assert.ok(w.minimized&&w.hooksReleased&&w.pid===v.pid&&!w.blockingDialog);assert.equal(revision,await inspect());
 await close();
 const proof={groups:2,videoEach:1,audioEach:3,untouched:4,adapter:receipt.adapter,revision,projectPath,sequenceId:a.sequenceId,sha256:snapshot(projectPath).sha256};
 fs.writeFileSync(path.join(dir,'linked-result.json'),JSON.stringify(proof),{flag:'wx'});
 console.log(JSON.stringify(proof));
}
main().catch(e=>{console.error(e.stack?.slice(0,430));process.exitCode=1}).finally(tr.close);
