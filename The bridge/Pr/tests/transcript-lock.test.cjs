'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {transcript}=require('../uxp/advanced.js');
function fixture(has=false){
 let locked=false,tx=0,reads=0;
 const doc={segments:[{words:[{text:'Fixture',start:1,duration:.5}]}]};
 const item={getProjectItem:()=>{reads++;return {id:'m'};}};
 const api={ClipProjectItem:{cast:x=>x},Transcript:{
  hasTranscript:()=>has,exportToJSON:()=>JSON.stringify(doc),
  importFromJSON:data=>{assert.equal(locked,true);return JSON.parse(data);},
  createImportTextSegmentsAction:(x,s)=>{assert.equal(locked,true);assert.deepEqual(x,doc);assert.equal(s.id,'m');return ()=>{has=true;};}}};
 const project={lockedAccess(fn){locked=true;try{fn();}finally{locked=false;}},
  executeTransaction(fn){tx++;fn({addAction:action=>action()});return true;}};
 return {inspect:()=>transcript(api,item,{},project,false),write:guard=>transcript(api,item,{replaceTranscript:true},project,true,guard,doc),
  stats:()=>({tx,reads})};
}
test('parse and enqueue transcript synchronously inside the same locked transaction before fresh readback',async()=>{
 const f=fixture(),guard=await f.inspect(),result=await f.write(guard);
 assert.equal(result.hasTranscript,true);assert.equal(result.words[0].text,'Fixture');
 assert.equal(f.stats().tx,1);assert.ok(f.stats().reads>=5);
});
test('a missing round-trip proof cannot overwrite an existing source transcript',async()=>{
 const f=fixture(true),guard=await f.inspect();
 await assert.rejects(f.write(guard),/REPLACEMENT_PROOF_UNAVAILABLE/);
 assert.equal(f.stats().tx,0);
});
