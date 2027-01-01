'use strict';
// Independent picture + sound measurements for a generated clip.
// Run through live-profiles.cjs --new only. This module never edits a host.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const modes={
 'qe-clock-half':[0.5,false],'qe-clock-threehalves':[1.5,false],'qe-clock-double':[2,false],
 'qe-clock-triple':[3,false],'qe-clock-doubleback':[2,true],'qe-clock-reverse':[1,true],
 'qe-clock-tenth':[0.1,false],'qe-clock-ten':[10,false]
};
function plan(names){
 const requests=Object.create(null);
 for(const name of names){
  if(Object.hasOwn(modes,name)){requests[name]=modes[name];continue;}
  const match=/^qe-clock-(0|[1-9]|10)(?:p([0-9]{1,6}))?(-reverse)?$/.exec(name);
  assert.ok(match,'UNKNOWN_CLOCK_PROFILE');
  const rate=Number(match[1]+'.'+(match[2]||'0')),reversed=!!match[3];
  assert.ok(rate>=0.1&&rate<=10&&(rate!==1||reversed),'INVALID_CLOCK_RATE');
  requests[name]=[rate,reversed];
 }
 // Six equal tone intervals, 6–30 seconds of source. A batch shares one
 // source, so every requested result must fit an integer 30 fps timeline.
 const rates=Object.values(requests).map(([rate])=>Math.round(rate*1e6));
 for(let n=180;n<=900;n+=6){
  if(!rates.every(rate=>(n*1e6)%rate===0&&n*1e6/rate<=2700))continue;
  const image="nullsrc=size=640x360:rate=30:duration="+n/30+",geq=lum='if(lt(Y,H/2),32+32*floor(N/"+n/6+"),32+192*mod(floor(N/pow(2,floor(8*X/W))),2))':cb=128:cr=128";
  const sound='aevalsrc=0.25*sin(2*PI*(250+100*floor(t/'+n/180+'))*t):s=48000:d='+n/30;
  return {sourceFrames:n,modes:requests,image,sound};
 }
 throw Error('NO_BOUNDED_WHOLE_FRAME_CLOCK_TRY_SEPARATE_RATES');
}
function checkClock(pixels,pcm,rate,reversed,sourceFrames=180){
 const frames=Math.round(sourceFrames/rate),seconds=frames/30,segment=sourceFrames/6;
 assert.ok(Number.isInteger(segment)&&segment>=30&&segment<=150&&frames<=2700,'INVALID_CLOCK_SIZE');
 assert.equal(frames*Math.round(rate*1e6),sourceFrames*1e6,'NONINTEGRAL_CLOCK_RATE');
 assert.equal(pixels.length,frames*16,'CLOCK_FRAME_COUNT');
 assert.equal(pcm.length%4,0,'CLOCK_STEREO_ALIGNMENT');
 const samplesPerChannel=pcm.length/4;
 assert.ok(Math.abs(samplesPerChannel-seconds*48000)<=2048,'CLOCK_AUDIO_DURATION');
 // Decode the eight luminance bits on every frame. Allow a consistent
 // sampling phase within the first source-frame interval for a fast rate.
 let first,last,phase,maxDeviation=0;
 for(let i=0;i<frames;i++){
  let source=0;
  for(let bit=0;bit<8;bit++){
   const v=pixels[16*i+8+bit];
   assert.ok(v<80||v>176,'CLOCK_FRAME_MARK_UNREADABLE_'+i);
   if(v>128)source+=1<<bit;
  }
  // The top band identifies the interval. Each interval is shorter than
  // 256 frames, making the lower eight bits unambiguous even on long clips.
  const interval=Math.round((pixels[16*i]-32)/32),base=interval*segment;
  source=base+(source-base+1024)%256;
  assert.ok(interval>=0&&interval<6&&source<base+segment&&Math.abs(pixels[16*i]-(32+32*interval))<12,'CLOCK_FRAME_ID_'+i);
  const position=reversed?sourceFrames-1-source:source;
  if(i===0){
   first=source;phase=position;
   assert.ok(phase<Math.max(1,Math.ceil(rate)),'CLOCK_FIRST_FRAME');
  }else assert.ok(reversed?last>=source:last<=source,'CLOCK_DIRECTION_'+i);
  maxDeviation=Math.max(maxDeviation,Math.abs(position-phase-rate*i));
  assert.ok(maxDeviation<=1.01,'CLOCK_CADENCE_'+i);
  last=source;
 }
 assert.ok((reversed?last:sourceFrames-1-last)<Math.ceil(rate)+1,'CLOCK_LAST_FRAME');
 // Match the order and pitch of six independent tones on BOTH channels.
 // The changing analysis window also covers fast rates (100 ms per tone).
 const tones=[];
 for(let j=0;j<6;j++){
  const expected=(250+100*(reversed?5-j:j))*rate;
  const start=Math.round((j+0.3)*segment*1600/rate),end=Math.round((j+0.7)*segment*1600/rate);
  const observed=[];
  for(let channel=0;channel<2;channel++){
   let negative=false,cycles=0;
   for(let k=start;k<end;k++){
    const value=pcm.readInt16LE(4*k+2*channel);
    if(value<-128)negative=true;
    if(negative&&value>128){cycles++;negative=false;}
   }
   const hz=cycles*48000/(end-start);
   assert.ok(Math.abs(hz-expected)<=Math.max(2.1*48000/(end-start),0.015*expected),'CLOCK_AUDIO_TONE_'+j+'_'+channel+'_'+hz+'_EXPECTED_'+expected);
   observed.push(hz);
  }
  tones.push({expected,observed});
 }
 return {sourceFrames,frames,seconds,samplesPerChannel,first,last,maxDeviation,tones,videoVerified:true,audioVerified:true};
}
function measure(ffmpeg,ffprobe,file,rate,reversed,sourceFrames=180){
 const opts={windowsHide:true,timeout:60000,maxBuffer:24*1024*1024};
 const {streams}=JSON.parse(execFileSync(ffprobe,['-v','error','-show_streams','-of','json',file],opts));
 assert.equal(streams.length,2,'CLOCK_STREAM_COUNT');
 const video=streams.find(r=>r.codec_type==='video'),audio=streams.find(r=>r.codec_type==='audio');
 assert.ok(video?.codec_name==='h264'&&video.width===640&&video.height===360&&video.avg_frame_rate==='30/1','CLOCK_VIDEO_FORMAT');
 assert.ok(audio?.channels===2&&audio.sample_rate==='48000','CLOCK_AUDIO_FORMAT');
 const decode=extra=>execFileSync(ffmpeg,['-v','error','-nostdin','-xerror','-threads','2','-i',file,...extra,'pipe:1'],opts);
 const pixels=decode(['-map','0:v:0','-vf','scale=8:2:flags=area:in_range=tv:out_range=tv,format=yuv420p,extractplanes=y','-fps_mode','passthrough','-f','rawvideo']);
 const pcm=decode(['-map','0:a:0','-f','s16le']);
 return checkClock(pixels,pcm,rate,reversed,sourceFrames);
}
function settings(box){
 const parent=process.env.SK_QE_OUTPUT_PARENT;
 assert.ok(parent&&path.isAbsolute(parent)&&fs.realpathSync(parent)===parent&&fs.statSync(parent).isDirectory(),'SET_SK_QE_OUTPUT_PARENT_TO_PHYSICAL_EXTERNAL_FOLDER');
 const relative=path.relative(box,parent);
 assert.ok(path.isAbsolute(relative)||relative==='..'||relative.startsWith('..'+path.sep),'EXTERNAL_CLOCK_OUTPUT_REQUIRED');
 const presetPath=process.env.SK_QE_PRESET||path.join(process.env.ProgramFiles,'Adobe','Adobe Premiere Pro 2027','MediaIO','systempresets','4E49434B_48323634','00 - Match Source - High bitrate.epr');
 assert.ok(path.isAbsolute(presetPath)&&fs.statSync(presetPath).isFile(),'SET_SK_QE_PRESET_TO_MATCH_SOURCE_H264');
 const registry=JSON.parse(fs.readFileSync(path.join(box,'Tools','tools.json'),'utf8').replace(/^\uFEFF/,''));
 const ffprobe=path.resolve(box,registry.ffprobe);
 assert.ok(ffprobe.startsWith(box+path.sep)&&fs.statSync(ffprobe).isFile(),'REGISTERED_FFPROBE_REQUIRED');
 return {ffprobe,presetPath,dest:fs.mkdtempSync(path.join(parent,'SK-Clock-'))};
}
async function render({tr,bound,target,run,profile,operationId,ffmpeg,config,sha,record,clockPlan}){
 const {dest,presetPath,ffprobe}=config,[rate,reversed]=clockPlan.modes[profile];
 const outputPath=path.join(dest,run+'-'+profile+'.mp4');
 assert.ok(!fs.existsSync(outputPath),'FRESH_CLOCK_OUTPUT_REQUIRED');
 const request=payload=>tr.request('pr','/export',{...payload,operationId,target},bound,90000);
 record('qe-clock-render',{outputPath,operationId});
 let result=await request({action:'start',engine:'uxp',range:{kind:'full'},outputPath,presetPath,
  presetSha256:sha(presetPath),expect:{videoCodec:'h264',videoStreams:1,audioStreams:1,fps:30}});
 const until=Date.now()+120000;
 while(result.status==='pending'&&Date.now()<until){
  await new Promise(resolve=>setTimeout(resolve,1500));
  result=await request({action:'status'});
 }
 assert.ok(result.status==='success'&&result.verified&&result.outputPath===outputPath,result.code||'CLOCK_EXPORT_UNCONFIRMED');
 assert.equal(sha(outputPath),result.sha256,'CLOCK_OUTPUT_CHANGED');
 const measured=measure(ffmpeg,ffprobe,outputPath,rate,reversed,clockPlan.sourceFrames);
 assert.equal(sha(outputPath),result.sha256,'CLOCK_OUTPUT_CHANGED');
 return {...measured,outputPath,sha256:result.sha256};
}
module.exports={modes,plan,settings,checkClock,measure,render};
