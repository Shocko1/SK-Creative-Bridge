'use strict';
// Generated method table, evaluated once in the caller's Node process.
const {invoke}=require('./bridge-client.cjs');
const {schemas}=require('./schemas/catalog.cjs');
const {bindings}=require('./schemas/metadata.cjs').index(schemas);
function api(call=invoke){
 const methods=Object.create(null);
 for(const [name,action] of Object.entries(bindings)){
  methods[name]=(input={},options={})=>{
   if(['action','input','steps','planFile','planSha256'].some(k=>Object.hasOwn(options,k)))
    throw Error('AMBIGUOUS_ACTION');
   return call('execute',{...options,action,input});
  };
 }
 return Object.freeze({methods:Object.freeze(methods),
   state:(p={})=>call('state',p),help:(p={})=>call('help',p),
   capabilities:(p={})=>call('help',{...p,capabilities:true}),
   execute:plan=>call('execute',plan,true),operations:p=>call('operations',p)});
}
module.exports={...api(),api};
