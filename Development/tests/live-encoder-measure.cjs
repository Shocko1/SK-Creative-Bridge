'use strict';
// Cold-queue measurement only. No batch-wide commands, no automatic retry.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const tr=require('../../The bridge/shared/transport.cjs'),policy=require('../../The bridge/shared/policy.cjs');
async function main(){
 const [flag,destination]=process.argv.slice(2);
 assert.ok(flag==='--run'&&path.isAbsolute(destination),'Explicit --run and a fresh authorized destination directory required');
 const p=await tr.request('pr','/project',{action:'status'});
 assert.equal(p.projectCount,1);assert.notEqual(p.dirty,true);
 const group=path.basename(path.dirname(p.projectPath));
 assert.match(group,/^pr-advanced-profiles-[A-Za-z0-9]{6}$/);
 assert.equal(p.projectPath,path.join(policy.scratch,group,'Fixture.prproj'));
 const last=JSON.parse(fs.readFileSync(path.join(path.dirname(p.projectPath),'evidence.ndjson'),'utf8').trim().split('\n').at(-1));
 assert.equal(last.name,'saved-active');assert.equal(last.sequenceId,p.activeSequenceId);assert.equal(last.documentId,p.documentId);
 assert.equal(crypto.createHash('sha256').update(fs.readFileSync(p.projectPath)).digest('hex'),last.savedHash);
 const presetPath=path.join(path.dirname(tr.session('pr').owner.exePath),'MediaIO','systempresets','4E49434B_48323634','00 - Match Source - High bitrate.epr');
 const outputPath=policy.allowed(path.join(destination,group+'-uxp-queue.mp4'),'export',true);
 const target={projectPath:p.projectPath,sequenceId:p.activeSequenceId};
 const request={action:'measure-queue',testOnly:true,engine:'uxp',target,operationId:group+'-encoder-measurement',outputPath,presetPath,
   presetSha256:crypto.createHash('sha256').update(fs.readFileSync(presetPath)).digest('hex'),range:{kind:'full'}};
 console.log(JSON.stringify({target,operationId:request.operationId,outputPath}));
 const r=await tr.request('pr','/export',request,null,95000);
 console.log(JSON.stringify({status:r.status,code:r.code,observed:r.observed}));
 assert.equal(r.status,'observed');assert.equal(r.observed.registered,r.observed.removed);
}
main().catch(e=>{console.error(e.message);process.exitCode=1}).finally(tr.close);
