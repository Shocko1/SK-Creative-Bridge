'use strict';
// Test the editable AE path with a colour clock and actual property readback.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),cp=require('node:child_process');
const tr=require('../../shared/transport.cjs'),root=path.resolve(__dirname,'../../..'),{context}=require('./live-deep.cjs');
const config=JSON.parse(fs.readFileSync(path.join(root,'Tools/tools.json'),'utf8').replace(/^\uFEFF/,''));
const ff=path.resolve(root,config.ffmpeg),py=path.resolve(root,config.python);
function curves(){
 const code='import sys,runpy,json;f=runpy.run_path(sys.argv[1])["picture_curve"]; print(json.dumps([f(dict(audio="keep",**v),dict(start=0,end=2,inPoint=0,outPoint=2),30) for v in [dict(mode="speed",rate=0.5),dict(mode="reverse"),dict(mode="ramp",rate=0,endRate=2),dict(mode="freeze",sourceTicks="317520000000")]]))';
 return JSON.parse(cp.execFileSync(py,['-I','-B','-c',code,path.join(root,'The bridge/Workflows/Dynamic Link/dynamic-link.py')],{windowsHide:true,encoding:'utf8'}));
}
async function main(){
 const t=context('verify-retime');
 try{
  const v=curves(),file=path.join(t.dir,'clock.mov'),clips=['red','lime','blue','white'];
  cp.execFileSync(ff,['-v','error','-nostdin','-n',...clips.flatMap(c=>['-f','lavfi','-i','color=c='+c+':s=640x360:r=30:d=0.5']),'-filter_complex','[0:v][1:v][2:v][3:v]concat=n=4:v=1:a=0','-threads','2','-c:v','libx264','-g','1','-pix_fmt','yuv420p',file],{windowsHide:true,timeout:30000});
  await t.begin();const cases=[];
  for(const [i,mode] of ['speed','reverse','ramp','freeze'].entries()){
   const compId=await t.comp('Rate '+mode,2);
   const [layerId]=await t.layers(compId,[{kind:'footage',sourcePath:file,start:0,end:2,name:mode,position:[320,180],audioEnabled:false,sourceTimeMap:v[i]}]);
   cases.push({compId,layerId,mode,keys:v[i]});
  }
  await t.reopen();
  for(const {mode,layerId,compId,keys} of cases){
   let worst=0;const read=async at=>(await t.call('property','readProperty',{compId,layerId,path:[{matchName:'ADBE Time Remapping'}],at})).value.stored;
   const samples=keys.slice(0,-1).flatMap((f,i)=>[f,{at:(f.at+keys[i+1].at)/2,source:(f.source+keys[i+1].source)/2}]);
   for(const point of samples){
    const got=await read(point.at);assert.ok(Number.isFinite(got));worst=Math.max(worst,Math.abs(got-point.source));
   }
   assert.ok(worst<.0001,'REOPEN_CURVE_MISMATCH_'+mode+'_'+worst);
   const colors=[];
   for(const n of [9,26,51]){
    const at=n/30,pix=await t.frame(compId,'sample-'+mode+'-'+n,at),rgb=Array.from(pix.subarray((640*180+320)*4,(640*180+320)*4+3));
    const j=keys.findIndex(k=>k.at>at),a=keys[j-1],b=keys[j];
    const expected=Math.min(3,Math.floor(2*(a.source+(b.source-a.source)*(at-a.at)/(b.at-a.at))+1e-6));
    const actual=rgb.every(x=>x>180)?3:rgb.indexOf(Math.max(...rgb));colors.push(actual);
    assert.ok(Math.max(...rgb)>180&&expected===actual,'WRONG_FRAME_'+mode+'_'+n+'_'+rgb+'_'+expected);
   }
   t.note('verified',{mode,keys:keys.length,samples:samples.length,worst,colors});
  }
  await t.save();await t.close();t.note('complete',{checks:cases.length});
 }catch(e){t.note('failed',{code:e.message.slice(0,320)});throw e}
}
if(require.main===module)main().catch(e=>{console.error(e.stack);process.exitCode=1}).finally(tr.close);
