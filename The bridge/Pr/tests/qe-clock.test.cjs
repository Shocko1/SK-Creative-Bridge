'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {checkClock,plan}=require('./qe-clock.cjs');

function sample(rate,reversed,sourceFrames=180){
 const frames=Math.round(sourceFrames/rate),pixels=Buffer.alloc(16*frames),pcm=Buffer.alloc(6400*frames);
 for(let i=0;i<frames;i++){
  const s=reversed?sourceFrames-1-Math.floor(i*rate):Math.floor(i*rate);
  pixels.fill(32+32*Math.floor(s/(sourceFrames/6)),16*i,16*i+8);
  for(let bit=0;bit<8;bit++)pixels[16*i+8+bit]=(s&(1<<bit))?224:32;
 }
 for(let i=0;i<frames*1600;i++){
  const second=Math.floor(i*rate/(sourceFrames/6*1600));
  const hz=(250+100*(reversed?5-second:second))*rate;
  const value=Math.round(9000*Math.sin(2*Math.PI*hz*i/48000));
  pcm.writeInt16LE(value,4*i);pcm.writeInt16LE(value,4*i+2);
 }
 return {pixels,pcm};
}
test('QE clock distinguishes cadence, direction, duration and both channels',()=>{
 const {pixels,pcm}=sample(2,true);
 const result=checkClock(pixels,pcm,2,true);
 assert.equal(result.frames,90);assert.equal(result.samplesPerChannel,144000);
 assert.equal(result.first,179);assert.equal(result.last,1);
 assert.throws(()=>checkClock(pixels,pcm,2,false),/FIRST_FRAME/);
 assert.throws(()=>checkClock(pixels.subarray(16),pcm,2,true),/FRAME_COUNT/);
 assert.throws(()=>checkClock(pixels,pcm.subarray(12800),2,true),/AUDIO_DURATION/);
 const frozen=Buffer.from(pixels);pixels.copy(frozen,32,16,32);
 assert.throws(()=>checkClock(frozen,pcm,2,true),/CADENCE/);
 const wrong=sample(2,false).pcm;
 assert.throws(()=>checkClock(pixels,wrong,2,true),/AUDIO_TONE/);
 for(let i=2;i<pcm.length;i+=4)pcm.writeInt16LE(0,i);
 assert.throws(()=>checkClock(pixels,pcm,2,true),/AUDIO_TONE_0_1/);
});
test('QE clock adapts timing windows to short and fractional frame intervals',()=>{
 for(const rate of [10,1.5,0.5]){
  const {pixels,pcm}=sample(rate,false);
  assert.equal(checkClock(pixels,pcm,rate,false).frames,180/rate);
 }
});
test('numeric clock profiles search for bounded common whole-frame durations',()=>{
 const names=['qe-clock-8','qe-clock-1p25','qe-clock-4-reverse','qe-clock-1p75'];
 assert.equal(plan(['qe-clock-8']).sourceFrames,192);
 const {sourceFrames,modes}=plan(names);
 assert.equal(sourceFrames,840);
 for(const [rate,reversed] of Object.values(modes)){
  const {pixels,pcm}=sample(rate,reversed,sourceFrames);
  assert.equal(checkClock(pixels,pcm,rate,reversed,sourceFrames).frames,sourceFrames/rate);
 }
 for(const name of ['qe-clock-1','qe-clock-0p09','qe-clock-11','qe-clock-1p333333','qe-clock-2p1234567','qe-apply-rate'])
  assert.throws(()=>plan([name]),/CLOCK/);
});
