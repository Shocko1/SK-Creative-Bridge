'use strict';
// This is a workflow gate, not cryptographic proof of a human's identity.
const fs=require('fs'),crypto=require('crypto'),path=require('path');
const wordTiming=require('../../../Tools/Project/analysis/captions.cjs');
const digest=b=>crypto.createHash('sha256').update(b).digest('hex');
const normalize=s=>s.trim().replace(/\s+/gu,' ');
function parseSrt(text){
 return text.replace(/^\uFEFF/,'').trim().split(/\r?\n\s*\r?\n/).map(block=>{
  const lines=block.split(/\r?\n/),m=lines[1]?.match(/^(\d{2,}):(\d{2}):(\d{2}),(\d{3}) --> (\d{2,}):(\d{2}):(\d{2}),(\d{3})$/);
  if(!m||!/^\d+$/.test(lines[0])||[2,3,6,7].some(i=>Number(m[i])>59))throw Error('CAPTION_INVALID_TIMING');
  const t=i=>Number(m[i])*3600+Number(m[i+1])*60+Number(m[i+2])+Number(m[i+3])/1000;
  return {start:t(1),end:t(5),text:lines.slice(2).join(' ')};
 });
}
function verify(sourcePath,reviewPath,context){
 if(typeof reviewPath!=='string'||!reviewPath)throw Error('CAPTION_USER_APPROVAL_REQUIRED');
 const r=JSON.parse(fs.readFileSync(reviewPath,'utf8').replace(/^\uFEFF/,''));
 if(!r||![1,2].includes(r.schemaVersion)||r.testOnly||r.approval?.status==='user-test-waiver')
  throw Error('CAPTION_USER_APPROVAL_REQUIRED');
 if(path.basename(sourcePath).toLowerCase()==='draft.srt')throw Error('CAPTION_DRAFT_NOT_IMPORTABLE');
 if(r.schemaVersion===1){
  if(r.approval?.status!=='approved'||r.approval?.by!=='user'||!r.approval?.message?.trim()||!Number.isFinite(Date.parse(r.approval?.at)))throw Error('CAPTION_USER_APPROVAL_REQUIRED');
  if(typeof r.text!=='string'||!r.text.trim()||r.approval.textSha256!==digest(Buffer.from(r.text,'utf8')))throw Error('CAPTION_TEXT_CHANGED');
 }else if(path.basename(sourcePath).toLowerCase()!=='captions.srt')throw Error('CAPTION_FILENAME_REQUIRED');
 if(!r.audio||!Number.isFinite(r.audio.sourceIn)||!Number.isFinite(r.audio.duration)||!Number.isFinite(r.audio.timelineStart)||r.audio.sourceIn<0||r.audio.duration<=0||r.audio.timelineStart<0)throw Error('CAPTION_AUDIO_RANGE_REQUIRED');
 if(wordTiming.audioSha256(r.audio.path)!==r.audio.sha256)throw Error('CAPTION_AUDIO_CHANGED');
 const bytes=fs.readFileSync(sourcePath);
 if(digest(bytes)!==r.srtSha256)throw Error('CAPTION_TIMING_CHANGED');
 const cues=parseSrt(bytes.toString('utf8'));
 if(r.schemaVersion===2)return wordTiming.verifyReview(r,cues,context);
 if(normalize(cues.map(c=>c.text).join(' '))!==normalize(r.text))throw Error('CAPTION_TEXT_MISMATCH');
 const spans=r.timing?.speechSpans;
 if(r.timing?.reviewed!==true||typeof r.timing?.method!=='string'||!r.timing.method.trim()||!Array.isArray(spans)||!spans.length)throw Error('CAPTION_TIMING_REVIEW_REQUIRED');
 let last=-Infinity;
 for(const s of spans){if(!Number.isFinite(s.start)||!Number.isFinite(s.end)||s.start<last||s.end<=s.start||s.start<r.audio.timelineStart||s.end>r.audio.timelineStart+r.audio.duration)throw Error('CAPTION_INVALID_SPEECH_SPANS');last=s.end;}
 last=-Infinity;
 for(const c of cues){
  if(!c.text.trim()||c.start<last||c.end<=c.start)throw Error('CAPTION_INVALID_TIMING');
  // A cue must fit one speech region, allowing at most 100 ms edge tolerance.
  if(!spans.some(s=>c.start>=s.start-.1&&c.end<=s.end+.1))throw Error('CAPTION_CROSSES_SILENCE');
  last=c.end;
 }
 return {approved:true,cues:cues.length,schemaVersion:1,legacy:true};
}
module.exports={verify,digest,parseSrt};
