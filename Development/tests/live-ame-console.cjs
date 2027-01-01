'use strict';
// Opt-in Windows experiment. The only Adobe calls in the script below are reads.
// Reference: https://ame-scripting.docsforadobe.dev/guide/
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {execFileSync,spawn}=require('node:child_process'),{once}=require('node:events');
const {setTimeout:delay}=require('node:timers/promises');
const discovery=require('../../The bridge/shared/adobe-discovery.cjs');
const proof=require('../../The bridge/Me/queue-proof.cjs');
const jobs=require('../../The bridge/shared/workspace.cjs');
const check=(ok,code)=>{if(!ok)throw Error(code)};
function consolePath(file){
 check(!/\s/.test(file),'AME_CONSOLE_PATH_MUST_HAVE_NO_SPACES');
 return file;
}
function target(rows){
 const item=discovery.select(rows,'me');
 check(item.processCheck&&item.eligible&&!item.pid&&
  rows.filter(x=>x.app==='me').every(x=>x.processCheck&&!x.unidentified&&!x.sessions?.length),'REQUIRE_CLOSED_AME');
 check(item.version==='27.0.1.6'&&path.basename(item.path).toLowerCase()==='adobe media encoder.exe','UNTESTED_ENCODER');
 return item;
}
function script(receipt,nonce){
 check(/^[a-f0-9]{32}$/.test(nonce),'INVALID_NONCE');
 const q=JSON.stringify(receipt.replace(/\\/g,'/')).replace(/[^\x20-\x7e]/g,c=>'\\u'+c.charCodeAt(0).toString(16).padStart(4,'0'));
 return [
  '(function(){',
  'var f=new File('+q+'),row=["'+nonce+'"];',
  'function add(v){row.push(encodeURIComponent(String(v)));}',
  'function methods(o){var a=[],m,i;try{m=o.reflect.methods;for(i=0;i<m.length;i++){',
  'if(/batch|queue|job/i.test(m[i].name))a.push(String(m[i].name));}}catch(ignore){}return a.join(",");}',
  'try{',
  'var h=app.getEncoderHost();',
  'add(h.getBatchEncoderStatus());',
  'add(typeof h.isBatchRunning==="function"?h.isBatchRunning():"unknown");',
  'add(app.version);add(app.buildNumber);add(methods(h));add(methods(app.getFrontend()));',
  '}catch(e){row=["'+nonce+'","error"];add(e.number);}',
  'f.encoding="UTF-8";if(!f.exists&&f.open("w")){f.writeln(row.join("|"));f.close();}',
  '})();'
 ].join('\n');
}
function parse(text,nonce){
 const fields=text.replace(/^\uFEFF/,'').trim().split('|').map(decodeURIComponent);
 check(fields[0]===nonce,'CONSOLE_RECEIPT_MISMATCH');
 check(fields[1]!=='error','CONSOLE_SCRIPT_ERROR');
 check(fields.length===7&&fields[1]==='stopped'&&['false','unknown'].includes(fields[2]),'ENCODER_NOT_STOPPED');
 return {batchStatus:fields[1],running:fields[2],appVersion:fields[3],buildNumber:fields[4],
  encoderMethods:fields[5].split(',').filter(Boolean),frontendMethods:fields[6].split(',').filter(Boolean)};
}
function documents(){
 const ps=path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
 const dir=execFileSync(ps,['-NoProfile','-NonInteractive','-Command',
  '[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; [Environment]::GetFolderPath("MyDocuments")'],
 {windowsHide:true,encoding:'utf8',timeout:10000}).trim();
 return jobs.physical(dir);
}
async function run(){
 check(process.platform==='win32','WINDOWS_REQUIRED');
 // AME 27.0.1.6 can silently ignore a quoted es.processFile script path.
 const temp=jobs.physical(consolePath(path.resolve(os.tmpdir())));
 const docs=documents(),host=target(discovery.discover());
 const before=proof.verify(host.version,docs);
 const dir=fs.mkdtempSync(path.join(temp,'sk-ame-read-'));
 const nonce=crypto.randomBytes(16).toString('hex');
 const source=jobs.safe(dir,'inspect.jsx'),receipt=jobs.safe(dir,'readback.txt');
 const jsx=script(receipt,nonce);
 fs.writeFileSync(source,jsx,{flag:'wx',encoding:'ascii'});
 console.log(JSON.stringify({event:'probe',dir,build:host.version,queue:'saved-empty',seconds:90}));
 const next=target(discovery.discover());
 check(jobs.equal(next.path,host.path)&&proof.verify(next.version,docs)===before,'ENCODER_CHANGED');
 check(!fs.existsSync(receipt)&&fs.readFileSync(jobs.safe(dir,'inspect.jsx'),'ascii')===jsx,'PROBE_CHANGED');
 const child=spawn(next.path,['--console','es.processFile',source],{shell:false,windowsHide:true,detached:true,stdio:'ignore'});
 await once(child,'spawn');
 child.unref();
 let reply,problem;
 try{
  for(let i=0;i<180;i++){
   await delay(500);
   if(!fs.existsSync(receipt))continue;
   const f=fs.lstatSync(jobs.safe(dir,'readback.txt'));
   check(f.isFile()&&f.size<=65536,'INVALID_CONSOLE_RECEIPT');
   let raw;
   try{raw=fs.readFileSync(receipt,'utf8');}
   catch(e){if(['EBUSY','EACCES'].includes(e.code))continue;throw e;}
   if(!raw.endsWith('\n')&&!raw.endsWith('\r'))continue;
   reply=parse(raw,nonce);break;
  }
 }catch(e){problem=e;}
 check(proof.verify(next.version,docs)===before,'SAVED_QUEUE_CHANGED');
 if(problem)throw problem;
 check(reply,'NO_CONSOLE_READBACK');
 return {status:'success',...reply,build:host.version,pid:child.pid,receipt,savedQueueEmpty:true,
  queueControlsUsed:false,scope:'script execution and stopped-state query only'};
}
if(require.main===module){
 if(process.argv.length!==3||process.argv[2]!=='--run'){
  console.log('With AME closed and the saved queue empty, run node Development/tests/live-ame-console.cjs --run. TEMP and TMP must point to a physical folder with no spaces. A readback in the printed temporary folder proves command-line script execution. The test never submits items or edits preferences. It leaves AME open if Adobe keeps it running. Missing evidence after 90 seconds is inconclusive.');
  if(process.argv[2]!=='--help')process.exitCode=2;
 }else run().then(result=>console.log(JSON.stringify(result))).catch(e=>{
  console.log(JSON.stringify({status:'error',code:/^[A-Z0-9_]+$/.test(e.message)?e.message:e.code||'CONSOLE_CHECK_FAILED',
   message:e.message==='AME_CONSOLE_PATH_MUST_HAVE_NO_SPACES'?'Set TEMP and TMP to a physical directory with no spaces before running the AME console probe.':undefined}));
  process.exitCode=1;
 });
}
module.exports={target,parse,script,consolePath,documents};
