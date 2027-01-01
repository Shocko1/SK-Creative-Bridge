'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {spawnSync,execFileSync}=require('node:child_process'),crypto=require('node:crypto'),os=require('node:os');
const root=path.resolve(__dirname,'../..'),cli=path.join(root,'The bridge/Workflows/Media/hevc.cjs');
const {sourceContract,validateOutput}=require(cli);
const sha=file=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
test('local HEVC rejects wrong ProRes variant, audio drift, missing audio and wrong output clock',()=>{
 const v={codec_type:'video',codec_name:'prores',codec_tag_string:'apcn',width:160,height:96,avg_frame_rate:'25/1',nb_frames:'25',duration:'1'};
 const a={codec_type:'audio',codec_name:'pcm_s16le',channels:2,duration:'1'};
 const input=(video,audio)=>({streams:[{...v,...video},{...a,...audio}],format:{duration:'1',format_name:'mov,mp4',tags:{major_brand:'qt  '}}});
 const {rendered,expect}=sourceContract(input());
 assert.throws(()=>sourceContract(input({codec_tag_string:'apch'})),/PRORES/);
 assert.throws(()=>sourceContract(input({color_transfer:'smpte2084'})),/UNSUPPORTED/);
 assert.throws(()=>sourceContract(input({}, {duration:'0.5'})),/TIMING/);
 assert.throws(()=>sourceContract({...input(),streams:[v]}),/AUDIO/);
 const out=input({codec_name:'hevc',codec_tag_string:'hvc1',pix_fmt:'yuv420p'},{codec_name:'aac',sample_rate:'48000'});
 out.format.tags.major_brand='isom';
 validateOutput(out,rendered,expect);
 assert.throws(()=>validateOutput(out,{...rendered,frames:24},expect),/FRAME_COUNT/);
});
test('real local HEVC verifies a signed-off source digest, no overwrite, grants, replay and tamper detection',()=>{
 const home=fs.mkdtempSync(path.join(os.tmpdir(),'sk-local-hevc-'));
 try{
  const tmp=path.join(home,'user'),job=path.join(home,'job'),other=path.join(home,'other');
  for(const dir of [tmp,job,other])fs.mkdirSync(dir);
  const env={...process.env,LOCALAPPDATA:tmp},opts={env,windowsHide:true,timeout:30000,encoding:'utf8'};
  const policy=path.join(root,'The bridge/shared/policy.cjs');
  execFileSync(process.execPath,['-e',"for (const d of process.argv.slice(2))require(process.argv[1]).grant(d,['export'])",policy,job,other],opts);
  const tools=JSON.parse(fs.readFileSync(path.join(root,'Tools/tools.json'),'utf8').replace(/^\uFEFF/,''));
  const input=path.join(job,'confirmed.mov'),output=path.join(job,'delivery.mp4');
  execFileSync(path.resolve(root,tools.ffmpeg),['-nostdin','-n','-v','error','-f','lavfi','-i','testsrc2=s=160x96:r=25:d=1',
    '-f','lavfi','-i','sine=frequency=1000:sample_rate=48000:duration=1','-threads','1','-c:v','prores_ks','-profile:v','2',
    '-pix_fmt','yuv422p10le','-ac','2','-c:a','pcm_s16le',input],opts);
  const checksum=sha(input);
  function run(dest=output,sum=checksum){
   const r=spawnSync(process.execPath,[cli,input,sum,dest],opts);
   if(r.error)throw r.error;
   return JSON.parse(r.stdout||r.stderr);
  }
  assert.equal(run(output,'x').code,'SOURCE_SHA256_REQUIRED');
  assert.equal(run(output,'0'.repeat(64)).code,'SOURCE_SHA256_MISMATCH');
  assert.equal(run(path.join(other,'out.mp4')).code,'SAME_JOB_REQUIRED');
  assert.equal(run(path.join(home,'ungranted.mp4')).code,'PROJECT_SCOPE_REQUIRED');
  const old=path.join(job,'existing.mp4');fs.writeFileSync(old,'keep');
  assert.equal(run(old).code,'EXPORT_OUTPUT_EXISTS');assert.equal(fs.readFileSync(old,'utf8'),'keep');
  const result=run();assert.equal(result.status,'success',result.code);
  assert.equal(result.videoCodec,'hevc');assert.equal(result.audioCodec,'aac');
  assert.equal(result.frames,25);assert.equal(result.adobeDirect,false);
  assert.equal(result.sha256,sha(output));assert.equal(result.sourceSha256,checksum);
  const stamp=fs.statSync(output).mtimeMs;
  const again=run();assert.equal(again.replayed,true);assert.equal(again.sha256,result.sha256);
  assert.equal(fs.statSync(output).mtimeMs,stamp);
  fs.appendFileSync(output,'changed');
  assert.equal(run().code,'EXPORT_OUTPUT_CHANGED');
  assert.equal(sha(input),checksum);
 }finally{fs.rmSync(home,{recursive:true,force:true})}
});

