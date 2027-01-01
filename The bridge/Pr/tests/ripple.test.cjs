'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {Store} = require('../src/store.cjs');
const {execute} = require('../src/ripple.cjs');
const {ripple} = require('../uxp/ripple.js');

const target = {projectPath:'F:/fixture.prproj',sequenceId:'selected'};
const prepared = {
  ok:true, start:0, end:1, seconds:1, selected:[{nodeId:'old-v'},{nodeId:'old-a'}],
  shifted:['next-v','next-a'], nativeItems:[{type:'video'},{type:'audio'}],
};

function testBridge(t, verify=true) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'sk-ripple-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const calls=[];
  const host=async (action,p)=>{
    calls.push(action);
    if(action==='ripplePrepare') return prepared;
    if(action==='rippleVerify') return verify ? {ok:true, removedCount:2, shiftedCount:2}:{ok:false,code:'RIPPLE_RESULT_MISMATCH'};
    assert.equal(action,'save');
    return {ok:true};
  };
  const transport={call:async(action,p)=>{
    assert.equal(action,'ripple-delete');
    calls.push(p.preview?'uxpPreview':'uxpApply');
    return p.preview?{available:true}:{committed:true};
  }};
  const request={target,nodeIds:['old-v','old-a'],action:'preview-ripple-delete'};
  return {calls,request,run:p=>execute(new Store(dir),host,transport,p)};
}

test('ripple previews, verifies the whole result, saves once and replays without applying again',async t=>{
  const {run,request,calls}=testBridge(t);
  const preview=await run(request);
  assert.deepEqual(preview.shifted,['next-v','next-a']);
  const operation={...request,action:'ripple-delete',previewRevision:preview.previewRevision,operationId:'linked'};
  assert.equal((await run({...operation,previewRevision:'0'.repeat(64)})).code,'STALE_RIPPLE_PREVIEW');
  assert.equal((await run(operation)).verified,true);
  assert.equal((await run(operation)).replayed,true);
  assert.equal(calls.filter(action=>action==='uxpApply').length,1);
  assert.equal(calls.filter(action=>action==='save').length,1);
});

test('a geometry mismatch leaves an interrupted ripple for recovery without save or retry',async t=>{
  const {run,request,calls}=testBridge(t,false);
  const preview=await run(request);
  const operation={...request,action:'ripple-delete',previewRevision:preview.previewRevision,operationId:'linked'};
  assert.equal((await run(operation)).code,'RIPPLE_RESULT_MISMATCH');
  assert.equal((await run(operation)).code,'RECOVERY_REQUIRED');
  assert.equal(calls.filter(action=>action==='uxpApply').length,1);
  assert.ok(!calls.includes('save'));
});

test('the worker targets both nominated audio and video through one native transaction and refuses captions',async ()=>{
  const asset={getMediaFilePath:()=> 'F:/input.mp4'};
  const sample={getStartTime:()=>({ticks:'0'}),getEndTime:()=>({ticks:'20'}),getInPoint:()=>({ticks:'0'}),getOutPoint:()=>({ticks:'20'}),getProjectItem:()=>asset};
  const video={...sample},audio={...sample};
  const picked=[];
  const sequence={guid:'{selected}',getCaptionTrackCount:()=>0,
    getVideoTrack:()=>({getTrackItems:()=>[video]}),getAudioTrack:()=>({getTrackItems:()=>[audio]})};
  const compoundAction={};
  const project={path:'F:\\fixture.prproj',getActiveSequence:()=>sequence,lockedAccess:callback=>callback(),
    executeTransaction(callback){callback({addAction:action=>assert.equal(action,compoundAction)});return true;}};
  const api={Project:{getActiveProject:()=>project},ClipProjectItem:{cast:v=>v},Constants:{TrackItemType:{CLIP:1},MediaType:{VIDEO:'video'}},
    SequenceEditor:{getEditor:()=>({createRemoveItemsAction(selection,rip,media,overlap){
      assert.deepEqual(picked,[video,audio]);
      assert.deepEqual([rip,media,overlap],[true,'video',false]);
      return compoundAction;
    }})},TrackItemSelection:{createEmptySelection:callback=>callback({addItem:(item,skip)=>{assert.equal(skip,false);picked.push(item);return true;}})}};
  const item={track:0,index:0,sourcePath:'F:/input.mp4',ticks:['0','20','0','20']};
  assert.equal((await ripple(api,{target,items:[{...item,type:'video'},{...item,type:'audio'}]})).committed,true);
  sequence.getCaptionTrackCount=()=>1;
  await assert.rejects(ripple(api,{target,preview:true}),/RIPPLE_CAPTIONS_UNSUPPORTED/);
});
