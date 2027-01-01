'use strict';
// Enable the media pass by setting SK_TIME_BOX to the active installation.
// Build real PCM streams with different markers in every channel, then use the
// decoded timing to audit a linked edit with independent J and L boundaries.
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {execFileSync}=require('node:child_process');
const {plan,verify}=require('../src/compound-plan.cjs');
const {inspect,verifySync}=require('../src/source-time.cjs');
const {probeSources}=require('../src/media.cjs');
const T=254016000000n,F=T/60n,S=T/48000n,zero=3600n*T;
const signed=[-9601,6402,-1203,804,-805,1606,2407];
const signals=[14400,81600];
function groupRows(source,external){
 const items=[];
 for(const side of ['L','R']){
  const nodes=['picture',...signed.map((_,i)=>'audio'+i)].map(name=>name+side);
  for(let i=0;i<nodes.length;i++){
   const split=T+(i?BigInt(signed[i-1])*S:0n);
   const a=side==='L'?0n:split,b=side==='L'?split:2n*T;
   const start=7n*F;
   // The external recorder is linked with a +4-frame source offset.
   const recorder=i===7?4n*F:0n;
   items.push({nodeId:nodes[i],type:i?'audio':'video',track:i?i-1:0,locked:false,speed:1,reversed:false,
    sourcePath:i===7?external:source,transition:false,links:nodes.filter(v=>v!==nodes[i]),
    startTicks:String(a+start),endTicks:String(b+start),inPointTicks:String(a+recorder),
    outPointTicks:String(b+recorder),limit:String(3n*T)});
  }
 }
 return {timebase:String(F),items,markers:[],captions:0};
}
function apply(before){
 const work=plan(before,{mode:'roll',nodeIds:['pictureL','pictureR'],frames:4});
 assert.equal(work.changes.length,16);
 const after=structuredClone(before);
 for(const row of work.changes)Object.assign(after.items.find(v=>v.nodeId===row.nodeId),row);
 verify(before,after,work);
 for(let i=0;i<signed.length;i++){
  const a=after.items[i+1],b=after.items[i+9];
  assert.equal(BigInt(a.endTicks)-BigInt(after.items[0].endTicks),BigInt(signed[i])*S);
  assert.equal(a.endTicks,b.startTicks);assert.equal(a.outPointTicks,b.inPointTicks);
 }
 const altered=structuredClone(after);
 altered.items[7].endTicks=String(BigInt(altered.items[7].endTicks)+S);
 assert.throws(()=>verify(before,altered,work),/TIMELINE_READBACK_MISMATCH/);
 return after;
}
test('linked roll preserves 7 independent split edits including the external recorder',()=>{
 apply(groupRows('Six.mov','External.wav'));
});
test('decode 6 independent stereo streams and an external WAV, then verify 28 signals through the linked plan',
 {skip:!process.env.SK_TIME_BOX},async t=>{
 const root=fs.realpathSync(process.env.SK_TIME_BOX),dir=fs.mkdtempSync(path.join(os.tmpdir(),'sk-stereo-sync-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const ff=path.resolve(root,JSON.parse(fs.readFileSync(path.join(root,'Tools/tools.json'),'utf8').replace(/^\uFEFF/,'')).ffmpeg);
 assert.ok(ff.startsWith(root+path.sep));
 const run=(...args)=>execFileSync(ff,['-nostdin','-v','error','-n',...args],{windowsHide:true,timeout:40000,maxBuffer:4*1024*1024});
 const source=path.join(dir,'Six.mov'),external=path.join(dir,'External.wav');
 const expected=(i,c)=>signals.map(n=>n+signed[i]+c*(2*i+1)+(i===6?3200:0));
 const pulse=(i,c)=>'0.6*('+expected(i,c).map(n=>'eq(n,'+n+')').join('+')+')';
 const input=i=>['-f','lavfi','-i',"aevalsrc='"+pulse(i,0)+'|'+pulse(i,1)+"':s=48000:d=3"];
 const ix=Array.from({length:6},(_,i)=>i);
 run('-f','lavfi','-i','color=c=black:s=160x90:r=60:d=3',...ix.flatMap(input),'-map','0:v',...ix.flatMap(i=>['-map',(i+1)+':a']),
  '-vf',"drawbox=x=0:y=0:w=iw:h=ih:c=white:t=fill:enable='eq(n,18)+eq(n,102)'",
  '-threads','2','-c:v','libx264','-bf','0','-preset','ultrafast','-c:a','pcm_s16le',source);
 run(...input(6),'-c:a','pcm_s16le',external);
 const probe=await probeSources(root,{clips:[source,external].map(sourcePath=>({sourcePath,in:0,out:2}))});
 assert.deepEqual(probe[source].channels,[2,2,2,2,2,2]);assert.equal(probe[external].videoStreams,0);
 assert.deepEqual(probe[external].channels,[2]);
 const scan=await inspect(root,{sourcePath:source,times:signals.map(n=>n/48000),
  map:{inTicks:'0',outTicks:String(2n*T),startTicks:String(7n*F),zeroTicks:String(zero)}});
 assert.ok(scan.cuts.every(c=>c.verified&&c.visible));assert.equal(scan.audio.length,6);
 const pixels=run('-i',source,'-map','0:v','-vf','scale=2:2','-pix_fmt','gray','-f','rawvideo','pipe:1');
 const flashes=[];
 for(let n=0;n<pixels.length;n+=4)if(pixels[n]>180)flashes.push(n/4);
 assert.deepEqual(flashes,[18,102]);
 const groups=[],before=groupRows(source,external),after=apply(before);
 for(let i=0;i<7;i++){
  const buffer=run('-i',i===6?external:source,'-map','0:a:'+(i===6?0:i),'-f','s16le','pipe:1');
  assert.equal(buffer.length,48000*3*4);
  for(let channel=0;channel<2;channel++){
   const pulses=[];
   for(let j=2*channel;j<buffer.length;j+=4)if(buffer.readInt16LE(j)>15000)pulses.push(Math.floor(j/4));
   assert.deepEqual(pulses,expected(i,channel));
   for(let k=0;k<2;k++){
    const place=(seq,index,ticks)=>{
     const r=seq.items[index+k*8],sourceTime=BigInt(ticks);
     assert.ok(sourceTime>=BigInt(r.inPointTicks)&&sourceTime<BigInt(r.outPointTicks));
     return String(zero+sourceTime+BigInt(r.startTicks)-BigInt(r.inPointTicks));
    };
    const v=scan.cuts[k].sourceTicks,a=BigInt(pulses[k])*S;
    const g={id:[i,channel,k].join('-'),sampleRate:48000,fps:'60/1',videoBefore:place(before,0,v),videoAfter:place(after,0,v),
     audioBefore:place(before,i+1,a),audioAfter:place(after,i+1,a)};
    assert.equal(g.videoAfter,scan.cuts[k].displayTicks);
    assert.equal(BigInt(g.audioAfter)-BigInt(g.videoAfter),BigInt(signed[i]+channel*(2*i+1))*S);
    groups.push(g);
   }
  }
 }
 const report=verifySync(groups);assert.ok(report.verified);assert.equal(report.count,28);
 groups[3].audioAfter=String(BigInt(groups[3].audioAfter)-S);
 groups[27].videoAfter=String(BigInt(groups[27].videoAfter)+F);
 const failed=verifySync(groups);assert.equal(failed.failures,2);assert.equal(failed.frameSlips,1);
});
