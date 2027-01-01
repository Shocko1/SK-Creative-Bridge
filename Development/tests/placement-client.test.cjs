'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {place,binding}=require('../../Tools/Project/motion/place.cjs');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
test('Placement explicitly verifies the project registry and bridge module',()=>{
 const root=path.resolve(__dirname,'../..');
 assert.equal(binding(root),path.join(root,'The bridge/shared/bridge-client.cjs'));
 assert.throws(()=>binding('..'),/EXPLICIT_WORKSPACE_REQUIRED/);
 assert.throws(()=>binding(__dirname));
});
test('No dispatch to a stale session, wrong project or sequence. Media and alpha MOV use identical checks.',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'SK-motion-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const projectPath=path.join(dir,'مثال & Place.prproj'),other=path.join(dir,'other.prproj');
 fs.writeFileSync(projectPath,'fixture');fs.writeFileSync(other,'fixture');
 const target={sessionId:'one',sequenceId:'S',projectPath,documentId:'doc'};
 const req={operationId:'insert',kind:'media',target,sourcePath:path.join(dir,'overlay.mov'),videoTrack:2,audioTrack:1,start:5,duration:0.5};
 const submitted=[];
 const invoke=async(cmd,p)=>{
  if(cmd==='state')return {hosts:[{app:'pr',connected:true,...target}]};
  submitted.push(p);return {status:'success'};
 };
 for(const diff of [{projectPath:other},{sequenceId:'no'},{sessionId:'no'},{documentId:'fake'}])
   await assert.rejects(()=>place({...req,target:{...target,...diff}},invoke),/_CHANGED/);
 assert.equal(submitted.length,0);
 for(const file of ['footage.mp4','accent.mov']){
  const r=await place({...req,sourcePath:path.join(dir,file)},invoke);
  assert.equal(r.status,'success');assert.equal(submitted.at(-1).action,'pr.timeline.place');
  assert.equal(submitted.at(-1).target.sequenceId,target.sequenceId);
  assert.equal(submitted.at(-1).input.videoTrack,2);
 }
});
