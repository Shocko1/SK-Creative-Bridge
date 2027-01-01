'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm');
const {consolePath,target}=require('./live-ame-console.cjs');
const {fixturePreset,destination,assertOwner,assertLive,script,parse,result,decoded,marker}=require('./live-ame-file.cjs');
const nonce='f00dface'.repeat(4),dir='C:/fixture',paths={presetPath:dir+'/stock.epr',input:dir+'/sample-'+nonce+'.mp4',output:dir+'/out',receipt:dir+'/events.txt',permit:dir+'/permit.txt'};
const file=paths.output+'/sample-'+nonce+'.mp4';
const win=p=>p.replace(/\//g,'\\');
test('console paths and destination reject spaces, traversal and relative paths',()=>{
 assert.equal(consolePath('C:/Temp'),'C:/Temp');
 for(const p of ['C:/My PC','C:/Temp\tABC'])assert.throws(()=>consolePath(p),/NO_SPACES/);
 for(const p of ['C:/My PC','D:/nested/../file','./f','//remote/f','C:/file:data'])assert.throws(()=>destination(p));
 assert.equal(destination('C:/Temp/Test'),'C:\\Temp\\Test');
});
test('the encoder must be closed first, then exactly one owned process with unchanged arguments',()=>{
 const host={path:'C:\\Adobe\\Adobe Media Encoder.exe',app:'me',processCheck:true,eligible:true,company:'Adobe',
  product:'Media Encoder',version:'27.0.1.6',sessions:[]};
 if(process.platform==='win32')assert.equal(target([host]),host);
 assert.throws(()=>target([{...host,sessions:[{pid:3}]}]));
 const jsx='C:\\fixture\\submit.jsx',row={pid:10,path:host.path,args:'"'+host.path+'" --console es.processFile '+jsx,started:1};
 assert.equal(assertOwner([row],host,10,jsx),1);
 const session={pid:10,startedAtMs:1,helper:false,roleKnown:true};
 const live={...host,sessions:[session]};
 assertLive([live],host,10,1);
 for(const patch of [{pid:9},{startedAtMs:2},{helper:true},{roleKnown:false}]){
  assert.throws(()=>assertLive([{...live,sessions:[{...session,...patch}]}],host,10,1));
 }
 assert.throws(()=>assertLive([live,{...host,unidentified:1}],host,10,1));
 for(const rows of [[],[row,row],[{...row,pid:11}],[{...row,args:row.args+' other'}],[{...row,started:2}]]){
  assert.throws(()=>assertOwner(rows,host,10,jsx,1),/STARTUP_ARGS/);
 }
});
function mock(options={}){
 const global={},listeners={},calls=[],entries=[];
 function File(name){
  this.fsName=options.badPath?'C:\\wrong.mp4':win(name);
  this.exists=name===paths.receipt?entries.length>0:name===paths.permit?!options.missing:true;
  this.open=()=>true;this.close=()=>true;this.read=()=>nonce;
  this.writeln=line=>{entries.push(line);return true;};
 }
 function Folder(name){this.fsName=win(name);this.exists=true;this.getFiles=()=>options.busyDir?['other']:[];}
 const api={addEventListener:(name,f)=>{listeners[name]=f;},removeEventListener:name=>{delete listeners[name];},
  getSourceMediaInfo(source){
   assert.equal(source,win(paths.input));
   return options.badSource?null:{width:'640',height:'360',frameRate:'30'};
  },
  exportItem(...args){
   calls.push({args,names:Object.keys(listeners)});
   if(options.noWrapper)return null;
   return {outputFiles:[options.foreign||file],addEventListener:(name,f)=>{listeners[name]=f;}};
  }
 };
 const timers=[];
 let reads=0;
 const app={buildNumber:6,getEncoderHost:()=>({getBatchEncoderStatus:()=>options.busy||options.lateBusy&&++reads>2?'running':'stopped',isBatchRunning:()=>false}),
  getFrontend:()=>({}),getExporter:()=>api,wait(){},
  scheduleTask:(body,ms,repeat)=>timers.push({body,ms,repeat})};
 const code=script(paths,nonce,Date.now()+60000);
 assert.doesNotMatch(code,/runBatch|pauseBatch|stopBatch|removeAllBatchItems|startQueue/);
 const ctx=vm.createContext({File,Folder,app,$:{global}});
 vm.runInContext(code,ctx,{timeout:1000});
 assert.equal(calls.length,0);
 assert.equal(timers.length,1);
 assert.equal(timers[0].repeat,false);
 assert.ok(timers[0].ms>0);
 vm.runInContext(timers[0].body,ctx,{timeout:1000});
 assert.equal(timers.length,1);
 if(options.error)listeners.onError({result:'Failed!'});
 listeners.onEncodeComplete?.({encodeCompleteStatus:true,encodeCompleteTime:500});
 listeners.onEncodeFinished?.({result:options.status||'Done!'});
 return {calls,events:parse(entries.join('\r\n')+'\r\n',nonce),global};
}
test('one export with prior listeners, exact output receipt, no persistent job after completion',()=>{
 const {calls,events,global}=mock();
 assert.equal(calls.length,1);
 assert.deepEqual(calls[0].names,['onEncodeComplete','onError']);
 assert.deepEqual(calls[0].args.slice(0,2),[win(paths.input),win(paths.output)]);
 assert.equal(calls[0].args[2],win(paths.presetPath));
 assert.deepEqual(calls[0].args.slice(3),[false,false]);
 assert.equal(result(events,paths),file);
 assert.deepEqual(global,{});
 assert.throws(()=>parse('bad|ready\n',nonce),/MISMATCH/);
 assert.throws(()=>result([...events,...events],paths));
});
test('no submission on busy queue, nonempty destination or missing process proof, no false success from exporter events',()=>{
 for(const opts of [{busy:true},{busyDir:true},{missing:true},{lateBusy:true},{badSource:true},{badPath:true}])assert.equal(mock(opts).calls.length,0);
 const noWrapper=mock({noWrapper:true});
 assert.equal(noWrapper.calls.length,1);
 assert.equal(noWrapper.events.at(-1).fields[1],'AME_NO_WRAPPER');
 for(const opts of [{foreign:'C:/other.mp4'},{error:true},{status:'Stopped!'},{status:'Failed!'}]){
  assert.throws(()=>result(mock(opts).events,paths));
 }
});
test('reject different visible markers, truncated frames and silent audio',()=>{
 const frames=Buffer.alloc(32*18*30),samples=Buffer.alloc(48000*2);
 for(let f=0;f<30;f++)for(let i=0;i<32;i++)frames[32*18*f+32+i]=marker(nonce)[i]==='1'?255:0;
 for(let i=0;i<48000;i++)samples.writeInt16LE(Math.round(1500*Math.sin(i*720*2*Math.PI/48000)),i*2);
 assert.equal(decoded(frames,samples,nonce).frames,30);
 assert.throws(()=>decoded(frames,samples,'0'.repeat(32)),/MARKER/);
 assert.throws(()=>decoded(frames.subarray(1),samples,nonce),/FRAME_COUNT/);
 assert.throws(()=>decoded(frames,samples.fill(0),nonce),/AUDIO_TONE/);
});

test('the isolated export uses the pinned preset on a discovered volume',()=>{
 const rows=[{app:'me',eligible:true,path:'D:/Adobe Apps/Encoder/Adobe Media Encoder.exe'},
  {app:'pr',eligible:true,path:'E:/Adobe Apps/Premiere/Adobe Premiere Pro.exe'}];
 const selected=fixturePreset(rows,({presetPath,presetSha256})=>{
  if(presetPath.startsWith('D:'))throw Error('MISSING');
  return presetSha256;
 });
 assert.equal(selected.replaceAll('\\','/'),'E:/Adobe Apps/Premiere/MediaIO/systempresets/4E49434B_48323634/00 - Match Source - High bitrate.epr');
 assert.throws(()=>fixturePreset(rows,()=> 'changed'),/VERIFIED_MATCH_SOURCE_PRESET_REQUIRED/);
 assert.throws(()=>fixturePreset([{...rows[0],eligible:false}],p=>p.presetSha256),/VERIFIED_MATCH_SOURCE_PRESET_REQUIRED/);
});
