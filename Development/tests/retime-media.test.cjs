'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {execFileSync}=require('node:child_process');
const temp=fs.mkdtempSync(path.join(os.tmpdir(),'sk-retime-test-')),job=path.join(temp,'مشروع & check');
fs.mkdirSync(job);
process.env.LOCALAPPDATA=path.join(temp,'profile');
process.env.APPDATA=path.join(temp,'roaming');
const policy=require('../../The bridge/shared/policy.cjs');
const mod=require('../../The bridge/Workflows/Media/retime.cjs');
const box=process.env.SK_TEST_BOX||path.resolve(__dirname,'../..');
const executables=['ffmpeg','ffprobe'].map(n=>{
 const file=path.join(box,'Tools/In use/FFmpeg/bin',n+'.exe');
 return fs.existsSync(file)?file:n;
});
const [ff,fp]=executables;
const exe=(bin,args)=>execFileSync(bin,['-v','error',...args],{windowsHide:true,maxBuffer:4*1024**2});
const src=path.join(job,'source.mov'),out=name=>path.join(job,name+'.mov');
const video=file=>{
 const frames=exe(ff,['-i',file,'-map','0:v:0','-vf','scale=2:2,format=gray','-f','rawvideo','-']);
 return [...frames.filter((b,i)=>i%4===0)];
};
const audio=(file,index=0)=>{
 const b=exe(ff,['-i',file,'-map','0:a:'+index,'-ac','1','-ar','48000','-f','s16le','-']);
 return new Int16Array(b.buffer,b.byteOffset,b.length/2);
};
function freq(a){
 const begin=a.length>>2,end=a.length-begin;
 let n=0;
 for(let i=begin;i<end;i++)if(a[i]<0&&a[i+1]>=0)n++;
 return n*48000/(end-begin);
}
function tick(file){
 const a=audio(file,1);
 return a.findIndex(x=>Math.abs(x)>1500)/48000;
}
const run=p=>mod.run(p,{executables});
const base=(kind,extra={})=>({sourcePath:src,outputPath:out(kind),kind,mode:'preview',...extra});
async function create(p){
 const preview=await run(p);
 assert.equal(preview.preview,true);
 assert.equal(fs.existsSync(p.outputPath),false);
 const r=await run({...p,mode:'create',confirm:preview.planSha256});
 assert.equal(r.verified,true);
 assert.equal(r.frames,preview.frames);
 assert.equal(r.outputHash.length,64);
 return r;
}
const near=(x,y,d)=>assert.ok(Math.abs(x-y)<d,x+' expected near '+y);
let before;
test.before(()=>{
 policy.grant(job,['read','export']);
 exe(ff,['-f','lavfi','-i',"nullsrc=s=160x90:r=30:d=4,geq=lum='16+1.7*N':cb=128:cr=128",
  '-f','lavfi','-i','sine=frequency=440:sample_rate=48000:duration=4',
  '-f','lavfi','-i',"aevalsrc='if(between(t,1,1.08),0.5*sin(2*PI*800*t),0)':s=48000:d=4",
  '-map','0:v','-map','1:a','-map','2:a','-c:v','libx264','-pix_fmt','yuv420p','-g','30','-c:a','pcm_s16le','-ac:a:1','2',src]);
 before=fs.readFileSync(src);
});
test.after(()=>{
 try{
  if(before)assert.ok(before.equals(fs.readFileSync(src)),'input must be unchanged');
  assert.equal(fs.readdirSync(job).some(n=>n.startsWith('.sk-retime-')),false);
 }finally{
  assert.equal(path.dirname(temp),path.resolve(os.tmpdir()));
  assert.match(path.basename(temp),/^sk-retime-test-[A-Za-z0-9_-]+$/);
  fs.rmSync(temp,{recursive:true,force:true});
 }
});
test('2x speed keeps pitch and audio track order, replay checks content',async()=>{
 const p=base('speed',{rate:2});
 const r=await create(p),f=video(r.outputPath);
 assert.equal(f.length,60);
 assert.ok(f[59]>f[0]+200);
 assert.deepEqual(r.channels,['mono','stereo']);
 near(freq(audio(r.outputPath)),440,9);
 near(tick(r.outputPath),.5,.08);
 const replay={...p,mode:'create',confirm:r.planSha256};
 assert.equal((await run(replay)).reused,true);
 fs.appendFileSync(p.outputPath,'modified');
 await assert.rejects(run(replay),/OUTPUT_EXISTS/);
});
test('pitch-follow and fractional rate on a selected interval',async()=>{
 const r=await create(base('speed',{rate:2,startSeconds:.5,endSeconds:2.5,preservePitch:false,fps:'30000/1001',outputPath:out('pitch')}));
 near(freq(audio(r.outputPath)),880,18);
 near(tick(r.outputPath),.25,.09);
 near(r.seconds,1.001,.000001);
 assert.equal(r.samplesPerTrack,48048);
 near(video(r.outputPath)[0],30,9);
});
test('reverse includes audio, with cue in the mirrored time range',async()=>{
 const r=await create(base('reverse'));
 const f=video(r.outputPath);
 assert.equal(f.length,120);
 assert.ok(f[0]>f[119]+200);
 near(tick(r.outputPath),2.92,.01);
});
test('bounded reverse shards rejoin without duplicate boundaries',async()=>{
 const work=fs.mkdtempSync(path.join(temp,'pieces-'));
 const data=JSON.parse(exe(fp,['-show_streams','-show_format','-of','json',src]));
 const s=mod.settings({kind:'reverse'},data);
 s.parts=3;
 await mod.render(ff,s,src,work);
 const result=path.join(work,'render.mov');
 await mod.verify(ff,fp,s,result);
 const f=video(result);
 for(let i=1;i<f.length;i++)assert.ok(f[i-1]>=f[i]&&f[i-1]-f[i]<=5);
 near(tick(result),2.92,.01);
});
test('hold captures requested frame and generates exact per-track silence',async()=>{
 const r=await create(base('hold',{startSeconds:1,holdSeconds:1.5})),f=video(r.outputPath);
 assert.equal(f.length,45);
 near(f[0],59,4);
 assert.equal(new Set(f).size,1);
 for(const i of [0,1]){
  const a=audio(r.outputPath,i);
  assert.equal(a.length,72000);
  assert.ok(!a.some(x=>x!==0));
 }
});
for(const [r0,r1] of [[.5,1.5],[1.5,.5]])test('linear speed ramp '+r0+' to '+r1+' keeps visible and audible timing',async()=>{
 const r=await create(base('ramp',{rate:r0,endRate:r1,outputPath:out('ramp-'+r0)})),f=video(r.outputPath);
 assert.equal(f.length,120);
 near(f[60],59.4*(r0+1),6);
 near(freq(audio(r.outputPath)),440,12);
 const expected=2/(r0+Math.sqrt(r0*r0+2*(r1-r0)/4));
 near(tick(r.outputPath),expected,.12);
});
test('preview is scoped and confirmed, no existing file is overwritten',async()=>{
 const p=base('speed',{rate:2,outputPath:out('different')});
 const r=await run(p);
 await assert.rejects(run({...p,mode:'create',rate:1.5,confirm:r.planSha256}),/RETIME_PLAN_CHANGED/);
 assert.equal(fs.existsSync(p.outputPath),false);
 fs.writeFileSync(p.outputPath,'original');
 await assert.rejects(run({...p,mode:'create',confirm:r.planSha256}),/OUTPUT_EXISTS/);
 assert.equal(fs.readFileSync(p.outputPath,'utf8'),'original');
 await assert.rejects(run({...p,outputPath:path.join(temp,'outside.mov')}),/PROJECT_SCOPE_REQUIRED/);
 await assert.rejects(run({...p,outputPath:'bad.mov'}),/UNSAFE_PATH/);
 await assert.rejects(run({...p,outputPath:src}),/NEW_PHYSICAL_MOV_REQUIRED/);
 await assert.rejects(run({...p,rate:0}),/RATE_OUT_OF_RANGE/);
 await assert.rejects(run({...p,command:'no'}),/UNRECOGNIZED_FIELD/);
});
test('video-only 2x duration keeps its frame budget without synthesizing an audio stream',async()=>{
 const sourcePath=out('video-only');
 exe(ff,['-i',src,'-map','0:v','-c','copy',sourcePath]);
 const r=await create(base('speed',{sourcePath,outputPath:out('slow'),rate:.5}));
 assert.equal(r.audio,'none');
 assert.equal(r.frames,240);assert.equal(r.seconds,8);
 assert.deepEqual(r.channels,[]);
 assert.match(r.ptsSha256,/^[a-f0-9]{64}$/);
});
test('surround MOV keeps all 6 speaker channels',async()=>{
 const sourcePath=out('surround');
 exe(ff,['-i',src,'-f','lavfi','-i','anullsrc=r=44100:d=4:cl=5.1',
  '-map','0:v','-map','1:a','-c:v','copy','-c:a','pcm_s16le',sourcePath]);
 const r=await create(base('speed',{sourcePath,outputPath:out('surround-quick'),rate:1.5}));
 assert.deepEqual(r.channels,['5.1']);
 assert.equal(r.samplesPerTrack,128000);
});
test('pitch-follow ramp changes audible frequency as speed changes',async()=>{
 const r=await create(base('ramp',{rate:.5,endRate:1.5,preservePitch:false,outputPath:out('ramp-pitch')}));
 const samples=audio(r.outputPath);
 near(freq(samples.slice(0,96000)),330,25);
 near(freq(samples.slice(96000)),550,25);
});
test('changed input invalidates confirmation and existing output remains absent',async()=>{
 const sourcePath=out('changing-source');
 fs.copyFileSync(src,sourcePath,fs.constants.COPYFILE_EXCL);
 const p=base('speed',{sourcePath,rate:1.3,outputPath:out('mismatch')});
 const r=await run(p);
 fs.appendFileSync(sourcePath,'1234567');
 await assert.rejects(run({...p,mode:'create',confirm:r.planSha256}),/RETIME_PLAN_CHANGED/);
 assert.equal(fs.existsSync(p.outputPath),false);
});
