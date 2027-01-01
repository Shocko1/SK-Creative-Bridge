'use strict';
// All frames and tones are local calibration signals. Use one encoding worker at a time.
const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process'),assert=require('node:assert/strict');
function create(set,dir,ff,fp,source){
 if(!['sandwich','handles'].includes(set))throw Error('UNKNOWN_FIXTURE');
 const cards=set==='sandwich'?[['A','0x205cc2',8],['B','0xb9e747',4],['C','0xe53677',8]]:[['D','0x223948',60]];
 const files=[];
 for(const [label,color,duration] of cards){
  const file=path.join(dir,'SK calibration '+label+'.mp4');
  if(source){
   assert.notEqual(path.resolve(source),path.resolve(dir));
   fs.copyFileSync(path.join(source,path.basename(file)),file,fs.constants.COPYFILE_EXCL);
  }else{
   const input='color=c='+color+':size=1080x1920:rate=60:duration='+duration;
   const args=['-nostdin','-v','error','-n','-filter_threads','1','-f','lavfi','-i',input];
   if(set==='handles'){
    for(const f of [311,457,607])args.push('-f','lavfi','-i','sine=frequency='+f+':sample_rate=48000:duration='+duration);
    args.push('-map','0:v:0','-map','1:a:0','-map','2:a:0','-map','3:a:0','-ac','2','-c:a','aac','-b:a','96k',
     '-vf',"drawbox=x=160:y=480:w=760:h=960:c=white:t=fill:enable='between(mod(t,3),1,1.99999)',drawbox=x=160:y=480:w=760:h=960:c=red:t=fill:enable='gte(mod(t,3),2)'");
   }
   args.push('-c:v','libx264','-threads:v','2','-preset','ultrafast','-g','60','-pix_fmt','yuv420p','-crf','19','-movflags','+faststart',file);
   cp.execFileSync(ff,args,{windowsHide:true,timeout:300000});
  }
  const data=JSON.parse(cp.execFileSync(fp,['-v','error','-show_streams','-of','json',file],{windowsHide:true,timeout:15000}));
  const [v,...audio]=data.streams;
  assert.equal(v.width,1080);assert.equal(v.height,1920);assert.equal(v.r_frame_rate,'60/1');
  assert.equal(+v.start_time,0);assert.equal(+v.nb_frames,60*duration);assert.equal(+v.duration,duration);
  assert.equal(audio.length,set==='handles'?3:0);assert.ok(audio.every(a=>a.channels===2&&a.sample_rate==='48000'));
  files.push(file);
 }
 return files;
}
module.exports={create};
if(require.main===module){
 const [base,directory]=process.argv.slice(2);
 const cfg=JSON.parse(fs.readFileSync(path.join(base,'Tools','tools.json'),'utf8').replace(/^\uFEFF/,''));
 const d=fs.mkdtempSync(path.join(fs.realpathSync(directory),'cards-'));console.log(d);
 for(const profile of ['sandwich','handles'])console.log(create(profile,d,path.resolve(base,cfg.ffmpeg),path.resolve(base,cfg.ffprobe)));
}
