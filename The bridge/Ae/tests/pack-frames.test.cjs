'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const pack=require('../src/pack-frames.cjs'),seq=require('../src/render-sequence.cjs');
const {hash}=require('../../Pr/src/store.cjs');
async function sample(t){
 const folder=fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()),'sk-test-render-'));
 t.after(()=>{
  assert.equal(fs.realpathSync.native(folder),folder);
  for(const n of [3,4,5]){
   const file=path.join(folder,'frame_00000'+n+'.tif');
   if(fs.existsSync(file))fs.unlinkSync(file);
  }
  fs.rmdirSync(folder);
 });
 for(const n of [3,4])fs.writeFileSync(path.join(folder,'frame_00000'+n+'.tif'),Buffer.from([1,2,3,n]));
 const projectPath=path.join(path.dirname(folder),'project.aep');
 const p={projectPath,renderOperationId:'ae-blue',operationId:'video-blue',compId:17,outputPath:path.join(path.dirname(folder),'blue.mov')};
 const f={frameExtension:'tif',first:3,last:4,frames:2,fps:30000/1001};
 const target=pack.inputs(p),files=seq.sequence(folder,f),rows=await seq.hashes(files);
 const data={kind:'render',imageSequence:true,status:'complete',stage:'complete',operationId:'ae-blue',target,changeVerified:true,outputPath:folder,
 snapshot:{format:f,sourceHash:'b'.repeat(64)},result:{verified:true,persistence:'artifactVerified',outputPath:folder,projectSha256:'b'.repeat(64),
 composition:{id:17,pixelAspect:1,width:10,height:10},media:{hasAlpha:true,width:10,height:10,audioStreams:0,fps:f.fps},frames:2,sha256:hash(rows)},
 artifacts:rows.map((r,i)=>({file:files[i].file,sha256:r.sha256,size:r.bytes}))};
 return {folder,p,target,data,access:{allowed:v=>v},file:files[0].file};
}
test('a completed frame render alone can feed the local movie step',async t=>{
 const {p,target,data,access}=await sample(t);
 const proof=await pack.verifiedFrames(data,p,target,access);
 assert.equal(proof.result.composition.id,17);
 for(const change of [{imageSequence:false},{stage:'rendering'},{operationId:'sibling'},{target:{...target,sequenceId:'AE-COMP-19'}}])
  await assert.rejects(pack.verifiedFrames({...data,...change},p,target,access),/VERIFIED_IMAGE_RENDER_REQUIRED|RENDER_TARGET_MISMATCH/);
 assert.throws(()=>pack.inputs({...p,outputPath:p.outputPath+'.mp4'}),/PRORES_MOV/);
 assert.throws(()=>pack.inputs({...p,operationId:'ae-blue'}),/RENDER_OPERATION/);
 await assert.rejects(pack.verifiedFrames(data,{...p,sourceSha256:'a'.repeat(64)},target,access),/RENDER_TARGET_MISMATCH/);
});
test('renamed, missing and silently changed frames cannot reach an encoder',async t=>{
 const {p,target,data,access,file}=await sample(t);
 fs.writeFileSync(file,Buffer.from([1,2,3,4]));
 await assert.rejects(pack.verifiedFrames(data,p,target,access),/RENDER_OUTPUT_CHANGED/);
 fs.renameSync(file,file.replace('000003','000005'));
 await assert.rejects(pack.verifiedFrames(data,p,target,access),/RENDER_SEQUENCE_GAP/);
 fs.unlinkSync(file.replace('000003','000005'));
 await assert.rejects(pack.verifiedFrames(data,p,target,access),/RENDER_SEQUENCE_INCOMPLETE/);
});
test('stable image2 paths, fractional fps, exact first and last frame and alpha channel',async t=>{
 const {data}=await sample(t);
 const args=pack.args('100% & عربي',data.snapshot.format,true,'out.mov');
 const get=k=>args[args.indexOf(k)+1];
 assert.equal(get('-pix_fmt'),'yuva444p10le');assert.equal(get('-frames:v'),'2');
 assert.equal(get('-start_number'),'3');assert.equal(get('-framerate'),String(30000/1001));
 assert.ok(get('-i').startsWith('100%% & عربي'));assert.ok(get('-i').endsWith('frame_%06d.tif'));
 assert.ok(args.includes('-n')&&args.includes('-an'));
});
