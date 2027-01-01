'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),vm=require('vm'),fs=require('fs'),path=require('path');
function host(){let id=0,saves=0;const collection=a=>Object.assign(a,{get numItems(){return this.length;}}); // length getters assigned below
 function arr(a,key){Object.defineProperty(a,key,{get(){return this.length;}});return a;}
 const source={type:1,getMediaPath:()=> 'F:\\source.mp4',getInPoint:()=>({seconds:0}),getOutPoint:()=>({seconds:100}),setInPoint(v){this.i=v;},setOutPoint(v){this.o=v;},getAudioChannelMapping:{setMappingForChannel:()=>true},setAudioChannelMapping:()=>true};
 function clip(start,end,track,audio){let level=.177827941;const prop={displayName:'Level',getValue:()=>level,setValue(v){level=v;},isTimeVarying:()=>false};const c={nodeId:'n'+(++id),projectItem:source,start:{seconds:start},end:{seconds:end},inPoint:{seconds:source.i||0},outPoint:{seconds:source.o||end-start},disabled:false,components:arr(audio?[{matchName:'ADBE Volume',displayName:'Volume',properties:arr([prop],'numItems')}]:[],'numItems'),remove(){const at=track.clips.indexOf(c);track.clips.splice(at,1);return true;}};return c;}
 const video=arr([{clips:arr([],'numItems')}],'numTracks'),audio=arr(Array.from({length:6},()=>({clips:arr([],'numItems'),setMute(){throw Error('Must not change track mute');}})),'numTracks');
 const marks=[],seq={sequenceID:'seq',timebase:4233600000,videoTracks:video,audioTracks:audio,markers:{getFirstMarker:()=>marks[0]||null,getNextMarker:m=>marks[marks.indexOf(m)+1]||null,createMarker(t){const m={start:{seconds:t}};marks.push(m);return m;}},overwriteClip(item,time){const a=time.seconds,b=a+item.o-item.i;video[0].clips.push(clip(a,b,video[0],false));for(const t of audio)t.clips.push(clip(a,b,t,true));const group=[...video,...audio].map(t=>t.clips[t.clips.length-1]);for(const c of group)c.getLinkedItems=()=>arr(group.filter(x=>x!==c),'numItems');return true;}};
 const context={JSON,Math,isFinite,Number,String,Error,File:function(){this.exists=true;},Time:function(){this.seconds=0;},app:{project:{path:'F:\\project.prproj',activeSequence:seq,rootItem:{children:arr([source],'numItems')},save(){saves++;}}}};
 vm.createContext(context);for(const f of ['base.jsx','bridge.jsx','keyframes.jsx','editing.jsx','geometry.jsx','preview.jsx','tracks.jsx','timeline-items.jsx'])vm.runInContext(fs.readFileSync(path.join(__dirname,'..','host',f),'utf8'),context);
 const call=(action,p)=>JSON.parse(context.PrBridgeHost.dispatch(action,JSON.stringify(p)));
 const p={target:{projectPath:'F:\\project.prproj',sequenceId:'seq'},destination:{kind:'seconds',seconds:10},clips:[{sourcePath:'F:\\source.mp4',in:2,out:7}]};return {call,p,video,audio,marks,seq,source,clip,context};
}
test('host insertion preserves six audio streams, no forced gain/mute/markers; source in/out restored',()=>{const h=host(),prepared=h.call('preflight',h.p);assert(prepared.ok);const v=h.call('insert',{...h.p,prepared,index:0});assert(v.ok,JSON.stringify(v));assert.equal(v.receipt.items.length,7);assert.equal(h.marks.length,0);assert(h.audio.every(t=>!t.clips[0].disabled));assert.equal(h.source.i,0);assert.equal(h.source.o,100);assert(h.call('verify',{target:h.p.target,receipts:[v.receipt]}).ok);});
test('moved group fails strict receipt verification until reconciled',()=>{const h=host(),prepared=h.call('preflight',h.p),v=h.call('insert',{...h.p,prepared,index:0});for(const t of [...h.video,...h.audio])for(const c of t.clips){c.start.seconds+=30;c.end.seconds+=30;}assert.equal(h.call('verify',{target:h.p.target,receipts:[v.receipt]}).failures[0].code,'CLIP_TIMING_DRIFTED_TICKS');h.audio[0].clips[0].start.seconds++;assert(!h.call('verify',{target:h.p.target,receipts:[v.receipt]}).ok);});
test('occupied destination and wrong project rejected before insertion',()=>{const h=host();h.video[0].clips.push(h.clip(11,12,h.video[0],false));assert(!h.call('preflight',h.p).ok);h.p.target.projectPath='F:\\wrong.prproj';assert(!h.call('preflight',h.p).ok);assert.equal(h.video[0].clips.length,1);});
test('duplicate marker names fail instead of selecting arbitrary marker',()=>{const h=host();h.marks.push({name:'Start',start:{seconds:10}},{name:'Start',start:{seconds:20}});h.p.destination={kind:'marker',name:'Start'};assert.equal(h.call('preflight',h.p).code,'MARKER_NOT_UNIQUE');});
test('explicit gain, mute, remove are limited to new audio clips',()=>{const h=host();h.p.markers=true;h.p.audio={trackCount:6,tracks:[{index:0,gainDb:-10},{index:1,mute:true},{index:5,remove:true}]};const prepared=h.call('preflight',h.p),v=h.call('insert',{...h.p,prepared,index:0});assert(v.ok,JSON.stringify(v));assert.equal(h.audio[5].clips.length,0);assert.equal(h.audio[1].clips[0].disabled,true);assert.equal(h.marks.length,1);assert(Math.abs(v.receipt.items.find(i=>i.type==='audio'&&i.track===0).gain-.0562341325)<.000001);assert(h.call('verify',{target:h.p.target,receipts:[v.receipt]}).ok);});
test('host auto-expansion is allowed; inserted streams are still verified',()=>{const h=host();h.audio.splice(4);h.p.sourceInfo={'F:\\source.mp4':{audioTracks:6}};const overwrite=h.seq.overwriteClip;h.seq.overwriteClip=function(item,time){while(h.audio.length<6){const clips=[];Object.defineProperty(clips,'numItems',{get(){return this.length;}});h.audio.push({clips});}return overwrite(item,time);};const prepared=h.call('preflight',h.p);assert(prepared.ok,JSON.stringify(prepared));const v=h.call('insert',{...h.p,prepared,index:0});assert(v.ok,JSON.stringify(v));assert.equal(v.receipt.items.filter(i=>i.type==='audio').length,6);});
test('audio removal must not silently remove linked video',()=>{const h=host();h.p.audio={trackCount:6,tracks:[{index:5,remove:true}]};const overwrite=h.seq.overwriteClip;h.seq.overwriteClip=function(item,time){overwrite(item,time);h.audio[5].clips[0].remove=function(){h.audio[5].clips.length=0;h.video[0].clips.length=0;return true;};return true;};const prepared=h.call('preflight',h.p),v=h.call('insert',{...h.p,prepared,index:0});assert.equal(v.ok,false);assert.equal(v.code,'POST_AUDIO_TRACK_MISMATCH');});
test('empty receipt is never accepted as successful clip verification',()=>{const h=host();assert.equal(h.call('verify',{target:h.p.target,receipts:[{items:[]}]}).ok,false);});

