'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path');
const fs=require('node:fs'),os=require('node:os'),{execFileSync}=require('node:child_process');
const {probeFile}=require('../../Pr/src/media.cjs'),delivery=require('../delivery.cjs');
const {validateRequest,revision}=require('../direct-format.cjs');
const {execute}=require('../bridge.cjs'),{Store}=require('../../Pr/src/store.cjs');
const request=(format,ext,expect)=>({action:'composition',format,outputPath:path.resolve('test.'+ext),expect});
const video=videoCodec=>({videoCodec,width:160,height:96});
const wav=request('Waveform Audio','wav',{audioStreams:1}),mp3=request('MP3','mp3',{audioCodec:'mp3'});
const aif=request('AIFF','aif',{videoStreams:0,audioStreams:1,audioCodec:'pcm_s16be'});
const h264=request('H.264','mp4',video('h264'));
const mov={...request('QuickTime','mov',video('prores')),presetSha256:'dafaae6b90706be994597010f58bdf3369cd093e9f9b6820b83e5c721ac48741'};
const audio=codec_name=>({codec_type:'audio',codec_name,channels:2});
const pic={codec_type:'video',codec_name:'mjpeg',disposition:{attached_pic:1}};
const track={codec_type:'video',codec_name:'h264',width:160,height:96,avg_frame_rate:'25/1'};
const rendered={duration:1,fps:25};
const mock=(format_name,streams,tags={})=>({format:{duration:1,format_name,tags},streams});
const verify=(request,data)=>delivery.checkMedia(data,rendered,request.expect,request);
function scratch(t){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'sk-direct-contract-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 return dir;
}
test('reject incompatible stream claims, extensions and codecs before contacting Adobe',()=>{
 for(const p of [wav,mp3,aif,h264,mov])validateRequest(p);
 for(const p of [{...wav,expect:{audioStreams:1,videoStreams:1}},{...wav,expect:{audioCodec:'aac'}},
  {...mp3,expect:{audioStreams:2}},{...mp3,expect:{audioStreams:1,hasAlpha:false}},
  {...wav,outputPath:mp3.outputPath},{...mov,expect:{...mov.expect,videoStreams:2}},
  request('Animated GIF','gif',{...video('gif'),audioStreams:1})])
  assert.throws(()=>validateRequest(p),/DIRECT_DELIVERY_EXPECTATIONS_REQUIRED/);
});
test('audio-only direct contract rejects video, artwork, wrong audio, other containers and hidden extra streams',()=>{
 const pcm=audio('pcm_s16le');
 assert.equal(verify(wav,mock('wav',[pcm])).videoStreams,0);
 assert.throws(()=>verify(wav,mock('matroska,webm',[track,audio('aac')])),/CONTAINER/);
 assert.throws(()=>verify(wav,mock('wav',[track,pcm])),/VIDEO_STREAM/);
 assert.throws(()=>verify(wav,mock('wav',[audio('aac')])),/CODEC/);
 assert.throws(()=>verify(wav,mock('wav',[pcm,pcm])),/AUDIO_STREAM/);
 assert.throws(()=>verify(aif,mock('aiff',[pcm])),/CODEC/);
 assert.throws(()=>verify(mp3,mock('mp3',[audio('mp3'),pic])),/VIDEO_STREAM/);
 assert.throws(()=>verify(mp3,mock('mp3',[audio('mp3'),{codec_type:'attachment'}])),/UNEXPECTED_STREAM/);
 assert.throws(()=>verify(mp3,mock('mp3',[audio('aac')])),/CODEC/);
});
test('MP4 and MOV share a demuxer but have different major brands and preset-specific codec tags',()=>{
 const shared='mov,mp4,m4a,3gp,3g2,mj2',qt={major_brand:'qt  '};
 const prores={...track,codec_name:'prores',codec_tag_string:'apcn'};
 assert.throws(()=>verify(h264,mock(shared,[track],qt)),/CONTAINER/);
 assert.throws(()=>verify(mov,mock(shared,[prores],{major_brand:'mp42'})),/CONTAINER/);
 assert.throws(()=>verify(h264,mock(shared,[track,track],{major_brand:'mp42'})),/VIDEO_STREAM/);
 assert.throws(()=>verify(mov,mock(shared,[{...prores,codec_tag_string:'apch'}],qt)),/CODEC_TAG/);
 const valid=verify(mov,mock(shared,[prores,audio('pcm_s16le'),{codec_type:'data',codec_tag_string:'tmcd'}],qt));
 assert.equal(valid.videoCodecTag,'apcn');
 assert.equal(valid.directContract,revision);
 const mxf=request('MXF OP1a','mxf',video('prores'));
 assert.throws(()=>verify(mxf,mock('mxf',[prores],{operational_pattern_ul:'060e2b34.04010102.0d010201.10030000'})),/CONTAINER/);
});
test('replay re-probes pre-contract completed exports without dispatch or changing the original receipt',async t=>{
 const dir=scratch(t),root=path.join(dir,'toolbox');fs.mkdirSync(root);
 const store=new Store(root),target={projectPath:path.join(dir,'job.aep'),sequenceId:'AE-COMP-1'};
 const op={action:'status',target,operationId:'test'},file=store.journal(target,op.operationId);
 fs.mkdirSync(path.dirname(file),{recursive:true});
 const outputPath=path.join(dir,'old.wav');fs.writeFileSync(outputPath,'original output');
 const row={kind:'media-encoder-export',mode:'exporter',status:'complete',outputPath,sha256:await delivery.sha(outputPath),
  source:{composition:{guid:'legacy'}},request:{...op,...wav,outputPath},media:{audioStreams:1},rendered};
 const original=JSON.stringify(row);fs.writeFileSync(file,original);
 let calls=0;
 const query=data=>execute(store,()=>{calls++},op,async()=>data);
 assert.equal((await query(mock('wav',[track,audio('pcm_s16le')]))).code,'EXPORT_VIDEO_STREAM_MISMATCH');
 const pass=await query(mock('wav',[audio('pcm_s16le')]));
 assert.equal(pass.verified,true,pass.code);assert.equal(pass.directContract,revision);
 assert.equal(fs.readFileSync(file,'utf8'),original);assert.equal(calls,0);
});
test('a ready legacy output with a mismatched format is never linked to the delivery target',async t=>{
 const dir=scratch(t),stage=path.join(dir,'.sk-ame-test');fs.mkdirSync(stage);
 const outputPath=path.join(dir,'wrong.wav'),renderPath=path.join(stage,'wrong.wav');
 fs.writeFileSync(renderPath,'unpublished');
 const j={status:'ready',request:{...wav,outputPath},outputPath,renderPath,sha256:await delivery.sha(renderPath),rendered};
 await assert.rejects(delivery.deliver({root:dir},path.join(dir,'journal.json'),j,async()=>mock('wav',[audio('aac')])),/EXPORT_CODEC_MISMATCH/);
 assert.equal(fs.existsSync(outputPath),false);assert.equal(fs.existsSync(renderPath),true);
});