test('local HEVC recovers only its own ready publication, never re-encodes or overwrites', {timeout:45000},async t=>{
 const home=fs.mkdtempSync(path.join(os.tmpdir(),'sk-hevc-ready-'));
 t.after(()=>fs.rmSync(home,{recursive:true,force:true}));
 const tmp=path.join(home,'user'),job=path.join(home,'job');
 for(const dir of [tmp,job])fs.mkdirSync(dir);
 const opts={env:{...process.env,LOCALAPPDATA:tmp},windowsHide:true,timeout:12000,encoding:'utf8'};
 const policy=path.join(root,'The bridge/shared/policy.cjs');
 execFileSync(process.execPath,['-e',"require(process.argv[1]).grant(process.argv[2],['export'])",policy,job],opts);
 const tools=JSON.parse(fs.readFileSync(path.join(root,'Tools/tools.json'),'utf8').replace(/^\uFEFF/,''));
 const input=path.join(job,'source.mov');
 execFileSync(path.resolve(root,tools.ffmpeg),['-nostdin','-n','-v','error','-f','lavfi','-i','testsrc2=s=160x96:r=25:d=1',
  '-f','lavfi','-i','sine=frequency=1000:sample_rate=48000:duration=1','-threads','1','-c:v','prores_ks','-profile:v','2',
  '-pix_fmt','yuv422p10le','-ac','2','-c:a','pcm_s16le',input],opts);
 const digest=sha(input),claims=path.join(tmp,'EditWithAI','export-reservations');
 const fault=[
  "const fs=require('node:fs'),cp=require('node:child_process'),path=require('node:path');",
  "const [cli,input,digest,dest,phase]=process.argv.slice(1);",
  "const link=fs.linkSync,rename=fs.renameSync,unlink=fs.unlinkSync;",
  "fs.linkSync=(a,b)=>{",
  " if(phase==='stage')throw Object.assign(Error('simulate stop before publication'),{code:'EEXIST'});",
  " if(phase==='move')return rename(a,b);",
  " return link(a,b);",
  "};",
  "fs.renameSync=(a,b)=>{",
  " if(!['complete','recover'].includes(phase)&&path.basename(path.dirname(b))==='local-hevc'&&JSON.parse(fs.readFileSync(a)).status==='complete')throw Error('stop before ledger commit');",
  " return rename(a,b);",
  "};",
  "fs.unlinkSync=f=>{if(phase==='complete'&&path.basename(path.dirname(f))==='export-reservations')throw Error('stop before release');return unlink(f)};",
  "if(phase==='recover'){",
  " const key=require('node:util').promisify.custom,original=cp.execFile;",
  " cp.execFile=(...args)=>original(...args);",
  " cp.execFile[key]=(bin,args,opts)=>{if(args.includes('libx265'))throw Error('encoder executed during recovery');return original[key](bin,args,opts)};",
  "}",
  "require(cli).convert(input,digest,dest).then(r=>console.log(JSON.stringify(r)),e=>console.log(JSON.stringify({code:e.message})));"
 ].join('\n');
 const invoke=(out,phase='recover')=>JSON.parse(execFileSync(process.execPath,['-e',fault,cli,input,digest,out,phase],opts));
 for(const phase of ['stage','publish','move','complete']){
  const out=path.join(job,phase+'.mp4'),first=invoke(out,phase);
  if(phase==='complete')assert.equal(first.status,'success');
  else assert.equal(first.code,phase==='stage'?'EXPORT_OUTPUT_EXISTS':'EXPORT_LEDGER_WRITE_PENDING');
  const folders=path.join(job,'SK Runtime','Media Encoder','local-hevc');
  const receipt=fs.readdirSync(folders).map(n=>path.join(folders,n)).find(f=>JSON.parse(fs.readFileSync(f)).outputPath===out);
  const j=JSON.parse(fs.readFileSync(receipt));
  assert.equal(j.status,phase==='complete'?'complete':'ready');
  assert.equal(fs.readdirSync(claims).length,1);
  const claim=path.join(claims,fs.readdirSync(claims)[0]),raw=fs.readFileSync(claim);
  const observed=phase==='stage'?j.renderPath:out;
  const stamp=fs.statSync(observed).mtimeMs;
  if(phase==='stage'){
   const key='sk-local-hevc-'+require(path.join(root,'The bridge/shared/workspace.cjs')).digest(out);
   const server=require('node:net').createServer(s=>s.destroy());
   await new Promise((ok,no)=>server.once('error',no).listen({path:process.platform==='win32'?'\\\\.\\pipe\\'+key:'\0'+key,exclusive:true},ok));
   try{assert.equal(invoke(out).code,'LOCAL_HEVC_BUSY')}finally{await new Promise(ok=>server.close(ok))}
   for(const patch of [{publisher:null},{status:'encoding'},{request:{...j.request,operationId:'other'}},{fileId:'0:0'},
    {renderPath:out},{contentCheck:{framesScanned:999}},{media:{...j.media,videoCodec:'h264'}}]){
    fs.writeFileSync(receipt,JSON.stringify({...j,...patch}));
    assert.equal(invoke(out).code,'LOCAL_HEVC_RECONCILE_FIRST');
    assert.equal(fs.existsSync(out),false);
   }
   fs.writeFileSync(receipt,JSON.stringify(j));
   fs.writeFileSync(out,'unrelated');
   assert.equal(invoke(out).code,'LOCAL_HEVC_RECONCILE_FIRST');
   assert.equal(fs.readFileSync(out,'utf8'),'unrelated');fs.unlinkSync(out);
  }
  fs.writeFileSync(claim,JSON.stringify({owner:'unrelated'}));
  assert.equal(invoke(out).code,'LOCAL_HEVC_RECONCILE_FIRST');
  assert.equal(JSON.parse(fs.readFileSync(claim)).owner,'unrelated');
  fs.writeFileSync(claim,raw);
  const recovered=invoke(out);
  assert.equal(recovered.reconciled,true,recovered.code);assert.equal(recovered.replayed,true);
  assert.equal(recovered.verified,true);assert.equal(recovered.frames,25);
  assert.equal(recovered.sha256,sha(out));assert.equal(sha(out),j.sha256);
  assert.equal(fs.statSync(out).mtimeMs,stamp);assert.equal(fs.existsSync(claim),false);
  assert.equal(JSON.parse(fs.readFileSync(receipt)).status,'complete');
  assert.equal(invoke(out).replayed,true);
 }
});