test('timing failure carries expected and observed items for local diagnostics',()=>{const h=host();const original=h.seq.overwriteClip;h.seq.overwriteClip=function(item,time){original(item,time);h.video[0].clips[0].end.seconds-=1;return true;};const prepared=h.call('preflight',h.p),v=h.call('insert',{...h.p,prepared,index:0});assert.equal(v.code,'INSERTION_MISMATCH');assert.equal(v.diagnostics.expected.end,15);assert.equal(v.diagnostics.actual[0].end,14);});
test('partial operation with no receipts never claims verified true',()=>{const h=host(),v=h.call('verify',{target:h.p.target,receipts:[]});assert.equal(v.ok,false);assert.equal(v.failures[0].code,'EMPTY_RECEIPTS');});

test('mixed rates quantize source handles on source frames and placement on sequence frames',()=>{const h=host();h.p.sourceInfo={'F:\\source.mp4':{audioTracks:6,fps:24}};h.p.clips[0].in=0.1;h.p.clips[0].out=1.1;const p=h.call('preflight',h.p);assert(p.ok);assert.equal(p.clips[0].inPoint,2/24);assert.equal(p.clips[0].outPoint,26/24);assert.equal(p.clips[0].end,11);const v=h.call('insert',{...h.p,prepared:p,index:0});assert(v.ok,JSON.stringify(v));});
test('fractional frame boundary survives host floor conversion without losing a source frame',()=>{const h=host(),rate=30000/1001;h.p.sourceInfo={'F:\\source.mp4':{audioTracks:6,fps:rate}};h.p.clips[0].in=0;h.p.clips[0].out=1;h.source.setOutPoint=function(v){this.o=Math.floor(v*rate-0.000000000001)/rate;};const prepared=h.call('preflight',h.p),v=h.call('insert',{...h.p,prepared,index:0});assert(v.ok,JSON.stringify(v));assert(Math.abs(v.receipt.items[0].outPoint-30/rate)<0.000001);});

