'use strict';
// Independent, read-only signal test for a completed channel-map live profile.
// node verify-surround.cjs INSTALLATION FIXTURE_PRPROJ
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const frequencies=[100,200,300,400,500,600],sampleRate=48000;
function detect(buffer){
 const samples=buffer.length/24;
 assert.ok(Number.isInteger(samples)&&samples>=24000,'NEED_HALF_SECOND_OF_6CH_FLOAT');
 const peaks=[];
 for(let channel=0;channel<6;channel++){
  const bins=frequencies.map(frequency=>{
   let sine=0,cosine=0;
   const n=24000,angle=2*Math.PI*frequency/sampleRate;
   for(let i=0;i<n;i++){
    const sample=buffer.readFloatLE(24*i+4*channel);
    sine+=sample*Math.sin(angle*i);cosine+=sample*Math.cos(angle*i);
   }
   return {frequency,amplitude:Math.hypot(sine,cosine)*2/n};
  }).sort((a,b)=>b.amplitude-a.amplitude);
  assert.ok(bins[0].amplitude>.18&&bins[0].amplitude<.22&&bins[1].amplitude<.0001,'MISSING_OR_MIXED_SIGNAL_'+channel);
  peaks.push(bins[0].frequency);
 }
 return peaks;
}
function verify(box,project){
 box=fs.realpathSync(box);project=fs.realpathSync(project);
 const dir=path.dirname(project);
 assert.equal(path.dirname(dir),path.join(box,'One time use things'));
 assert.match(path.basename(dir),/^pr-advanced-profiles-[A-Za-z0-9]{6}$/);
 assert.equal(path.basename(project),'Fixture.prproj');
 const file=path.join(dir,'receipts.ndjson');
 assert.equal(fs.realpathSync(file),file);
 const receipt=fs.readFileSync(file,'utf8').trim().split(/\r?\n/).map(s=>JSON.parse(s))
  .filter(row=>row.profile==='channel-map'&&row.label==='route-six'&&row.r.status==='success').at(-1);
 assert.ok(receipt,'CHANNEL_MAP_SUCCESS_RECEIPT_REQUIRED');
 const route=receipt.r.result.channelRouting[0];
 assert.deepEqual(route.channelMap,[1,0,2,3,5,4]);assert.equal(route.layout,'5.1');assert.ok(route.verified);
 assert.equal(path.dirname(route.sourcePath),dir);
 assert.equal(path.basename(route.sourcePath),receipt.run+'-channel-map.wav');
 assert.equal(path.dirname(route.outputPath),path.join(dir,'SK Media','Channel Maps'));
 assert.match(path.basename(route.outputPath),/^Surround-[0-9a-f]{24}\.wav$/);
 const config=JSON.parse(fs.readFileSync(path.join(box,'Tools','tools.json'),'utf8').replace(/^\uFEFF/,''));
 const exe=path.resolve(box,config.ffmpeg);
 assert.ok(exe.startsWith(box+path.sep));
 const read=f=>{
  assert.equal(fs.realpathSync(f),f);
  return detect(execFileSync(exe,['-nostdin','-v','error','-i',f,'-map','0:a:0','-t','1','-ar','48000','-c:a','pcm_f32le','-f','f32le','pipe:1'],
   {windowsHide:true,timeout:20000,maxBuffer:2000000}));
 };
 const inputHz=read(route.sourcePath),outputHz=read(route.outputPath);
 assert.deepEqual(inputHz,frequencies);
 assert.deepEqual(outputHz,route.channelMap.map(i=>inputHz[i]));
 return {verified:true,scope:'source and mapped media supplied to Premiere',inputHz,outputHz,channelMap:route.channelMap};
}
if(require.main===module)console.log(JSON.stringify(verify(...process.argv.slice(2))));
module.exports={detect,verify};
