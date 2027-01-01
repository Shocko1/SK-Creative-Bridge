'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('fs'),os=require('os'),path=require('path');
const {verify,digest}=require('../src/caption-review.cjs');
test('approval binds exact text, audio and timing and rejects silent gaps',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'sk-review-'));
 try{
 const audio=path.join(dir,'voice.wav'),srt=path.join(dir,'test.srt'),review=path.join(dir,'review.json');
 fs.writeFileSync(audio,'fixture');fs.writeFileSync(srt,'1\n00:00:01,000 --> 00:00:02,000\nHello\n');
 const r={schemaVersion:1,text:'Hello',approval:{status:'approved',by:'user',message:'Correct',at:new Date().toISOString(),textSha256:digest(Buffer.from('Hello'))},audio:{path:audio,sha256:digest(fs.readFileSync(audio)),sourceIn:0,duration:4,timelineStart:0},srtSha256:digest(fs.readFileSync(srt)),timing:{reviewed:true,method:'fixture',speechSpans:[{start:1,end:2}]}};
 const save=()=>fs.writeFileSync(review,JSON.stringify(r));save();
 assert.equal(verify(srt,review).approved,true);
 assert.throws(()=>verify(srt),/APPROVAL_REQUIRED/);
 r.approval.status='draft';save();assert.throws(()=>verify(srt,review),/APPROVAL_REQUIRED/);r.approval.status='approved';
 r.text='Changed';save();assert.throws(()=>verify(srt,review),/TEXT_CHANGED/);r.text='Hello';
 r.timing.speechSpans=[{start:3,end:4}];save();assert.throws(()=>verify(srt,review),/CROSSES_SILENCE/);r.timing.speechSpans=[{start:1,end:2}];save();
 fs.appendFileSync(srt,'\n');assert.throws(()=>verify(srt,review),/TIMING_CHANGED/);
 fs.writeFileSync(audio,'changed');assert.throws(()=>verify(srt,review),/AUDIO_CHANGED/);
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
