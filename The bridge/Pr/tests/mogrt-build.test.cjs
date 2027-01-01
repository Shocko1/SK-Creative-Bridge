'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {execute}=require('../src/advanced.cjs');
test('Premiere 27.0 blocks a corrupting text write before preview or dispatch',async()=>{
 for(const hostVersion of ['27.0','27.0.1','27.0.1.7']){
  let calls=0,released=false;
  const host=()=>{calls++;throw Error('no host mutation expected')};
  const result=await execute({lock:()=>()=>{released=true}},host,{call:host,heartbeat:()=>({hostVersion})},{
   action:'preview',target:{projectPath:'fixture.prproj',sequenceId:'1'},
   edit:{mode:'text',nodeId:'001',componentIndex:2,propertyIndex:0,text:'New text'}});
  assert.equal(result.code,'MOGRT_UXP_27_0_UNSAFE_USE_TEMPLATE_CONTROL');
  assert.equal(calls,0);assert.equal(released,true);
 }
});
