'use strict';
// Explicit opt-in, disposable previously verified Premiere fixture only.
// node Development/tests/live-mcp.cjs <fixture directory> <existing temporary output base>
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const dir=path.resolve(__dirname,'../../The bridge'),root=path.dirname(dir);
const {Client}=require('../../The bridge/Mcp/node_modules/@modelcontextprotocol/sdk/dist/cjs/client/index.js');
const {StdioClientTransport}=require('../../The bridge/Mcp/node_modules/@modelcontextprotocol/sdk/dist/cjs/client/stdio.js');
const {request}=require('../../The bridge/shared/transport.cjs'),policy=require('../../The bridge/shared/policy.cjs');
const wait=ms=>new Promise(res=>setTimeout(res,ms));
async function main(){
 const fixture=fs.realpathSync(process.argv[2]),outRoot=fs.realpathSync(process.argv[3]);
 if(!/^premiere-live-[a-zA-Z0-9]+$/.test(path.basename(fixture))||path.dirname(fixture)!==policy.scratch)throw Error('FIXTURE_REQUIRED');
 const log=fs.readFileSync(path.join(fixture,'results.ndjson'),'utf8').trim().split('\n').map(v=>JSON.parse(v));
 assert.equal(log.at(-1).event,'complete');
 const seq=log.find(x=>x.event==='timeline-reopen-verified').sequenceId;
 const projectPath=path.join(fixture,'Fixture.prproj');
 assert.equal(fs.realpathSync(projectPath),projectPath);
 const pre=await request('pr','/project',{action:'status'});
 if(!pre.ok||pre.projectPath||pre.unsavedDocument)throw Error('EXISTING_PROJECT');
 const out=fs.mkdtempSync(path.join(outRoot,'sk-live-export-'));
 const sdk=new Client({name:'sk-fixture',version:'1.0.0'});
 const env=Object.fromEntries(['APPDATA','LOCALAPPDATA','SystemRoot','ProgramFiles','USERPROFILE','TEMP','TMP','Path'].map(k=>[k,process.env[k]]).filter(k=>k[1]));
 const op='fixture-'+Date.now(),failed=[];
 const invoke=async(tool,args)=>{
   const r=await sdk.callTool({name:'adobe_'+tool,arguments:args},undefined,{timeout:125000});
   const response=JSON.parse(r.content[0].text);
   if(r.isError)throw Error(response.code||'SK_REQUEST_FAILED');
   return response;
 };
 await sdk.connect(new StdioClientTransport({command:process.execPath,args:[path.join(dir,'Mcp/server.cjs')],env}));
 let opened=false,accepted=false;
 policy.grant(out,['export']);
 try{
   const s=(await invoke('state',{app:'pr'})).hosts[0];
   assert.ok(s.connected&&s.sessionId);
   const target={sessionId:s.sessionId,projectPath,sequenceId:seq};
   const exec=(action,input,suffix)=>invoke('execute',{operationId:op+'-'+suffix,action,input,target,return:'details'});
   const open=await exec('pr.project.open',{},'open');
   opened=true;
   assert.equal(open.result.activeSequenceId,seq);
   console.log(JSON.stringify({step:'MCP-open',ok:true,uxp:s.uxpReady}));
   const steps=Array.from({length:15},(_,i)=>({id:'read-'+i,action:'pr.timeline.inspect',input:{limit:2}}));
   const plan={operationId:op+'-reads',steps,target};
   const result=await invoke('execute',plan),again=await invoke('execute',plan);
   assert.equal(result.count,15);assert.ok(again.replayed);
   console.log(JSON.stringify({step:'15-read',result:result.count,replayed:again.replayed,operationId:plan.operationId}));
   try{
     const frames=[0,0.4,0.8].map((seconds,i)=>({seconds,outputPath:path.join(fixture,op+'-'+i+'.png')}));
     const png=await exec('pr.frames.preview',{frames,width:640,height:360},'frames');
     assert.equal(png.result.receipts.filter(f=>f.decoded).length,3);
     console.log(JSON.stringify({step:'frames',decoded:3}));
   }catch(e){failed.push('frames '+e.message)}
   try{
     const presetPath=path.join(path.dirname(require('../../The bridge/shared/transport.cjs').session('pr').owner.exePath),'MediaIO/systempresets/4E49434B_48323634/00 - Match Source - High bitrate.epr');
     const outputPath=path.join(out,'fixture.mp4');
     const handoff=await exec('pr.export.start',{presetPath,outputPath,range:{kind:'full'},expect:{videoStreams:1}},'export');
     accepted=handoff.status==='pending';
     console.log(JSON.stringify({step:'handoff',status:handoff.status}));
     const {main:cli}=require('../../The bridge/shared/cli.cjs');
     for(let n=0;n<90;n++){
       const r=await cli(['operations','--id',op+'-export','--action','status']);
       if(r.observed?.status==='success'||r.status==='success'){
         accepted=false;assert.ok(fs.statSync(outputPath).size>0);
         console.log(JSON.stringify({step:'CLI-export',verified:r.observed?.verified,outputPath,bytes:fs.statSync(outputPath).size}));break;
       }
       if(r.status==='error'||r.observed?.status==='error'){accepted=false;throw Error(r.code||r.observed.code)}
       await wait(1000);
     }
     if(accepted)throw Error('STILL_RUNNING');
   }catch(e){failed.push('export '+e.message)}
 }finally{
   try{
    if(opened&&!accepted){
     const p=await request('pr','/project',{action:'status'});
     if(p.projectPath===projectPath&&p.dirty!==true){
       const close=await request('pr','/project',{action:'close',projectPath,documentId:p.documentId});
       console.log(JSON.stringify({step:'close',closed:close.closed,code:close.code}));
     }
    }
   }finally{policy.grant(out,[],true);await sdk.close()}
 }
 if(failed.length)throw Error(failed.join('; '));
}
main().catch(e=>{console.error(e.message);process.exitCode=1});
