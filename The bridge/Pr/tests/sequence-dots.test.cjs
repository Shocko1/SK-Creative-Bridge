'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs'),path=require('node:path');
function seed({fail=false}={}){
 const source=fs.readFileSync(path.resolve(__dirname,'../host/project.jsx'),'utf8');
 const scope={PrBridgeBase:{_findProjectItemByPath:()=>({})}};
 vm.runInNewContext(source,scope);
 const sequences=[{sequenceID:'existing',name:'Timing 29'}];
 sequences.numSequences=1;
 const project={sequences,createNewSequenceFromClips(name){
  const item={nodeId:2,name:name.replace(/\.[^.]*$/,'')};
  const seq={sequenceID:'new-'+sequences.length,projectItem:item,get name(){return fail?'mismatch':item.name},
   videoTracks:{numTracks:0},audioTracks:{numTracks:0}};
  sequences.push(seq);sequences.numSequences++;return seq;
 }};
 const api=scope.PrBridgeProject;
 Object.assign(api,{target:()=>project,bin:()=>({}),binRows:()=>[{id:'2'}],
  sequenceDescription:s=>({clipCount:0,name:s.name,itemId:String(s.projectItem.nodeId),sequenceId:s.sequenceID})});
 return {sequences,create:name=>api.emptySequence({name,sourcePath:'test.mov'})};
}
test('a fractional sequence name survives Premiere removing a filename suffix',()=>{
 const host=seed();
 for(const name of ['Timing 29.97','Cut 1.2.3','Timing 60'])assert.equal(host.create(name).sequence.name,name);
 assert.equal(host.sequences[0].name,'Timing 29');
 assert.throws(()=>host.create('Timing 29.97'),/SEQUENCE_NAME_EXISTS/);
 assert.equal(host.sequences.length,4);
});
test('a different new sequence is never renamed or trimmed',()=>{
 const h=seed({fail:true});
 assert.throws(()=>h.create('Timing 59.94'),/SEQUENCE_CREATE_NOT_VERIFIED/);
 assert.equal(h.sequences[0].name,'Timing 29');
});
