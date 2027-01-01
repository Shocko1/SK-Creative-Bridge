'use strict';
// Compare two opening adapters using the same generated six-stream fixture.
// No user project, unverified editor, arbitrary command or PID is accepted.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),assert=require('node:assert/strict');
const [opt,install,pid,original,sha,method]=process.argv.slice(2);
assert.ok(opt==='--compare'&&Number.isSafeInteger(+pid)&&+pid>0&&/^sync-test-[a-f0-9]{18}$/.test(original)&&/^[a-f0-9]{64}$/.test(sha)&&['cep','uxp'].includes(method));
const box=fs.realpathSync(install),use=require('node:module').createRequire(path.join(box,'The bridge/shared/cli.cjs'));
const io=use('./transport.cjs'),bound=use('./quiet-boundary.cjs'),scratch=use('./policy.cjs').scratch;
const ref=path.join(scratch,original),name='build-check-'+crypto.randomBytes(12).toString('hex');
const src=path.join(ref,'Sync.prproj'),dir=path.join(scratch,name),projectPath=path.join(dir,'Qualification.prproj');
const digest=file=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
let ticket,stamp,session;
function note(event,data={}){
 const row=JSON.stringify({event,method,at:new Date().toISOString(),...data});
 console.log(row);if(fs.existsSync(dir))fs.appendFileSync(path.join(dir,'observations.ndjson'),row+'\n');
}
const request=(route,input)=>io.request('pr','/'+route,input,session.id,75000);
const status=()=>request('project',{action:'status'});
async function cycle(action,params={}){
 const result=await bound.guarded('pr',()=>request('project',{action,projectPath,...params}),{expected:session.owner,requireQuiet:true});
 note(action,{result:result.status,reason:result.code,adapter:result.adapter||result.saveEvidence?.closeAdapter||'CEP',window:result.window});
 assert.ok(result.status==='success'&&result.window.status==='success'&&result.window.hooksReleased&&result.window.minimized&&!result.window.blockingDialog);
 return result;
}
async function main(){
 session=io.session('pr');
 const s=await io.state('pr'),build=s.editorBuild;
 assert.ok(s.uxpReady&&s.connected&&!s.projectPath&&s.editorPid===+pid&&build==='27.0.1.7'&&session.id===s.sessionId);
 const h=await request('health');assert.ok(h.uxpVersion==='0.5.9'&&!h.uxpBusy&&h.uxpTransport==='websocket-v3');
 const before=await status();assert.ok(before.status==='success'&&!before.unsavedDocument&&!before.projectPath);
 for(const f of [scratch,ref,src])assert.equal(fs.realpathSync(f),f);
 assert.equal(digest(src),sha);
 const events=fs.readFileSync(path.join(ref,'events.ndjson'),'utf8').trim().split('\n').map(JSON.parse);
 const original=events.find(x=>x.event==='checkpoint');
 assert.ok(events.at(-1).event==='complete'&&events.at(-1).final===sha&&original.doc&&original.target.sequenceId);
 fs.mkdirSync(dir);assert.equal(fs.realpathSync(dir),dir);
 for(const [i,item] of ['Six.mp4','Silent.mp4','External.wav'].entries()){
  const from=path.join(ref,item),to=path.join(dir,item);assert.equal(fs.realpathSync(from),from);
  assert.equal(digest(from),original.hashes[i]);
  fs.copyFileSync(from,to,fs.constants.COPYFILE_EXCL);assert.equal(digest(to),original.hashes[i]);
 }
 fs.copyFileSync(src,projectPath,fs.constants.COPYFILE_EXCL);assert.equal(digest(projectPath),sha);
 ticket=path.join(io.user,'Pr','qualify-'+name+'.json');
 stamp=JSON.stringify({session:session.id,pid:+pid,build,project:projectPath,adapter:session.pid,issued:Date.now(),compareHome:method==='uxp'});
 fs.writeFileSync(ticket,stamp,{flag:'wx'});
 note('start',{projectPath});
 const opened=await cycle('open');
 assert.equal(opened.adapter==='UXP.Project.open',method==='uxp');
 assert.equal(opened.documentId,original.doc);
 assert.equal(opened.activeSequenceId,original.target.sequenceId);
 assert.equal(digest(projectPath),sha);
 const timeline=await request('timeline',{target:{projectPath,sequenceId:opened.activeSequenceId},limit:40});
 assert.equal(timeline.totalItems,23);
 const closed=await cycle('close',{documentId:opened.documentId});
 assert.equal(closed.saveEvidence.closeAdapter,'UXP.Project.close');
 assert.equal(closed.saveEvidence.after.sha256,digest(projectPath));
 for(const ms of [400,1600]){
  await new Promise(resolve=>setTimeout(resolve,ms));
  const now=await status(),live=await io.state('pr');
  assert.ok(now.status==='success'&&!now.unsavedDocument&&!now.projectPath&&live.uxpReady&&live.sessionId===s.sessionId);
 }
 assert.equal(digest(src),sha);note('complete',{keptRevision:true,clips:23,home:true});
}
main().catch(e=>{note('failed',{message:e.message.slice(0,240),line:e.stack?.split('\n')[1]});process.exitCode=1})
.finally(()=>{if(ticket&&fs.existsSync(ticket)&&fs.readFileSync(ticket,'utf8')===stamp)fs.unlinkSync(ticket);io.close()});