test('batch uses Premiere interpretation over low OBS average and reports observed append end',()=>{
 const h=host();
 h.source.getFootageInterpretation=()=>({frameRate:60});
 h.p.sourceInfo={'F:\\source.mp4':{audioTracks:6,fps:3.06,nominalFps:60,averageFps:3.06}};
 h.p.destination={kind:'append',expectedEnd:4};
 h.video[0].clips.push(h.clip(1,4,h.video[0],false));
 h.p.clips[0].in=0.4;
 h.p.clips[0].out=1.68;
 const prepared=h.call('preflight',h.p);
 assert(prepared.ok,JSON.stringify(prepared));
 assert.equal(prepared.clips[0].sourceFps,60);
 assert.equal(prepared.clips[0].averageFps,3.06);
 const inserted=h.call('insert',{...h.p,prepared,index:0});
 assert(inserted.ok,JSON.stringify(inserted));
 const verified=h.call('verify',{target:h.p.target,receipts:[inserted.receipt],baseline:prepared.baseline});
 assert(verified.ok,JSON.stringify(verified));
 assert.equal(verified.appendEnd,317/60);
 h.video[0].clips[0].start.seconds=2;
 const changed=h.call('verify',{target:h.p.target,receipts:[inserted.receipt],baseline:prepared.baseline});
 assert.equal(changed.failures[0].code,'UNRELATED_TIMELINE_ITEM_CHANGED');
});

test('append rejects stale end including edits made between preparation and insertion',()=>{
 const h=host();
 h.p.destination={kind:'append',expectedEnd:4};
 assert.equal(h.call('preflight',h.p).code,'STALE_APPEND_END');
 h.p.destination.expectedEnd=0;
 const prepared=h.call('preflight',h.p);
 assert(prepared.ok);
 h.video[0].clips.push(h.clip(40,60,h.video[0],false));
 assert.equal(h.call('insert',{...h.p,prepared,index:0}).code,'STALE_APPEND_END');
 assert.equal(h.video[0].clips.length,1);
});

