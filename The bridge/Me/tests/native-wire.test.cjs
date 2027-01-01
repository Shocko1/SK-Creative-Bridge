'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm');
const fs=require('node:fs'),path=require('node:path');
function rig(formats,outputs,fail){
 const sent=[],events={};
 function File(){this.exists=true}
 const front={addEventListener(){},removeEventListener(){},addDLToBatch(...args){
  sent.push(args);
  if(fail)return null;
  return {getMissingAssets:()=>[],setWorkArea:()=>true,outputFiles:outputs,addEventListener:(k,v)=>events[k]=v};
 }};
 const remote={$:{global:{}},File,Folder:File,app:{getFrontend:()=>front,getExporter:()=>({}),
  getEncoderHost:()=>({getFormatList:()=>formats,getBatchEncoderStatus:()=>'stopped'})}};
 function Talk(){this.send=()=>this.onResult({body:vm.runInNewContext(this.body,remote)})}
 Talk.getSpecifier=()=> 'ame-27.0';Talk.isRunning=()=>true;
 const context={BridgeTalk:Talk};
 vm.runInNewContext(fs.readFileSync(path.resolve(__dirname,'../premiere.jsx'),'utf8'),context);
 const run=p=>context.MeBridgePremiere.execute(p);
 const session=run({action:'encoder-status'});
 const op={action:'composition-submit',guid:'1'.repeat(32),format:'HEVC (H.265)',extension:'.mp4',sourcePath:'nested.aep',
  presetPath:'approved.epr',directory:'stage',monitorId:'b'.repeat(40),encoderSession:session.sessionId};
 return {sent,events,op,run};
}
test('HEVC uses the installed short name or a pinned preset exactly once even on a null wrapper',()=>{
 for(const [formats,arg] of [[['HEVC'],'HEVC'],[['H.265'],'H.265'],[['HEVC (H.265)'],''],[[],'']]){
  const {run,op,sent}=rig(formats,[],true);
  const fail=run(op);
  assert.equal(fail.phase,'failed');assert.equal(fail.message,'NO_WRAPPER');
  assert.equal(fail.direct.formatMode,arg||'preset');
  run(op);assert.equal(sent.length,1);
  assert.equal(sent[0][1],arg);assert.equal(sent[0][2],op.presetPath);
 }
});
test('BridgeTalk round trips both escaped MXF paths with a bounded list',()=>{
 const paths=['C:/trial/x y%3A.mxf.xmp','C:/trial/x y%3A.mxf'];
 const {run,op,events}=rig([],paths,false);
 const result=run({...op,format:'MXF OP1a',extension:'.mxf'});
 events.onEncodeFinished({result:'Done!'});
 const end=run({...op,action:'media-status'});
 assert.equal(result.phase,'queued');assert.equal(end.phase,'completed');
 assert.equal(end.outputCount,2);assert.deepEqual(Array.from(end.outputPaths),paths);
 paths.push('C:/other');const tooMany=run({...op,action:'media-status'});
 assert.equal(tooMany.outputCount,3);assert.equal(tooMany.outputPaths,undefined);
});