// Exercises the installed media tools. These are codec/container tests, never
// a qualification of Adobe, a preset, Dynamic Link or an encoder queue.
const root=path.resolve(__dirname,'../../..');
const tools=JSON.parse(fs.readFileSync(path.join(root,'Tools','tools.json'),'utf8').replace(/^\uFEFF/,''));
const ffmpeg=path.join(root,tools.ffmpeg);
test('qualification clock source is internally measurable and all profile requests fit preflight',t=>{
 const {profiles,verifyPattern,createPlate}=require('../../../Development/tests/live-direct-formats.cjs');
 for(const [format,ext,,expect] of Object.values(profiles))validateRequest(request(format,ext,expect));
 const file=path.join(scratch(t),'clock.mp4');
 createPlate(file);
 const clock=verifyPattern(file,{videoStreams:1,audioStreams:1});
 assert.equal(clock.frames,50);assert.ok(Math.abs(clock.hz-1000)<5);
});
for(const [p,codec,options=[]] of [
 [h264,'libx264'],[request('HEVC (H.265)','mp4',video('hevc')),'libx265',['-x265-params','pools=none:frame-threads=1:log-level=error']],
 [mov,'prores_ks',['-profile:v','2','-pix_fmt','yuv422p10le']],
 [request('MXF OP1a','mxf',video('mpeg2video')),'mpeg2video'],
 [request('AVI','avi',video('mjpeg')),'mjpeg'],[request('Animated GIF','gif',video('gif')),'gif'],
 [wav,'pcm_s16le'],[mp3,'libmp3lame'],[aif,'pcm_s16be']
]){
 test('real ffprobe and full decode of '+p.format,async t=>{
  const file=path.join(scratch(t),path.basename(p.outputPath)),isVideo=!!p.expect.videoCodec;
  const input=isVideo?'testsrc2=s=160x96:r=25:d=1':'anullsrc=r=48000:cl=stereo:d=1';
  execFileSync(ffmpeg,['-nostdin','-v','error','-f','lavfi','-i',input,'-threads','1',isVideo?'-c:v':'-c:a',codec,...options,file],
    {windowsHide:true,timeout:15000});
  const data=await probeFile(root,file),media=verify(p,data);
  assert.equal(media.videoStreams,isVideo?1:0);assert.equal(media.audioStreams,isVideo?0:1);
  assert.equal((await delivery.decode(root,file,media)).framesScanned,isVideo?25:0);
  if(isVideo)assert.throws(()=>verify(wav,data),/EXPORT_CONTAINER_MISMATCH/);
 });
}
