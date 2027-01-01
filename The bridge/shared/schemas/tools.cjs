'use strict';
const {MAX_STEPS}=require('../plans.cjs');
const str={type:'string',minLength:1}, obj={type:'object'}, app={enum:['pr','ae','me','all','local']},
  paging={offset:{type:'integer',minimum:0},limit:{type:'integer',minimum:1,maximum:100}},
  id={type:'string',pattern:'^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,99}$'};
function tool(name,description,properties,required=[]){
  return {name:'adobe_'+name,description,inputSchema:{type:'object',properties,required,additionalProperties:false},
    annotations:{readOnlyHint:!['execute','operations'].includes(name),openWorldHint:false}};
}
const step={type:'object',properties:{id,action:str,input:obj},required:['id','action'],additionalProperties:false};
const tools=[
  tool('state','Read current SK connections, active targets and pending work. Never launches an editor.',{app,doctor:{type:'boolean'}}),
  tool('help','Browse actions, check one schema, or request paged live capability flags with capabilities=true.',{app,topic:str,action:str,live:{type:'boolean'},capabilities:{type:'boolean'},...paging}),
  tool('execute','Apply one registered action or a bounded plan. Bind writes to a current session, project scope and unique operationId. Preview never edits. attachedOnly defers window changes. Use resumeWithWindows only for an authorized, confirmed unsent deferral.',
    {schemaVersion:{const:2},operationId:id,action:str,input:obj,target:{type:'object',additionalProperties:false,properties:{
      sessionId:str,projectPath:str,projectId:str,documentId:str,documentInstance:{type:'string',minLength:1,maxLength:255},sequenceId:str,expectedRevision:{anyOf:[str,{type:'integer'}]},compId:{type:'integer'},layerId:{type:'integer'}}},
     steps:{type:'array',minItems:1,maxItems:MAX_STEPS,items:step},phase:{enum:['preview','apply']},return:{enum:['summary','details']},
     captureHistory:{const:true},attachedOnly:{const:true},resume:{const:true},resumeWithWindows:{const:true},stopOnError:{const:true},planFile:str,planSha256:{type:'string',pattern:'^[a-fA-F0-9]{64}$'}}),
  tool('operations','Inspect receipts or reconcile a dispatch. Undo/redo for captured history preview a separate file. Supply its plan as confirm only to authorize creation. The live project is untouched.',
    {app,projectPath:str,action:{enum:['list','status','wait','audit-applying','reconcile','undo','redo','checkpoint-restore']},confirm:{type:'string',pattern:'^[a-f0-9]{64}$'},id,phase:{enum:['preview','apply']},waitMs:{type:'integer',minimum:0,maximum:30000},...paging})
];
module.exports=tools;
if(require.main===module){
  const fs=require('node:fs'),path=require('node:path');
  const dest=path.join(__dirname,'../../Mcp/schemas');
  fs.mkdirSync(dest,{recursive:true});
  for(const tool of tools)fs.writeFileSync(path.join(dest,tool.name+'.json'),JSON.stringify(tool,null,2)+'\n');
  const {schemas}=require('./catalog.cjs');
  const {routes,bindings}=require('./metadata.cjs').index(schemas);
  fs.writeFileSync(path.join(dest,'catalog.json'),JSON.stringify(schemas,null,2)+'\n');
  fs.writeFileSync(path.join(dest,'bindings.json'),JSON.stringify(bindings,null,2)+'\n');
  fs.writeFileSync(path.join(__dirname,'../legacy-routes.json'),JSON.stringify(routes,null,2)+'\n');
}
