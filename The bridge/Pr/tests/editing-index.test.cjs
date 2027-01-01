'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs'),path=require('node:path');
const bridge=process.env.SK_TEST_BRIDGE||path.resolve(__dirname,'..');
test('parameter edit lookup reuses one native scan, and explicit action reset sees changed membership',()=>{
 let reads=0;const items=[{nodeId:'a'},{nodeId:'b'}],clips=new Proxy({},{get(_,k){if(k==='numItems')return items.length;reads++;return items[Number(k)];}}),s={videoTracks:{numTracks:1,0:{clips}},audioTracks:{numTracks:0}};
 const ctx={PrBridgeJSON:JSON};vm.runInNewContext(fs.readFileSync(path.join(bridge,'host/editing.jsx'),'utf8'),ctx);const e=ctx.PrBridgeEditing;e._useLookupCache=true;
 assert.equal(e.find(s,'a').clip.nodeId,'a');assert.equal(e.find(s,'b').clip.nodeId,'b');assert.equal(reads,2);
 items.shift();e._lookupCache=null;assert.throws(()=>e.find(s,'a'),/CLIP_NOT_FOUND/);assert.equal(e.find(s,'b').clip.nodeId,'b');
 e._useLookupCache=false;items.push({nodeId:'c'});assert.equal(e.find(s,'c').clip.nodeId,'c');
});
test('dispatch clears native lookup between actions and enables it only for parameter operations',()=>{
 const e={_lookupCache:{old:true},parameters:()=>({cache:e._lookupCache,enabled:e._useLookupCache})},ctx={PrBridgeJSON:JSON,PrBridgeEditing:e};vm.runInNewContext(fs.readFileSync(path.join(bridge,'host/bridge.jsx'),'utf8'),ctx);
 assert.deepEqual(JSON.parse(ctx.PrBridgeHost.dispatch('parameters','{}')),{cache:null,enabled:true});
 e._lookupCache={old:true};ctx.PrBridgeHost.preflight=()=>({cache:e._lookupCache,enabled:e._useLookupCache});
 assert.deepEqual(JSON.parse(ctx.PrBridgeHost.dispatch('preflight','{}')),{cache:null,enabled:false});
});
