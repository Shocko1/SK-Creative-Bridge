'use strict';
// Read-only check. Does not start an Adobe process, open a document, create an
// operation, or write a report. Run one installed copy after a host refresh.
// node Development/tests/live-hybrid-surface.cjs --run [pr|ae|me|all]
const assert=require('node:assert/strict'),path=require('node:path'),fs=require('node:fs');
const {execFileSync}=require('node:child_process');
const root=path.resolve(__dirname,'../..'),base=path.join(root,'The bridge');
const {Client}=require(path.join(base,'Mcp/node_modules/@modelcontextprotocol/sdk/dist/cjs/client/index.js'));
const {StdioClientTransport}=require(path.join(base,'Mcp/node_modules/@modelcontextprotocol/sdk/dist/cjs/client/stdio.js'));
const client=new Client({name:'sk-read-only-surface',version:'1.0.0'},{capabilities:{}});
const transport=require('../../The bridge/shared/transport.cjs');
function cli(verb,args){
 return JSON.parse(execFileSync(process.execPath,[path.join(base,'shared/cli.cjs'),verb,'--stdin'],
  {input:JSON.stringify(args),encoding:'utf8',windowsHide:true,timeout:60000}));
}
async function mcp(verb,args){
 const result=await client.callTool({name:'adobe_'+verb,arguments:args});
 assert.equal(result.isError,false);
 return JSON.parse(result.content[0].text);
}
async function main(){
 const [flag,app='all']=process.argv.slice(2);
 if(flag!=='--run'||!['pr','ae','me','all'].includes(app))throw Error('EXPLICIT_RUN_REQUIRED');
 assert.equal(fs.realpathSync.native(root),root);
 await client.connect(new StdioClientTransport({command:process.execPath,args:[path.join(base,'Mcp/server.cjs')],stderr:'ignore'}));
 const names=(await client.listTools()).tools.map(t=>t.name);
 assert.deepEqual(names,['adobe_state','adobe_help','adobe_execute','adobe_operations']);
 const state=await mcp('state',{app}),local=cli('state',{app});
 assert.deepEqual(state.client,local.client);
 assert.equal(state.client.version,require('../../The bridge/Mcp/package.json').version);
 assert.ok(!state.client.reconnect);
 const rows=[];
 for(const host of state.hosts){
  const current=local.hosts.find(x=>x.app===host.app);
  assert.equal(host.connected,current.connected);
  assert.equal(host.sessionId,current.sessionId);
  if(host.app==='pr'&&host.openProjects)assert.deepEqual(current.openProjects,host.openProjects);
  const args={app:host.app,capabilities:true,limit:3};
  const [fromMcp,fromCli]=[await mcp('help',args),cli('help',args)];
  assert.deepEqual(fromMcp,fromCli);
  assert.equal(fromMcp.actions.length,3);
  assert.equal(fromMcp.catalog,state.client.catalog);
  const step={app:host.app,connected:host.connected,build:host.editorBuild||host.appVersion,
   projects:host.openProjects?.length,actions:fromMcp.total,native:'not-connected'};
  if(host.connected&&host.readiness!=='busy'){
   const native=await transport.request(host.app,'/capabilities',{catalog:true,app:host.app,limit:3},host.sessionId,30000);
   assert.equal(native.catalog,fromMcp.catalog);
   assert.equal(native.total,fromMcp.total);
   assert.deepEqual(native.actions.map(r=>r.action),fromMcp.actions.map(r=>r.action));
   assert.ok(native.actions.every(r=>Object.hasOwn(r,'currentBlockReason')&&Object.hasOwn(r,'lastVerifiedAt')));
   step.native='verified';
  }
  rows.push(step);
 }
 console.log(JSON.stringify({status:'success',client:state.client,tools:names.length,rows}));
}
main().catch(e=>{console.error('SURFACE_CHECK_FAILED',e.code||e.name,String(e.stack||'').split('\n').find(l=>l.includes('live-hybrid-surface.cjs')));process.exitCode=1;})
 .finally(async()=>{transport.close();await client.close();});