test('audio-only placement corrects importer frame truncation on the new track item',()=>{const h=host(),p={target:h.p.target,kind:'media',sourcePath:'F:\\source.mp4',start:2,duration:1,videoTrack:0,audioTrack:1,media:{video:0,audio:1}};h.seq.overwriteClip=function(item,time,v,a){const c=h.clip(time.seconds,time.seconds+29/30,h.audio[a],true);c.outPoint.seconds=29/30;h.audio[a].clips.push(c);return true;};const prepared=h.call('placePrepare',p),r=h.call('placeApply',{...p,prepared});assert(r.ok,JSON.stringify(r));assert.equal(r.receipt.items[0].end,3);assert.equal(r.receipt.items[0].outPoint,1);assert(h.call('placeVerify',{target:p.target,receipt:r.receipt}).ok);});
test('still-image placement enforces requested duration rather than host default',()=>{const h=host(),p={target:h.p.target,kind:'media',sourcePath:'F:\\source.mp4',start:2,duration:2,videoTrack:0,audioTrack:1,media:{video:1,audio:0,still:true}};h.seq.overwriteClip=function(item,time,v){h.video[v].clips.push(h.clip(time.seconds,time.seconds+5,h.video[v],false));return true;};const prepared=h.call('placePrepare',p),r=h.call('placeApply',{...p,prepared});assert(r.ok,JSON.stringify(r));assert.equal(r.receipt.items[0].end,4);assert.equal(r.receipt.items[0].outPoint,2);});
test('overlay preflight ignores occupied unrelated tracks but blocks its own destination',()=>{const h=host();const clips=[];Object.defineProperty(clips,'numItems',{get(){return this.length;}});h.video.push({clips});h.video[0].clips.push(h.clip(0,10,h.video[0],false));const p={target:h.p.target,kind:'media',sourcePath:'F:\\source.mp4',start:2,duration:2,videoTrack:1,audioTrack:1,media:{video:1,audio:0}};assert(h.call('placePrepare',p).ok);h.video[1].clips.push(h.clip(3,4,h.video[1],false));assert.equal(h.call('placePrepare',p).code,'DESTINATION_OCCUPIED');});

test('existing picture-only item is placed by identity above unrelated audio and restores source marks',()=>{
 const h=host(),item=h.source;
 h.context.ProjectItemType={BIN:2,ROOT:3};
 h.context.app.project.rootItem.type=3;
 h.context.app.enableQE=()=>{};
 h.context.qe={project:{getActiveSequence:()=>({getVideoTrackAt:()=>({numItems:0,isLocked:()=>false})})}};
 item.nodeId='existing';
 item.name='Dynamic Link Picture';
 item.getAudioChannelMapping={audioClipsNumber:0};
 item.getInPoint=()=>({seconds:item.i??0});
 item.getOutPoint=()=>({seconds:item.o??100});
 h.audio[0].clips.push(h.clip(0,30,h.audio[0],true));
 h.seq.overwriteClip=(source,when,track)=>{
  assert.equal(source,item);
  h.video[track].clips.push(h.clip(when.seconds,when.seconds+item.o-item.i,h.video[track],false));
  return true;
 };
 const p={target:h.p.target,itemId:'existing',start:5,in:2,duration:4,videoTrack:0};
 const prepared=h.call('projectItemPlacePrepare',p);
 assert(prepared.ok,JSON.stringify(prepared));
 const result=h.call('projectItemPlaceApply',{...p,prepared});
 assert(result.ok,JSON.stringify(result));
 assert.equal(result.item.nodeId,h.video[0].clips[0].nodeId);
 assert.equal(h.audio[0].clips.length,1);
 assert.equal(h.audio[0].clips[0].end.seconds,30);
 assert(Math.abs(item.i)<0.000001);
 assert(Math.abs(item.o-100)<0.000001);
 assert(h.call('projectItemPlaceVerify',{...p,item:result.item}).ok);
 item.getAudioChannelMapping.audioClipsNumber=1;
 assert.equal(h.call('projectItemPlacePrepare',p).code,'PROJECT_ITEM_REQUIRES_VIDEO_ONLY_SOURCE');
});

