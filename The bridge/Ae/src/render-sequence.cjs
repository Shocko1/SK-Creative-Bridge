'use strict';
const fs=require('fs'),path=require('path'),{execFile}=require('child_process'),{promisify}=require('util');
const {hash,atomic}=require('../../Pr/src/store.cjs'),{probeFile}=require('../../Pr/src/media.cjs');
const jobs=require('../../shared/workspace.cjs'),delivery=require('../../Me/delivery.cjs');
function sequence(folder,requested){
 const names=fs.readdirSync(folder).sort(),ext=requested.frameExtension??'png';
 if(!['tif','png'].includes(ext))throw Error('RENDER_SEQUENCE_TYPE_INVALID');
 if(names.length!==requested.frames||!names.length||names.some(n=>!/^frame_[0-9]{6,}\.(png|tif)$/.test(n)||!n.endsWith('.'+ext)))
  throw Error('RENDER_SEQUENCE_INCOMPLETE');
 const ordered=names.map(n=>({file:jobs.safe(folder,n),index:Number(n.slice(6,-4))})).sort((a,b)=>a.index-b.index);
 const start=ordered[0].index;
 if(start!==requested.first||ordered.some((x,n)=>x.index!==start+n||!fs.lstatSync(x.file).isFile()||!fs.statSync(x.file).size))
  throw Error('RENDER_SEQUENCE_GAP');
 return ordered;
}
// FFmpeg's explode mode rejects the standard orientation tag in AE TIFFs.
// Validate its value explicitly. Unrotated single-image frames must match the probe.
function verifyTiff(file,width,height){
 const fail=()=>{throw Error('TIFF_FRAME_UNVERIFIED')};
 const fd=fs.openSync(file,'r');
 try{
  const size=fs.fstatSync(fd).size;
  const read=(offset,n)=>{
   if(offset<0||offset+n>size)fail();
   const data=Buffer.alloc(n);
   if(fs.readSync(fd,data,0,n,offset)!==n)fail();
   return data;
  };
  const header=read(0,8),tag=header.toString('ascii',0,2);
  if(tag!=='MM'&&tag!=='II')fail();
  const suffix=tag==='MM'?'BE':'LE',u16=(b,i)=>b['readUInt16'+suffix](i),u32=(b,i)=>b['readUInt32'+suffix](i);
  if(u16(header,2)!==42)fail();
  const base=u32(header,4),count=u16(read(base,2),0);
  if(base<8||count<2||count>2048)fail();
  const entries=read(base+2,count*12+4),fields=new Map();
  if(u32(entries,count*12)!==0)fail();
  for(let i=0;i<count*12;i+=12){
   const id=u16(entries,i);
   if(![256,257,274,273,279].includes(id))continue;
   const type=u16(entries,i+2),n=u32(entries,i+4);
   if(fields.has(id)||![3,4].includes(type)||!n||n>65536||(![273,279].includes(id)&&n!==1))fail();
   const stride=type===3?2:4,len=n*stride;
   const bytes=len>4?read(u32(entries,i+8),len):entries.subarray(i+8,i+8+len);
   fields.set(id,Array.from({length:n},(_,x)=>(stride===2?u16:u32)(bytes,x*stride)));
  }
  const offsets=fields.get(273),lengths=fields.get(279);
  if(fields.get(256)?.[0]!==width||fields.get(257)?.[0]!==height||(fields.get(274)?.[0]??1)!==1||
    !offsets||offsets.length!==lengths?.length||offsets.some((v,i)=>!lengths[i]||v<8||v+lengths[i]>size))fail();
 }finally{fs.closeSync(fd)}
}
async function hashes(list){
 const rows=[];
 for(const {file} of list)rows.push({file:path.basename(file),bytes:fs.statSync(file).size,sha256:await delivery.sha(file)});
 return rows;
}
async function publishSequence(store,file,j){
 const dir=path.dirname(j.renderPath),dest=j.outputPath,expected=jobs.exportDirectory(j.request.target.projectPath,dest,store.jobOptions);
 if(!jobs.equal(path.dirname(dir),expected)||!/^\.sk-render-[a-z0-9]+$/i.test(path.basename(dir)))throw Error('EXPORT_DESTINATION_CHANGED');
 if(j.status!=='ready'){
  const list=sequence(dir,j.rendered);
  const data=await probeFile(store.root,list[0].file),frame=data.streams?.find(x=>x.codec_type==='video');
  const ext=j.rendered.frameExtension??'png',codec=ext==='tif'?'tiff':'png';
  if(!frame||frame.codec_name!==codec)throw Error('INVALID_IMAGE_SEQUENCE_CODEC');
  const alpha=/^(rgba|bgra|argb|abgr|ya\d|yuva|gbrap)/.test(frame.pix_fmt);
  const media={videoCodec:codec,width:frame.width,height:frame.height,hasAlpha:alpha,fps:j.rendered.fps,videoStreams:1,audioStreams:0};
  for(const [key,v] of Object.entries(j.request.expect||{}))if(media[key]!==v)throw Error('SEQUENCE_MEDIA_MISMATCH');
  const settings=JSON.parse(fs.readFileSync(path.join(store.root,'Tools','tools.json'),'utf8').replace(/^\uFEFF/,''));
  const ff=path.resolve(store.root,settings.ffmpeg);
  if(!jobs.within(store.root,ff))throw Error('INVALID_FFMPEG_TOOL');
  if(codec==='tiff')for(const row of list)verifyTiff(row.file,frame.width,frame.height);
  await promisify(execFile)(ff,['-nostdin','-loglevel','error','-xerror',...(codec==='tiff'?[]:['-err_detect','explode']),'-start_number',String(j.rendered.first),
   '-i',path.join(dir,'frame_%06d.'+ext),'-map','0:v:0','-f','null','-'],{windowsHide:true});
  const rows=await hashes(list);
  const identity=fs.statSync(dir,{bigint:true});
  Object.assign(j,{media,status:'ready',sha256:hash(rows),fileId:String(identity.dev)+':'+String(identity.ino),
   bytes:rows.reduce((n,e)=>n+e.bytes,0),frames:rows});
  atomic(file,j);
 }
 if(!fs.existsSync(dest))fs.renameSync(dir,dest);
 const stat=fs.lstatSync(dest,{bigint:true});
 if(!stat.isDirectory()||String(stat.dev)+':'+String(stat.ino)!==j.fileId||
    hash(await hashes(sequence(dest,j.rendered)))!==j.sha256)throw Error('EXPORT_PUBLICATION_CHANGED');
 j.status='complete';atomic(file,j);delivery.release(store,j);
}
module.exports={sequence,hashes,publishSequence,verifyTiff};
