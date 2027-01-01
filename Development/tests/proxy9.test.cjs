'use strict';
const fs=require('fs'),path=require('path'),os=require('os'),assert=require('assert/strict'),{test}=require('node:test'),cp=require('node:child_process');
const proxy=require('../../The bridge/Workflows/Media/proxy.cjs');
const box=process.env.SK_TEST_BOX||path.resolve(__dirname,'../..');
const exec=(ff,args)=>cp.execFileSync(ff,['-v','error','-nostdin','-n',...args],{windowsHide:true,timeout:60000});
test('proxy rejects interlaced media and aspect changes',()=>{
 assert.throws(()=>proxy.dimensions({width:100,height:100,field_order:'tt'},2),/INTERLACED/);
 assert.throws(()=>proxy.dimensions({width:641,height:360},2),/ASPECT/);
 assert.deepEqual(proxy.dimensions({width:1920,height:1080},2),[960,540]);
});
for(const spec of ['stereo','5.1','VFR','silent','two streams'])test('decode and verify real proxy '+spec,async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'sk-proxy9-'));
 t.after(()=>fs.rmSync(dir,{force:true,recursive:true}));
 const [ff]=proxy.tools(box),src=path.join(dir,'صورة & 29.97.mov'),dest=path.join(dir,'proxy.mov');
 const s=spec==='silent',m=spec==='two streams',v=spec==='VFR',sur=spec==='5.1';
 const sine=['-f','lavfi','-i','sine=d=2:r=48000:f=440'];
 exec(ff,['-f','lavfi','-i','testsrc2=s=640x360:r=30000/1001:d=2',...(s?[]:sine),...(m?sine:[]),'-map','0:v',...(s?[]:['-map','1:a']),...(m?['-map','2:a']:[]),
 ...(v?['-vf',"select='not(eq(mod(n,3),2))+eq(n,59)'",'-fps_mode','passthrough']:[]),
 '-threads','2','-c:v','libx264','-bf','0','-pix_fmt','yuv420p','-preset','ultrafast','-video_track_timescale','30000',
 ...(s?[]:['-c:a',sur||m?'pcm_s16le':'aac','-ac',sur?'6':m?'1':'2']),...(!v?['-timecode','01:00:02;03']:[]),src]);
 const out=await proxy.generate(box,src,dest);
 assert.equal(out.frames,v?41:60);assert.equal(out.width,320);assert.equal(out.channels.length,s?0:m?2:1);
 assert.equal(out.variable,v);
 assert.ok((await proxy.generate(box,src,dest)).reused);
 fs.appendFileSync(dest,'X');await assert.rejects(proxy.generate(box,src,dest),/PROXY_CHANGED/);
});
