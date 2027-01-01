'use strict';
const {Server}=require('@modelcontextprotocol/sdk/server/index.js');
const {StdioServerTransport}=require('@modelcontextprotocol/sdk/server/stdio.js');
const {ListToolsRequestSchema,CallToolRequestSchema}=require('@modelcontextprotocol/sdk/types.js');
const tools=require('../shared/schemas/tools.cjs');
const {invoke}=require('../shared/bridge-client.cjs');
const server=new Server({name:'sk',version:require('./package.json').version},{capabilities:{tools:{}}});
server.setRequestHandler(ListToolsRequestSchema,async()=>({tools}));
server.setRequestHandler(CallToolRequestSchema,async({params})=>{
  const found=tools.find(tool=>tool.name===params.name);
  let output=found?await invoke(found.name.slice(6),params.arguments||{}):{status:'error',code:'UNKNOWN_TOOL'};
  let text=JSON.stringify(output);
  if(Buffer.byteLength(text)>192*1024){
    text=JSON.stringify({status:output.status,operationId:output.operationId,count:output.count,
      warning:'DETAIL_TOO_LARGE',hint:'Use a smaller page or local CLI details.'});
  }
  return {isError:['error','uncertain','partial','interrupted','failed'].includes(output.status),content:[{type:'text',text}]};
});
server.connect(new StdioServerTransport()).catch(()=>{console.error('SK_STARTUP_FAILED');process.exitCode=1});
