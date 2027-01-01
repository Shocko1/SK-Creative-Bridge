'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {execFileSync}=require('node:child_process');
const {execute}=require('../../Tools/Project/analysis/media.cjs');
const root=path.resolve(__dirname,'../..');
const read=file=>JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,''));
const config=read(path.join(root,'Tools','tools.json'));
const binary=path.resolve(root,config.ffmpeg);
const exe=fs.existsSync(binary)?binary:'ffmpeg';
function fixture(t,args,ext='mkv'){
    const outputRoot=fs.mkdtempSync(path.join(os.tmpdir(),'SK clips '));
    t.after(()=>fs.rmSync(outputRoot,{recursive:true,force:true}));
    const sourcePath=path.join(outputRoot,'مشهد 01.'+ext);
    execFileSync(exe,['-nostdin','-v','error','-n',...args,sourcePath],{windowsHide:true,timeout:60000});
    return {outputRoot,sourcePath};
}
test('real source PTS labels survive nonzero container start, verified frames are reused',async t=>{
    const input=fixture(t,['-f','lavfi','-i','testsrc2=s=200x100:r=8:d=2','-c:v','libx264','-output_ts_offset','4800']);
    const info=await execute('probe',input);
    assert.equal(info.duration,2);
    assert.equal(info.timing.samples[0].seconds,4800);
    const first=await execute('tiles',input);
    assert.equal(first.distinctFrames,16);assert.equal(first.reused,0);
    assert.equal(first.timestamps[0],4800);assert.equal(first.timestamps[15],4801.875);
    assert.equal(fs.readFileSync(first.outputPath).readUInt32BE(16),1536);
    const manifest=read(first.reportPath);
    assert.equal(manifest.cells[15].source.pts,'4801875');
    const second=await execute('tiles',input);
    assert.equal(second.outputPath,first.outputPath);assert.equal(second.reused,16);
    const dir=path.dirname(first.reportPath);
    for(const file of ['frame-05.png','cell-05.json','contact.png','manifest.json'])fs.unlinkSync(path.join(dir,file));
    const resumed=await execute('tiles',input);
    assert.equal(resumed.reused,15);assert.equal(read(resumed.reportPath).sha256,manifest.sha256);
    fs.appendFileSync(path.join(dir,'frame-08.png'),'damage');
    await assert.rejects(execute('tiles',input),/INCOMPLETE|CHANGED/);
});
test('a genuine 80-minute seek is reported in source time, before tile assembly',async t=>{
    const input=fixture(t,['-f','lavfi','-i','color=blue:size=32x32:rate=1:duration=4816','-c:v','libx264','-preset','ultrafast','-g','12']);
    const selected=await execute('tiles',{...input,start:4800,end:4816});
    assert.deepEqual(selected.timestamps,Array.from({length:16},(_,i)=>4800+i));
    assert.equal(selected.sourceStart,4800);
    await assert.rejects(execute('tiles',{...input,start:4816,end:4800}),/INVALID_MEDIA_RANGE/);
});
test('VFR samples retain source PTS and multiple audio channels remain discoverable',async t=>{
    const input=fixture(t,['-f','lavfi','-i','testsrc2=s=128x72:r=15:d=2','-f','lavfi','-i','anullsrc=r=48000:cl=stereo:d=2',
        '-map','0:v','-map','1:a','-vf',"select='if(lt(n,10),1,not(mod(n,3)))'",'-fps_mode','vfr','-c:v','libx264','-c:a','pcm_s16le']);
    const info=await execute('probe',input);
    assert.equal(info.streams.find(s=>s.codec_type==='audio').channels,2);
    assert.equal(info.timing.variableInSample,true);
    await assert.rejects(execute('tiles',{...input,outputRoot:path.join(root,'Tools')}),/PROTECTED_TOOLBOX/);
});
test('audio-only media can be inspected without generating imaginary frames',async t=>{
    const input=fixture(t,['-f','lavfi','-i','anullsrc=r=44100:cl=mono:d=1','-c:a','pcm_s16le'],'wav');
    const result=await execute('probe',input);
    assert.equal(result.videoStream,null);assert.equal(result.streams[0].channels,1);
    await assert.rejects(execute('tiles',input),/VIDEO_STREAM_REQUIRED/);
    await assert.rejects(execute('probe',{sourcePath:'https://example.com/clip.mp4'}),/LOCAL_ABSOLUTE_PATH_REQUIRED/);
});
