'use strict';
// A channel permutation is an editing decision. Render a new file, never retag
// the original master or change other occurrences in the Premiere project.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {execFile}=require('node:child_process');
const {probeFile,probeSources,topology}=require('./media.cjs');
const jobs=require('../../shared/workspace.cjs');
function ensure(ok,code){if(!ok)throw Object.assign(Error(code),{code});}
function fingerprint(file){
 const s=fs.statSync(file);
 ensure(s.isFile()&&s.size>0,'SURROUND_FILE_INVALID');
 return [s.size,s.mtimeMs].join(':');
}
function requested(p){return p.audio?.trackCount===1&&p.audio.channelMap?.length===6;}
function filter(channels,layout){
 ensure(['5.1','5.1(side)'].includes(layout)&&Array.isArray(channels)&&channels.length===6&&
  new Set(channels).size===6&&channels.every(n=>Number.isInteger(n)&&n>=0&&n<6),'INVALID_SURROUND_LAYOUT');
 return 'pan='+layout+'|'+channels.map((n,i)=>'c'+i+'=c'+n).join('|');
}
function ffmpeg(root,args){
 const conf=JSON.parse(fs.readFileSync(path.join(root,'Tools','tools.json'),'utf8').replace(/^\uFEFF/,''));
 const exe=path.resolve(root,conf.ffmpeg);
 ensure(exe.startsWith(path.resolve(root)+path.sep),'INVALID_FFMPEG_PATH');
 return new Promise((resolve,reject)=>execFile(exe,['-nostdin','-loglevel','error','-n',...args],
  {windowsHide:true,timeout:100000,maxBuffer:1024*1024},(e,out)=>e?reject(Object.assign(Error('SURROUND_RENDER_FAILED'),{code:'SURROUND_RENDER_FAILED'})):resolve(out.trim())));
}
async function pcmHash(root,source,pan){
 const value=await ffmpeg(root,['-i',source,'-map','0:a:0',...(pan?['-af',pan]:[]),'-c:a','pcm_s24le','-f','hash','-hash','sha256','-']);
 ensure(/^SHA256=[0-9a-f]{64}$/i.test(value),'CHANNEL_DIGEST_UNAVAILABLE');return value;
}
function location(store,p){
 const root=store.workspace(p.target,true);
 ensure(root,'JOB_ROOT_REQUIRED_FOR_MAPPING');
 const dir=jobs.safe(root,'SK Media','Channel Maps');
 fs.mkdirSync(dir,{recursive:true});
 return jobs.physical(dir);
}
function resolved(p,rows,dir){
 const audio={...p.audio};delete audio.channelMap;
 const clips=p.clips.map(c=>{
  const row=rows.find(r=>r.sourcePath===c.sourcePath);
  ensure(row&&jobs.safe(dir,path.basename(row.outputPath))===row.outputPath&&row.channelMap.join(',')===p.audio.channelMap.join(',')&&
    fingerprint(row.sourcePath)===row.inputIdentity&&fingerprint(row.outputPath)===row.outputIdentity,'SURROUND_MEDIA_CHANGED');
  return {...c,sourcePath:row.outputPath};
 });
 return {...p,audio,clips};
}
async function prepare(store,p,previous){
 const dir=location(store,p);
 if(previous)return {rows:previous,material:resolved(p,previous,dir)};
 const root=store.root,info=await probeSources(root,p),rows=[];
 for(const sourcePath of Object.keys(info)){
  const inputIdentity=fingerprint(sourcePath),source=info[sourcePath];
  const layout=source.layouts[0],channelMap=p.audio.channelMap,pan=filter(channelMap,layout);
  const outName='Surround-'+crypto.randomBytes(12).toString('hex')+(source.videoStreams?'.mov':'.wav');
  const outputPath=jobs.safe(dir,outName);
  const media=await probeFile(root,sourcePath),before=topology(media);
  if(source.videoStreams){
   const vt=Number(before.video[0].start_time||0),at=Number(before.tracks[0].start_time||0);
   ensure(Math.abs(vt-at)<.000001,'SURROUND_OFFSETS_REQUIRE_SEPARATE_AUDIO');
  }
  await ffmpeg(root,['-i',sourcePath,...(source.videoStreams?['-map','0:v:0','-c:v','copy']:[]),
   '-map','0:a:0','-af',pan,'-c:a','pcm_s24le',...(source.videoStreams?[]:['-rf64','auto']),outputPath]);
  const probe=await probeFile(root,outputPath),out=topology(probe);
  ensure(out.video.length===source.videoStreams&&out.tracks.length===1&&out.channels[0]===6&&out.layouts[0]===layout&&
   out.tracks[0].sample_rate===before.tracks[0].sample_rate&&Math.abs(Number(probe.format.duration)-source.duration)<.002,'SURROUND_LAYOUT_CHANGED');
  if(source.videoStreams)for(const key of ['codec_name','width','height','r_frame_rate','nb_frames'])
   ensure(before.video[0][key]==null||before.video[0][key]===out.video[0][key],'SURROUND_VIDEO_CHANGED');
  const expected=await pcmHash(root,sourcePath,pan),actual=await pcmHash(root,outputPath);
  ensure(expected===actual&&inputIdentity===fingerprint(sourcePath),'SURROUND_CHANNEL_READBACK_FAILED');
  rows.push({sourcePath,outputPath,layout,channelMap,inputIdentity,outputIdentity:fingerprint(outputPath),pcm24:actual,verified:true});
 }
 return {rows,material:resolved(p,rows,dir)};
}
module.exports={prepare,requested,filter,resolved,pcmHash};
