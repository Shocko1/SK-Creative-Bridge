'use strict';
const fs=require('fs'),path=require('path'),crypto=require('crypto'),{PNG}=require('../vendor/pngjs'),{target}=require('./editing.cjs');
const {pending}=require('./pending.cjs');
function contains(root,child){
 const relative=path.relative(root,child);
 return relative===''||relative!=='..'&&!relative.startsWith('..'+path.sep)&&!path.isAbsolute(relative);
}
function validate(root,p){
 target(p);
 if(!Array.isArray(p.frames)||!p.frames.length)throw Error('INVALID_FRAME_BATCH');
 const toolbox=fs.realpathSync(root),external=p.outputRoot!==undefined,seen=new Set();
 if(external&&(typeof p.outputRoot!=='string'||!path.isAbsolute(p.outputRoot)))throw Error('FRAME_OUTPUT_ROOT_REQUIRED');
 const approved=fs.realpathSync(external?p.outputRoot:path.join(toolbox,'One time use things'));
 if(!fs.statSync(approved).isDirectory()||external&&contains(toolbox,approved))throw Error('FRAME_OUTPUT_ROOT_INVALID');
 for(const f of p.frames){
  if(!f||!Number.isFinite(f.seconds)||f.seconds<0||typeof f.outputPath!=='string'||
     !path.isAbsolute(f.outputPath)||path.extname(f.outputPath).toLowerCase()!=='.png')throw Error('INVALID_FRAME');
  const parent=fs.realpathSync(path.dirname(f.outputPath));
  if(!contains(approved,parent)||external&&contains(toolbox,parent))throw Error(external?'FRAME_OUTPUT_OUTSIDE_ROOT':'FRAME_OUTPUT_OUTSIDE_SCRATCH');
  const key=path.join(parent,path.basename(f.outputPath)).toLowerCase();
  if(seen.has(key)||fs.existsSync(f.outputPath))throw Error('FRAME_OUTPUT_EXISTS');
  seen.add(key);
 }
 if(!Number.isInteger(p.width)||p.width<16||p.width>16384||!Number.isInteger(p.height)||p.height<16||p.height>16384||p.height*p.width>67108864)throw Error('INVALID_FRAME_DIMENSIONS');
 return p;
}
async function waitForPng(file,width,height){const deadline=Date.now()+30000;while(Date.now()<deadline){let fd;try{fd=fs.openSync(file,'r');const size=fs.fstatSync(fd).size;if(size>=36){const head=Buffer.alloc(24),tail=Buffer.alloc(12);fs.readSync(fd,head,0,24,0);fs.readSync(fd,tail,0,12,size-12);if(tail.subarray(0,8).toString('hex')==='0000000049454e44'){if(head.subarray(0,8).toString('hex')!=='89504e470d0a1a0a'||head.readUInt32BE(16)!==width||head.readUInt32BE(20)!==height)throw Error('FRAME_PNG_VERIFY_FAILED');
if(size>512*1024*1024)throw Error('FRAME_PNG_TOO_LARGE');
const raw=fs.readFileSync(file);
let decoded;
try{decoded=PNG.sync.read(raw,{checkCRC:true});if(decoded.width!==width||decoded.height!==height||decoded.data.length!==width*height*4)throw Error();}
catch(e){throw Error('FRAME_PNG_DECODE_FAILED');}
if(pending(decoded.data,width,height))throw Error('FRAME_MEDIA_PENDING');
return crypto.createHash('sha256').update(raw).digest('hex');}}}catch(e){if(!['ENOENT','EBUSY'].includes(e.code))throw e;}finally{if(fd!==undefined)fs.closeSync(fd);}await new Promise(r=>setTimeout(r,100));}throw Error('FRAME_RENDER_TIMEOUT');}
async function execute(store,transport,p,wait=ms=>new Promise(done=>setTimeout(done,ms))){
 let release,before,after;
 const frames=[],receipts=[],start=Date.now();
 try{
  validate(store.root,p);
  if(!transport.ready())throw Error('UXP_PANEL_NOT_CONNECTED');
  release=store.lock();
  for(let i=0;i<p.frames.length;i+=12){
   const batch=p.frames.slice(i,i+12);
   const r=await transport.call('frames',{...p,frames:batch});
   if(before===undefined)before=r.playheadBefore;
   after=r.playheadAfter;
   if(!Number.isFinite(before)||after!==before)throw Error('FRAME_PLAYHEAD_CHANGED');
   if(!Array.isArray(r.frames)||r.frames.length!==batch.length)throw Error('UXP_FRAME_RECEIPT_MISMATCH');
   for(let j=0;j<batch.length;j++){
    const f=batch[j];
    if(r.frames[j].seconds!==f.seconds)throw Error('UXP_FRAME_RECEIPT_MISMATCH');
    let digest,retry=0;
    if(r.privateFrames){
     let artifact=r.privateFrames[j];
     // Retry the read alone, under the same lock. Never replay an edit or copy a pending frame.
     const delays=[350,900,1800,3000,5000];
     for(;;){
      if(typeof artifact!=='string'||!path.isAbsolute(artifact))throw Error('UXP_FRAME_RECEIPT_MISMATCH');
      try{digest=await waitForPng(artifact,p.width,p.height);break;}
      catch(e){
       if(e.message!=='FRAME_MEDIA_PENDING')throw e;
       if(retry===delays.length)throw e;
       if(fs.lstatSync(artifact).isFile())fs.unlinkSync(artifact);
       await wait(delays[retry++]);
       validate(store.root,{...p,frames:[f]});
       const next=await transport.call('frames',{...p,frames:[f]});
       if(next.playheadBefore!==before||next.playheadAfter!==before)throw Error('FRAME_PLAYHEAD_CHANGED');
       if(next.frames?.length!==1||next.frames[0].seconds!==f.seconds||next.privateFrames?.length!==1)
        throw Error('UXP_FRAME_RECEIPT_MISMATCH');
       artifact=next.privateFrames[0];
      }
     }
     if(!fs.lstatSync(artifact).isFile())throw Error('UXP_PRIVATE_FRAME_NOT_FILE');
     validate(store.root,{...p,frames:[f]});
     fs.copyFileSync(artifact,f.outputPath,fs.constants.COPYFILE_EXCL);
     if(crypto.createHash('sha256').update(fs.readFileSync(f.outputPath)).digest('hex')!==digest)throw Error('FRAME_COPY_CHANGED');
     try{fs.unlinkSync(artifact);}catch(ignore){}
    }else digest=await waitForPng(f.outputPath,p.width,p.height);
    frames.push(f);receipts.push({...f,index:i+j,sha256:digest,decoded:true,...(retry?{pendingRetries:retry}:{})});
   }
  }
  return {status:'success',frames,receipts,playheadBefore:before,playheadAfter:after,elapsedMs:Date.now()-start,screenControl:false};
 }catch(e){return {status:'error',code:e.code==='EEXIST'?'FRAME_OUTPUT_EXISTS':e.message,frames,receipts,nextIndex:frames.length};}
 finally{if(release)release();}
}
module.exports={validate,execute};
