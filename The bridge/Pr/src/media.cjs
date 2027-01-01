'use strict';
const fs=require('fs'),path=require('path'),{execFile}=require('child_process');
function rate(value){
 const [numerator,denominator]=String(value||'0/1').split('/').map(Number);
 const fps=numerator/denominator;
 return Number.isFinite(fps)&&fps>0?fps:null;
}
function frameRates(stream){
 const averageFps=rate(stream.avg_frame_rate),nominalFps=rate(stream.r_frame_rate);
 // Container timestamps can make the average misleading (e.g. OBS captures left idle).
 // Use container rates only as a fallback to Premiere interpretation.
 const fps=nominalFps&&nominalFps<=240?nominalFps:(averageFps||nominalFps);
 if(!fps)throw Object.assign(Error('A valid source frame rate is required.'),{code:'UNSUPPORTED_FRAME_RATE'});
 return {fps,averageFps,nominalFps};
}
async function probeFile(root,inputPath){
 const config=JSON.parse(fs.readFileSync(path.join(root,'Tools','tools.json'),'utf8').replace(/^\uFEFF/,'')),exe=path.resolve(root,config.ffprobe);
 if(!exe.startsWith(path.resolve(root)+path.sep))throw Error('ffprobe must be located inside this project.');
 const text=await new Promise((ok,no)=>execFile(exe,['-v','error','-show_format','-show_streams','-of','json',inputPath],{windowsHide:true,timeout:30000,maxBuffer:1024*1024},(e,out)=>e?no(e):ok(out)));
 return JSON.parse(text);
}
function topology(data){
 const video=data.streams.filter(s=>s.codec_type==='video'&&!s.disposition?.attached_pic);
 const tracks=data.streams.filter(s=>s.codec_type==='audio');
 if(video.length>1||!video.length&&!tracks.length||tracks.some(s=>![1,2].includes(s.channels)&&!(s.channels===6&&['5.1','5.1(side)'].includes(s.channel_layout))))
  throw Object.assign(Error('Require audio-only, video or audiovisual media with mono, stereo or an identified 5.1 layout.'),{code:'UNSUPPORTED_MEDIA'});
 return {video,tracks,channels:tracks.map(s=>s.channels),layouts:tracks.map(s=>s.channel_layout||(s.channels===1?'mono':'stereo'))};
}
async function probeSources(root,request){
 const sources=Object.create(null);
 for(const {sourcePath} of request.clips){
  if(sources[sourcePath])continue;
  const v=await probeFile(root,sourcePath),{video,tracks,channels,layouts}=topology(v),duration=Number(v.format.duration);
  if(!Number.isFinite(duration)||duration<=0)throw Object.assign(Error('A positive duration is required.'),{code:'UNSUPPORTED_MEDIA'});
  if(!video.length&&request.audio?.tracks?.filter(r=>r.remove).length===tracks.length)throw Error('CANNOT_REMOVE_ALL_AUDIO_ONLY_TRACKS');
  sources[sourcePath]={duration,videoStreams:video.length,audioTracks:tracks.length,channels,layouts,...(video.length?frameRates(video[0]):{})};
 }
 for(const c of request.clips){
  if(c.out>sources[c.sourcePath].duration+.001)throw Object.assign(Error('Source out point exceeds media duration.'),{code:'SOURCE_RANGE_EXCEEDED'});
  if(request.audio?.channelMap){
   const shape=sources[c.sourcePath].channels,map=request.audio.channelMap;
   const valid=shape.every(n=>n===2)&&map.length===2*shape.length||shape.length===1&&shape[0]===6&&map.length===6;
   if(!valid)throw Object.assign(Error('Channel mapping requires stereo streams or a single 5.1 stream.'),{code:'UNSUPPORTED_CHANNEL_MAP'});
  }
  if(request.audio&&request.audio.trackCount!==sources[c.sourcePath].audioTracks)throw Object.assign(Error('Requested audio trackCount differs from source stream count.'),{code:'AUDIO_COUNT_MISMATCH'});
 }
 return sources;
}
module.exports={probeSources,probeFile,frameRates,topology};
