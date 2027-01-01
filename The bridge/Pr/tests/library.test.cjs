'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path'),os=require('node:os'),fs=require('node:fs');
const lib=require('../src/library.cjs'),uxp=require('../uxp/library.js'),{hash,Store}=require('../src/store.cjs');
const {references}=require('../uxp/references.js');
const guid=n=>'00000000-0000-0000-0000-'+String(n).padStart(12,'0');
const projectPath=path.resolve('original.prproj'),file=path.resolve('folder','input.mp4');
function setup(){
 const a={name:'Shot',guid:guid(2)},b={name:'Shot',guid:guid(3)},media={guid:guid(4),type:1,name:'input.mp4'};
 let original=file,proxy=null,applications=0;
 Object.assign(media,{isSequence:()=>false,isMulticamClip:()=>false,isMergedClip:()=>false,isOffline:()=>false,getMediaFilePath:()=>original,
   hasProxy:()=>!!proxy,getProxyPath:()=>proxy,canProxy:()=>true,canChangeMediaPath:()=>true,
   attachProxy:(name,hi)=>{assert.equal(hi,false);proxy=name;applications++;return true;},
   changeMediaFilePath:(name,override)=>{assert.equal(override,false);original=name;applications++;return true;}});
 const video={getStartTime:()=>({seconds:2}),getEndTime:()=>({seconds:4}),getProjectItem:()=>media};
 for(const s of [a,b])Object.assign(s,{getVideoTrackCount:()=>1,getAudioTrackCount:()=>0,getCaptionTrackCount:()=>0,getVideoTrack:()=>({getTrackItems:()=>[video]})});
 const pr={path:projectPath,guid:guid(1),getActiveSequence:()=>b,getSequences:()=>[a,b],getSequence:key=>[a,b].find(s=>s.guid===key),
  getRootItem:()=>({guid:guid(5),getItems:()=>[media]})};
 const api={Project:{getActiveProject:()=>pr,getProject:key=>key===pr.guid?pr:null},Guid:{fromString:s=>s},
  UniqueSerializeable:{cast:o=>({getUniqueID:()=>o.guid})},ClipProjectItem:{cast:c=>c},Constants:{ProjectItemType:{BIN:2,ROOT:4},TrackItemType:{CLIP:1}}};
 return {api,pr,a,b,media,applied:()=>applications};
}
test('public lookup checks the actual project path, project ID and sequence GUID, including duplicate titles',async()=>{
 const {api,pr,b}=setup();assert.equal((await uxp.execute(api,{projectPath,action:'index'})).activeSequenceId,guid(3));
 assert.equal(await uxp.lookup(api,pr,guid(3)),b);
 await assert.rejects(uxp.projectFor(api,{projectPath,projectGuid:guid(7)}),/PROJECT_ID_CHANGED/);
 await assert.rejects(uxp.lookup(api,pr,guid(8)),/SEQUENCE_TARGET/);
});
test('relink reads every sequence, rejects a stale timeline and leaves compatibility checks on',async()=>{
 const {api,a,applied}=setup(),base={projectPath,itemGuid:guid(4)};
 const guard=await references(api,{...base,action:'proxy-status'});assert.deepEqual(guard.references.map(r=>r.sequenceId),[guid(2),guid(3)]);
 const p={...base,guard,action:'relink',sourcePath:path.resolve('new-input.mp4')};
 a.name='Changed';await assert.rejects(references(api,p),/MEDIA_REFERENCES_CHANGED/);assert.equal(applied(),0);
 a.name='Shot';assert.equal((await references(api,p)).mediaPath,p.sourcePath);assert.equal(applied(),1);
});
test('attaching one proxy cannot replace the master or silently replace another proxy',async()=>{
 const {api,applied}=setup(),base={projectPath,itemGuid:guid(4)};
 const guard=await references(api,{...base,action:'proxy-status'}),sourcePath=path.resolve('offline.mp4');
 const res=await references(api,{...base,action:'attach-proxy',guard,sourcePath});
 assert.equal(res.mediaPath,file);assert.equal(res.proxyPath,sourcePath);
 await assert.rejects(references(api,{...base,action:'attach-proxy',guard:res,sourcePath}),/ATTACH_PROXY_UNAVAILABLE/);assert.equal(applied(),1);
});
test('equal names are insufficient, master dimensions and proxy aspect, channel layout and timing are distinct gates',()=>{
 const a={width:1920,height:1080,rate:60,duration:5,pixelAspect:'1:1',audio:[[2,48000,'stereo']],color:['bt709']};
 const b={...a,width:960,height:540};
 assert.deepEqual(lib.compare(a,b,false),['dimensions']);assert.deepEqual(lib.compare(a,b,true),[]);
 assert.deepEqual(lib.compare(a,{...b,width:1000,audio:[],duration:5+1/60,rate:30},true),['aspect','rate','duration','audio']);
});
test('unsupported settings and duplicate imports are blocked before access',()=>{
 const p={operationId:'test',projectPath,action:'update-settings',expectedRevision:'a'.repeat(64),sequenceId:guid(2)};
 assert.throws(()=>lib.valid({...p,settings:{width:100}}),/INVALID_SEQUENCE_SETTINGS/);
 assert.throws(()=>lib.valid({...p,settings:{fps:0}}),/INVALID_SEQUENCE_SETTINGS/);
 assert.throws(()=>lib.valid({...p,action:'import-sequences',sourcePath:path.resolve('asset.prproj'),sequenceIds:[guid(1),guid(1)]}),/UNIQUE_SEQUENCE/);
});
test('a lost UXP reply cannot cause a second import or a mutation of the source',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'library-test-')),file=path.join(dir,'a.prproj'),source=path.join(dir,'b.prproj');
 for(const name of [file,source])fs.writeFileSync(name,'<PremiereData></PremiereData>');
 const store=new Store(dir),host=async()=>({ok:true,project:{documentId:'a',dirty:false},items:[]});
 const input={operationId:'job-one',projectPath:file,action:'import-sequences',sourcePath:source,sequenceIds:[guid(1)],expectedRevision:hash([])};
 let times=0;
 const go=()=>lib.execute(store,host,{call:async()=>{times++;throw Error('UXP_RESULT_UNCERTAIN')}},input);
 const first=await go();assert.equal(first.status,'uncertain',JSON.stringify(first));assert.equal((await go()).code,'RECOVERY_REQUIRED');assert.equal(times,1);
 assert.equal(fs.readFileSync(source,'utf8'),'<PremiereData></PremiereData>');
});
