'use strict';
// Only direct AE composition exports use this contract. The user's expectations
// may narrow it, but omission of an expectation must never relax the format.
const path=require('node:path');
const revision=1;
const FORMAT_SPECS={
 'H.264':{extensions:['.mp4','.m4v','.mov'],codecs:['h264'],audio:['aac','ac3','eac3']},
 'HEVC (H.265)':{extensions:['.mp4','.m4v','.mov'],codecs:['hevc'],audio:['aac','ac3','eac3']},
 'QuickTime':{extensions:['.mov'],codecs:['prores','qtrle','cfhd','dnxhd','h264','hevc','rawvideo','png'],audio:['pcm','aac','alac']},
 'MXF OP1a':{extensions:['.mxf'],container:'mxf',codecs:['mpeg2video','h264','dnxhd','prores','dvvideo','jpeg2000'],audio:['pcm']},
 'AVI':{extensions:['.avi'],container:'avi',codecs:['rawvideo','v210','dvvideo','mjpeg','utvideo'],audio:['pcm','mp3']},
 'Animated GIF':{extensions:['.gif'],container:'gif',codecs:['gif'],audio:[]},
 'Waveform Audio':{extensions:['.wav'],container:'wav',audioOnly:true,audio:['pcm']},
 'MP3':{extensions:['.mp3'],container:'mp3',audioOnly:true,audio:['mp3']},
 'AIFF':{extensions:['.aif','.aiff'],container:'aiff',audioOnly:true,audio:['pcm']}
};
function supportsAudio(spec,codec){
 return typeof codec==='string'&&spec.audio.some(v=>v==='pcm'?/^pcm_[a-z0-9_]+$/.test(codec):codec===v);
}
function validateRequest(p){
 if(typeof p.format!=='string'||!Object.hasOwn(FORMAT_SPECS,p.format))throw Error('DIRECT_FORMAT_UNVERIFIED');
 const spec=FORMAT_SPECS[p.format],e=p.expect||{};
 const ext=typeof p.outputPath==='string'?path.extname(p.outputPath).toLowerCase():'';
 const requireValue=ok=>{if(!ok)throw Error('DIRECT_DELIVERY_EXPECTATIONS_REQUIRED');};
 requireValue(spec.extensions.includes(ext));
 if(e.audioCodec!==undefined)requireValue(supportsAudio(spec,e.audioCodec));
 if(e.audioStreams===0)requireValue(e.audioCodec===undefined&&e.audioChannels===undefined);
 if(spec.audioOnly){
  requireValue((e.audioStreams===1||e.audioStreams===undefined&&e.audioCodec)&&
    Object.keys(e).every(k=>['audioStreams','audioCodec','audioChannels'].includes(k)||k==='videoStreams'&&e[k]===0));
 }else{
  requireValue(spec.codecs.includes(e.videoCodec)&&Number.isInteger(e.width)&&e.width>0&&Number.isInteger(e.height)&&e.height>0&&
    (e.videoStreams===undefined||e.videoStreams===1));
  if(!spec.audio.length)requireValue((e.audioStreams===undefined||e.audioStreams===0)&&e.audioChannels===undefined);
 }
 return {spec,ext};
}
function checkContainer(spec,ext,name,brand,op){
 // ffprobe uses a single comma-separated demuxer name for both MOV and MP4.
 // Require the major brand as well, since renaming the file changes neither.
 if(!spec.container){
  const types=String(name).split(',');
  return ext==='.mov'?types.includes('mov')&&brand==='qt':
   types.includes('mp4')&&/^(?:iso[m2-9]|mp4[12]|avc1|hvc1|hev1|m4v|msnv)$/.test(brand);
 }
 if(name!==spec.container)return false;
 // SMPTE 378M OP-1a (single item, single package), excluding OP-Atom.
 return name!=='mxf'||/^060e2b34040101[0-9a-f]{2}0d0102010101[0-9a-f]{4}$/i.test(op.replace(/\./g,''));
}
function verify(p,data,observed,mismatch){
 const {spec,ext}=validateRequest(p);
 const video=data.streams.filter(s=>s.codec_type==='video'),audio=data.streams.filter(s=>s.codec_type==='audio');
 const tags=data.format?.tags||{};
 const name=data.format?.format_name,brand=String(tags.major_brand||'').trim().toLowerCase();
 const op=String(tags.operational_pattern_ul||'');
 Object.assign(observed,{container:name??null,majorBrand:brand||null,videoCodecTag:video[0]?.codec_tag_string??null,
  attachedPictures:video.filter(s=>s.disposition?.attached_pic).length});
 if(!checkContainer(spec,ext,name,brand,op))mismatch('EXPORT_CONTAINER_MISMATCH');
 // No public contract requests artwork. Never silently ignore an attached image.
 if(observed.attachedPictures||video.length!==(spec.audioOnly?0:1))mismatch('EXPORT_VIDEO_STREAM_MISMATCH');
 if(spec.audioOnly&&data.streams.length!==audio.length)mismatch('EXPORT_UNEXPECTED_STREAM');
 if(spec.audioOnly&&audio.length!==1||!spec.audio.length&&audio.length!==0||
    p.expect.audioStreams===undefined&&audio.length>1)mismatch('EXPORT_AUDIO_STREAM_MISMATCH');
 if(audio.some(s=>!supportsAudio(spec,s.codec_name)||p.expect.audioCodec&&s.codec_name!==p.expect.audioCodec))
  mismatch('EXPORT_CODEC_MISMATCH');
 if(p.expect.audioChannels!==undefined&&audio.some(s=>s.channels!==p.expect.audioChannels))
  mismatch('EXPORT_CHANNEL_COUNT_MISMATCH');
 if(!spec.audioOnly){
  if(!spec.codecs.includes(observed.videoCodec))mismatch('EXPORT_CODEC_MISMATCH');
  const pair=require('../shared/compatibility-matrix.json').afterEffects.directComposition.verifiedPairs
   .find(v=>v.format===p.format&&v.presetSha256&&v.presetSha256===p.presetSha256&&v.videoCodecTag);
  if(pair&&observed.videoCodecTag!==pair.videoCodecTag)mismatch('EXPORT_CODEC_TAG_MISMATCH');
 }
 observed.directContract=revision;
}
module.exports={FORMAT_SPECS,validateRequest,verify,revision};
