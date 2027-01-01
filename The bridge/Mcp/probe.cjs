'use strict';
// A fresh, independent handshake. This proves the local server, never the current chat's tool access.
const path=require('node:path');
const {Client}=require('@modelcontextprotocol/sdk/client/index.js');
const {StdioClientTransport}=require('@modelcontextprotocol/sdk/client/stdio.js');
async function probe(app){
 const sdk=new Client({name:'SK-connection-check',version:require('./package.json').version});
 const env=Object.fromEntries(['SystemRoot','APPDATA','LOCALAPPDATA','USERPROFILE','TEMP','TMP','Path','ProgramFiles','windir','ComSpec'].filter(k=>process.env[k]).map(k=>[k,process.env[k]]));
 const transport=new StdioClientTransport({command:process.execPath,args:[path.join(__dirname,'server.cjs')],env,stderr:'pipe'});
 try{
  await sdk.connect(transport);
  const tools=(await sdk.listTools()).tools,names=tools.map(t=>t.name).sort();
  if(names.join(',')!=='adobe_execute,adobe_help,adobe_operations,adobe_state')throw Error('UNEXPECTED_MCP_TOOLS');
  const reply=await sdk.callTool({name:'adobe_help',arguments:{app:'pr',topic:'markers'}});
  const v=JSON.parse(reply.content[0].text);
  if(reply.isError||!v.actions?.includes('pr.markers.findOne'))throw Error('SERVER_PROBE_FAILED');
  const result={status:'success',transport:'stdio',server:'sk',version:v.version,catalog:v.catalog,tools:names,activeChatVerified:false};
  if(app){
   const answer=await sdk.callTool({name:'adobe_state',arguments:{app}});
   const state=JSON.parse(answer.content[0].text);
   if(answer.isError||state.client?.version!==v.version||state.client.catalog!==v.catalog||state.client.reconnect)throw Error('MCP_CLIENT_MISMATCH');
   result.hosts=state.hosts?.map(({app,connected,code,readiness})=>({app,connected,readiness,code}));
  }
  return result;
 }finally{await sdk.close()}
}
if(require.main===module)probe(process.argv[2]).then(r=>console.log(JSON.stringify(r))).catch(e=>{
 console.log(JSON.stringify({status:'error',code:/^[A-Z_]+$/.test(e.message)?e.message:'MCP_HANDSHAKE_FAILED'}));
 process.exitCode=1;
});
module.exports={probe};
