'use strict';
// Decode the requested local stream. No normalization, resampling or export.
const fs=require('node:fs'),path=require('node:path');
const run=require('node:util').promisify(require('node:child_process').execFile);
function check(v,c){if(!v)throw Error(c)}
function parse(output){
 const summary=output.slice(output.lastIndexOf('Summary:'));
 const l=summary.match(/Integrated loudness:\s*I:\s*([-+]?\d+(?:\.\d+)?|-inf)\s+LUFS/i);
 const t=summary.match(/True peak:\s*Peak:\s*([-+]?\d+(?:\.\d+)?|-inf)\s+dB(?:FS|TP)/i);
 const r=summary.match(/Loudness range:\s*LRA:\s*([\d.]+)\s+LU/);
 check(l&&t&&r&&Number.isFinite(Number(r[1])),'MIX_MEASUREMENT_UNVERIFIED');
 const silent=t[1]==='-inf',belowGate=silent||l[1]==='-inf'||Number(l[1])<=-70;
 return {integratedLufs:belowGate?null:Number(l[1]),truePeakDbtp:silent?null:Number(t[1]),rangeLu:Number(r[1]),belowGate,silent};
}
function compare(v,expected){
 if(!expected)return {};
 check(expected&&typeof expected==='object'&&!Array.isArray(expected)&&Object.keys(expected).length&&
   Object.keys(expected).every(k=>['channels','sampleRate','targetLufs','toleranceLu','maxTruePeakDbtp'].includes(k)&&
    Number.isFinite(expected[k])),'INVALID_MIX_TARGET');
 const {channels,sampleRate,targetLufs,toleranceLu=.5,maxTruePeakDbtp}=expected;
 check([channels,sampleRate].every(x=>x===undefined||Number.isSafeInteger(x)&&x>0)&&toleranceLu>=0&&
   (expected.toleranceLu===undefined||targetLufs!==undefined),'INVALID_MIX_TARGET');
 const issues=[];
 if(channels!==undefined&&channels!==v.channels)issues.push('CHANNEL_COUNT');
 if(sampleRate!==undefined&&sampleRate!==v.sampleRate)issues.push('SAMPLE_RATE');
 if(targetLufs!==undefined&&(v.integratedLufs===null||Math.abs(v.integratedLufs-targetLufs)>toleranceLu+1e-8))issues.push('LOUDNESS');
 if(maxTruePeakDbtp!==undefined&&v.truePeakDbtp!==null&&v.truePeakDbtp>maxTruePeakDbtp)issues.push('TRUE_PEAK');
 return {matches:!issues.length,issues,...(issues.length?{warning:'MIX_OUT_OF_SPEC'}:{})};
}
async function inspect(p,root=path.resolve(__dirname,'../../..')){
 const input=p.sourcePath;
 check(typeof input==='string'&&path.isAbsolute(input)&&/\.(?:mp4|mov|mxf|mkv|webm|avi|m4[aov]|wav|aiff?|flac|aac|mp3|ogg|opus|mts|m2ts)$/i.test(input),'LOCAL_MEDIA_REQUIRED');
 const stamp=()=>{const s=fs.statSync(input,{bigint:true});check(s.isFile()&&s.size>0n,'EMPTY_AUDIO_INPUT');return [s.dev,s.ino,s.mtimeNs,s.size].join(':')};
 const before=stamp();
 const config=JSON.parse(fs.readFileSync(path.join(root,'Tools/tools.json'),'utf8').replace(/^\uFEFF/,''));
 const tool=name=>{
  const f=path.resolve(root,config[name]);
  check(f.startsWith(path.resolve(root)+path.sep)&&fs.statSync(f).isFile(),'INVALID_MIX_TOOL');return f;
 };
 const flags={windowsHide:true,encoding:'utf8',maxBuffer:1024*1024};
 const {stdout}=await run(tool('ffprobe'),['-v','error','-protocol_whitelist','file','-select_streams','a','-show_entries',
  'stream=index,sample_rate,channels,channel_layout,start_time,duration:format=duration','-of','json',input],{...flags,timeout:60000});
 const meta=JSON.parse(stdout),tracks=meta.streams;
 check(tracks?.length,'AUDIO_STREAM_MISSING');
 check(tracks.length===1||p.streamIndex!==undefined,'AUDIO_STREAM_REQUIRED');
 const stream=p.streamIndex==null?tracks[0]:tracks.find(s=>s.index===p.streamIndex);
 check(stream&&Number.isInteger(stream.channels)&&stream.channels>0&&Number(stream.sample_rate)>0,'AUDIO_STREAM_UNVERIFIED');
 const duration=Number(stream.duration??meta.format?.duration);
 check(Number.isFinite(duration)&&duration>0,'AUDIO_DURATION_UNVERIFIED');
 const settings={streamIndex:stream.index,channels:stream.channels,layout:stream.channel_layout||'unknown',
  sampleRate:Number(stream.sample_rate),duration};
 compare(settings,p.expect);
 const {stderr}=await run(tool('ffmpeg'),['-hide_banner','-nostdin','-nostats','-xerror','-v','info','-filter_threads','2',
  '-threads','2','-protocol_whitelist','file','-i',input,'-map','0:'+stream.index,'-vn','-sn','-dn','-af',
  'ebur128=framelog=verbose:peak=true','-f','null','-'],{...flags,timeout:Math.min(2147483647,Math.max(120000,Math.ceil(2000*duration)))});
 check(stamp()===before,'AUDIO_SOURCE_CHANGED');
 const measured={...settings,...parse(stderr)};
 return {status:'success',method:'FFmpeg ebur128 peak=true',...measured,
  ...(measured.belowGate?{warning:'LOUDNESS_BELOW_GATE_OR_TOO_SHORT'}:{}),...compare(measured,p.expect)};
}
module.exports={parse,inspect,compare};
