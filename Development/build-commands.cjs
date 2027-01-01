'use strict';
// Regenerate the editor reference from the executable definitions, without opening Adobe.
const {schemas}=require('../The bridge/shared/schemas/catalog.cjs');
const path=require('node:path'),fs=require('node:fs');
const target=path.resolve(__dirname,'../The bridge/COMMANDS.md');
const groups={pr:'Premiere Pro',ae:'After Effects',me:'Media Encoder',local:'Local processing'};
function render(){
 const list=Object.values(schemas),code=v=>'\x60'+v+'\x60';
 const text=[
  '# SK action index','',
  'Use this reference on demand. Browse one topic with '+code('adobe_help')+' first. For one exact action, its help includes a template, required fields and a live availability check. Use '+code('live: false')+' or '+code('help --offline')+' to suppress that check. An entry here indicates an available contract. Verify host support before editing.','',
  'The [shared catalog](shared/schemas/catalog.cjs) defines '+list.length+' actions behind four MCP tools and the CLI. Each write needs an operationId. A host write also needs the current sessionId, except for startup. Keep target and input separate. A trailing ? means an optional input. Use IDs and revisions returned by the host.','',
  '| Scope | Target |','| --- | --- |',
  '| none | No document target |',
  '| launch | Reuse the running editor or start the requested application. Use strict to refuse a cold start. |',
  '| local | No Adobe session. Use authorized paths. Include the job target for local receipts. |',
  '| project | projectPath plus documentId or revision where applicable |',
  '| tree | projectPath and expectedRevision from the current tree |',
  '| sequence | projectPath and sequenceId. For an AE file transcode use the .aep and AE-COMP- plus its numeric ID. |',
  '| ae | projectPath plus compId, layerId and expectedRevision where applicable |',
 ];
 for(const [app,title] of Object.entries(groups)){
  const defs=list.filter(d=>d.app===app).sort((a,b)=>a.action<b.action?-1:a.action>b.action?1:0);
  text.push('','## '+title+' · '+defs.length,'','| Action | Scope | Access | Input |','| --- | --- | --- | --- |');
  for(const d of defs){
   const s=d.inputSchema,keys=Object.keys(s.properties).map(k=>code(k+(s.required.includes(k)?'':'?')));
   text.push('| '+code(d.action)+' | '+d.scope+' | '+d.access+' | '+(keys.join(' ')||'—')+' |');
  }
 }
 if(list.some(d=>!Object.hasOwn(groups,d.app)))throw Error('Unknown application in action catalog');
 return text.join('\n')+'\n';
}
if(require.main===module){
 const value=render();
 if(process.argv.includes('--check')){
  if(fs.readFileSync(target,'utf8').replace(/\r\n/g,'\n')!==value)throw Error('Update COMMANDS.md with Development/build-commands.cjs');
 }else{
  if(fs.realpathSync.native(target)!==target||fs.lstatSync(target).isSymbolicLink())throw Error('Unexpected command reference location');
  fs.writeFileSync(target,value,'utf8');
 }
 console.log(Object.keys(schemas).length+' action descriptions verified');
}
module.exports={render};
