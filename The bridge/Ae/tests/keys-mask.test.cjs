'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs'),path=require('node:path');
const source=fs.readFileSync(path.resolve(__dirname,'../host/keyframes.jsx'),'utf8');
for(const type of ['SHAPE','TwoD_SPATIAL','ThreeD_SPATIAL','TwoD']){
 test('readKeys queries vector tangents only on compatible values — '+type,()=>{
  let spatialCalls=0;
  const p={numKeys:1,isSpatial:true,keyTime:()=>1,keyValue:()=>type,keyInInterpolationType:()=>0,keyOutInterpolationType:()=>0,
   keyInSpatialTangent:()=>{spatialCalls++;return [0,0]},keyOutSpatialTangent:()=>[0,0],keySpatialAutoBezier:()=>true,
   keySpatialContinuous:()=>false,keyRoving:()=>false};
  const api={actions:{},valueKind:()=>type,serialize:(_,v)=>v,resolve:()=>p,kind:()=>'PROPERTY'};
  vm.runInNewContext(source,{$:{global:{SK_AE:api}}});
  const result=api.actions.readKeys({input:{limit:10,offset:0},encode:JSON.stringify});
  assert.equal(result.keys[0].value,type);assert.equal(spatialCalls,type.endsWith('_SPATIAL')?1:0);
 });
}
