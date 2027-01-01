'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {PNG}=require('../vendor/pngjs'),{pending}=require('../src/pending.cjs'),{execute}=require('../src/frames.cjs');
const width=112,height=80;
function pattern(text=true){
 const p=new PNG({width,height});
 for(let y=0;y<height;y++)for(let x=0;x<width;x++){
  const r=Math.round(215-111*y/height),i=(y*width+x)*4,mark=text&&y>14&&y<66&&y%6<3&&x>30&&x<82&&x%7<3;
  p.data.set(mark?[242,228,197,255]:[r,r-15,Math.round(r*.32),255],i);
 }
 return p;
}
test('a yellow ramp alone does not indicate pending media',()=>{
 assert.equal(pending(pattern().data,width,height),true);
 assert.equal(pending(pattern(false).data,width,height),false);
 assert.equal(pending(Buffer.alloc(16),width,height),false);
});
function sample(t,mode){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'sk-slate-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const folder=path.join(root,'One time use things');fs.mkdirSync(folder);
 const stamp=PNG.sync.write(pattern()),normal=PNG.sync.write(pattern(false));
 const frame={seconds:1,outputPath:path.join(folder,'frame.png')};
 const calls=[],transport={ready:()=>true,call:async(action,p)=>{
  assert.equal(action,'frames');calls.push(p);
  const file=path.join(root,'new-'+calls.length+'.png');
  fs.writeFileSync(file,calls.length===1||mode==='never'?stamp:normal,{flag:'wx'});
  return {frames:p.frames,privateFrames:[file],playheadBefore:1,playheadAfter:mode==='changed'&&calls.length>1?2:1};
 }};
 let locked=false;
 const store={root,lock:()=>{assert.ok(!locked);locked=true;return ()=>{locked=false}}};
 const q={target:{projectPath:'P',sequenceId:'S'},frames:[frame],width,height};
 return {file:frame.outputPath,calls,normal,run:async()=>{
  const r=await execute(store,transport,q,async()=>{assert.ok(locked);assert.ok(!fs.existsSync(frame.outputPath))});
  assert.equal(locked,false);return r;
 }};
}
test('retry only a pending read and publish the verified replacement once',async t=>{
 const a=sample(t,'settle'),r=await a.run();
 assert.equal(r.status,'success');assert.equal(a.calls.length,2);assert.equal(r.receipts[0].pendingRetries,1);
 assert.deepEqual(fs.readFileSync(a.file),a.normal);
});
test('pending media cannot spin forever or get marked decoded',async t=>{
 const a=sample(t,'never'),r=await a.run();
 assert.equal(r.code,'FRAME_MEDIA_PENDING');assert.equal(r.nextIndex,0);assert.equal(a.calls.length,6);
 assert.ok(!fs.existsSync(a.file));
});
test('retry must retain the playhead',async t=>{
 const a=sample(t,'changed'),r=await a.run();
 assert.equal(r.code,'FRAME_PLAYHEAD_CHANGED');assert.ok(!fs.existsSync(a.file));
});