test('existing source-linked group moves and extends without replacing item identities',()=>{const h=host(),pre=h.call('preflight',h.p),insert=h.call('insert',{...h.p,prepared:pre,index:0});assert(insert.ok);const clips=[...h.video,...h.audio].flatMap(t=>t.clips);for(const c of clips)c.move=function(t){const duration=this.end.seconds-this.start.seconds;const moved=this.start.seconds+t.seconds;this.start={seconds:moved};this.end={seconds:moved+duration};return true;};const sourceInfo={'F:\\source.mp4':{fps:60,duration:100,still:false}};let p={target:h.p.target,operations:clips.map(c=>({nodeId:c.nodeId,start:30})),sourceInfo};let prepared=h.call('geometryPrepare',p);assert(prepared.ok,JSON.stringify(prepared));assert(h.call('geometryApply',{target:p.target,prepared}).ok);assert(clips.every(c=>c.start.seconds===30&&c.end.seconds===35));p.operations=clips.map(c=>({nodeId:c.nodeId,inPoint:1,outPoint:8}));prepared=h.call('geometryPrepare',p);assert(prepared.ok);assert(h.call('geometryApply',{target:p.target,prepared}).ok);assert(clips.every(c=>c.inPoint.seconds===1&&c.outPoint.seconds===8&&c.end.seconds===37));assert.equal(new Set(clips.map(c=>c.nodeId)).size,7);});
test('geometry rejects partial synchronized groups and unavailable source handles before mutation',()=>{const h=host(),pre=h.call('preflight',h.p);h.call('insert',{...h.p,prepared:pre,index:0});const clips=[...h.video,...h.audio].flatMap(t=>t.clips),sourceInfo={'F:\\source.mp4':{fps:60,duration:100}};for(const c of clips)c.move=()=>true;let p={target:h.p.target,operations:[{nodeId:clips[0].nodeId,start:30}],sourceInfo};assert.equal(h.call('geometryPrepare',p).code,'SYNCED_PEERS_MUST_BE_INCLUDED');p.operations=clips.map(c=>({nodeId:c.nodeId,outPoint:101}));assert.equal(h.call('geometryPrepare',p).code,'INVALID_SOURCE_HANDLES');assert(clips.every(c=>c.start.seconds===10));});
test('synchronized peers cannot silently receive different trims',()=>{const h=host(),pre=h.call('preflight',h.p);h.call('insert',{...h.p,prepared:pre,index:0});const clips=[...h.video,...h.audio].flatMap(t=>t.clips);const p={target:h.p.target,operations:clips.map((c,i)=>({nodeId:c.nodeId,outPoint:i===0?8:9})),sourceInfo:{'F:\\source.mp4':{fps:60,duration:100}}};assert.equal(h.call('geometryPrepare',p).code,'SYNCED_PEERS_MUST_REMAIN_ALIGNED');assert(clips.every(c=>Math.abs(c.outPoint.seconds-7)<0.000001));p.allowUnlinked=true;assert(h.call('geometryPrepare',p).ok);});
test('preview restores original sequence range when export throws',()=>{const h=host();let a=2,b=6;h.seq.getInPointAsTime=()=>({seconds:a});h.seq.getOutPointAsTime=()=>({seconds:b});h.seq.setInPoint=v=>{a=v;};h.seq.setOutPoint=v=>{b=v;};h.seq.exportAsMediaDirect=()=>{throw Error('EXPORT_FAILED');};assert.equal(h.call('previewExport',{target:h.p.target,start:3,end:4,outputPath:'preview.mp4',presetPath:'preset.epr'}).code,'EXPORT_FAILED');assert.equal(a,2);assert.equal(b,6);});
test('merge revises one existing native key while preserving the other keys',()=>{const h=host(),pre=h.call('preflight',h.p);h.call('insert',{...h.p,prepared:pre,index:0});const clip=h.video[0].clips[0],keys=new Map([[2,100],[3,120],[4,100]]);const prop={displayName:'Scale',getValue:()=>120,isTimeVarying:()=>true,areKeyframesSupported:()=>true,getKeys:()=>[...keys.keys()].map(seconds=>({seconds})),getValueAtKey:t=>keys.get(t.seconds),addKey:t=>{if(!keys.has(t.seconds))keys.set(t.seconds,0);},setValueAtKey:(t,v)=>keys.set(t.seconds,v),setTimeVarying(){throw Error('Must not reset animation');}};clip.components.push({matchName:'Motion',properties:[prop]});const p={target:h.p.target,operations:[{nodeId:clip.nodeId,componentIndex:0,componentMatchName:'Motion',propertyIndex:0,propertyName:'Scale',keyframeMode:'merge',keyframes:[{at:1,value:110}]}]};const prepared=h.call('editPrepare',p);assert(prepared.ok,JSON.stringify(prepared));const r=h.call('editApply',{target:p.target,prepared});assert(r.ok,JSON.stringify(r));assert.equal(keys.get(2),100);assert.equal(keys.get(3),110);assert.equal(keys.get(4),100);assert(h.call('editVerify',{target:p.target,changes:r.changes}).ok);});
