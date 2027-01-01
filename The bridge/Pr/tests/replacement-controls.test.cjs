'use strict';
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {test}=require('node:test'),assert=require('node:assert/strict');
function rig(){
 const env=vm.createContext({});for(const file of ['tracks','timeline-items']){
  vm.runInContext(fs.readFileSync(path.join(__dirname,'../host',file+'.jsx'),'utf8'),env);
 }
 const api=env.PrBridgeTimelineItems;
 const comp={matchName:'AE.ADBE Opacity',properties:[{name:'Opacity',value:35},{name:'Blend',value:22},{name:'Other',value:0}]};
 const source={components:[comp]},actual=[100,18,0],writes=[];
 const properties=comp.properties.map((p,k)=>({displayName:p.name,isTimeVarying:()=>false,
  getValue:()=>actual[k],setValue:v=>{writes.push(k);actual[k]=v;}}));
 properties.numItems=properties.length;
 return {api,actual,source,comp,writes,clip:{components:[{matchName:comp.matchName,properties}]}};
}
test('external compositing remains on its own picture and does not touch the matte',()=>{
 const {api,clip,actual,source,writes}=rig();
 api.keepExternalBlend(clip,source);api.keepExternalBlend(clip,source);
 assert.deepEqual(actual,[35,22,0]);assert.deepEqual(writes,[0,1]);
});
test('an opaque component, an animated control or changed output cannot be rewritten as a static blend',()=>{
 for(const type of ['animated','motion','matte','outside','fraction','invalid']){
  const {api,comp}=rig(),entry={value:65};
  if(type==='animated')entry.animated=true;
  if(type==='motion')comp.matchName='AE.ADBE Motion';
  if(type==='outside')entry.value=101;
  if(type==='fraction')entry.value=1.2;
  if(type==='invalid')entry.value=NaN;
  assert.equal(api.canKeepControl(comp,type==='matte'?2:type==='fraction'?1:0,entry),false);
 }
 const {api,clip,source,actual,writes}=rig();
 actual[0]=48;
 assert.throws(()=>api.keepExternalBlend(clip,source),/CONTROLS_CHANGED/);
 assert.equal(writes.length,0);
 actual[0]=100;
 clip.components[0].properties[0].setValue=()=>false;
 assert.throws(()=>api.keepExternalBlend(clip,source),/NOT_RESTORED/);
});
