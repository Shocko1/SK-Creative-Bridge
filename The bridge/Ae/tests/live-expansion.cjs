'use strict';
// Explicit smoke profiles only. Tests require empty, writable AE. A failed case never closes an unknown project.
const {context,plate,text}=require('./live-deep.cjs');
const path=require('node:path'),fs=require('node:fs'),crypto=require('node:crypto'),assert=require('node:assert/strict');
const transport=require('../../shared/transport.cjs');
async function timeline(t){
 const compId=await t.comp('Split and dissolve',4);
 const [layerId]=await t.layers(compId,[plate([.2,.45,.85],4)]);
 const target={compId,layerId};
 const at=2;
 const images=(prefix)=>[at-1/30,at].map((time,i)=>({at:time,outputPath:path.join(t.dir,prefix+i+'.png')}));
 async function frames(prefix){
  const result=await t.set('preview','preview',{compId,frames:images(prefix)});
  assert.equal(result.frames.length,2);
  const root=require('../../shared/workspace.cjs').toolbox;
  const ff=path.resolve(root,JSON.parse(fs.readFileSync(path.join(root,'Tools','tools.json'),'utf8').replace(/^\uFEFF/,'')).ffmpeg);
  return result.frames.map(frame=>{
   const rgba=require('node:child_process').execFileSync(ff,['-v','error','-i',frame.outputPath,'-frames:v','1','-f','rawvideo','-pix_fmt','rgba','-'],{windowsHide:true,maxBuffer:3e6});
   assert.equal(rgba.length,640*360*4);
   return crypto.createHash('sha256').update(rgba).digest('hex');
  });
 }
 const before=await frames('prior');
 const plan=await t.call('layer','splitLayer',{...target,at,phase:'preview'});
 assert.equal(plan.diff.leftLayerId,layerId);
 const split=await t.set('layer','splitLayer',{...target,at,name:'Second half'});
 assert.ok(split.rightLayerId&&split.rightLayerId!==layerId);
 const after=await frames('after');
 assert.deepEqual(after,before);
 const layers=[layerId,split.rightLayerId];
 const edit=await t.set('layer','sequenceLayers',{compId,layerIds:layers,start:0,overlap:.5,settings:{dissolve:'front'}});
 assert.equal(edit.ramps.length,1);
 const short={compId,values:{duration:3}};
 const review=await t.call('composition','updateComposition',{...short,phase:'preview'});
 assert.ok(review.diff.review.affectedLayerIds.includes(split.rightLayerId));
 const changed=await t.set('composition','updateComposition',{...short,settings:review.diff.review});
 assert.equal(changed.composition.duration,3);
 await t.reopen();
 const verified=await t.call('composition','composition',{compId});
 assert.equal(verified.composition.duration,3);assert.equal(verified.composition.layers,2);
 t.note('verified',{layers,compId,splitFramesUnchanged:true,dissolve:edit.ramps,review:review.diff.review});
}
async function design(t){
 const compId=await t.comp('Nested vectors');
 const [shape,title]=await t.layers(compId,[plate([.6,.6,.6]),text('SK sample')]);
 const result=await t.set('shape','buildShape',{compId,layerId:shape,settings:{name:'Outer',items:[
  {kind:'group',group:{name:'Badge',transform:{position:[2,3]},items:[
   {kind:'star',points:5,innerRadius:16,outerRadius:38},
   {kind:'gradientFill',type:'linear',start:[-40,0],end:[40,0]},
   {kind:'stroke',color:[.7,.2,.4,1],width:2,cap:'round',join:'round',dashes:[7,3]}
  ]}}
 ]}});
 assert.equal(result.entries.length,4);
 const animator=await t.set('text','addTextAnimator',{compId,layerId:title,name:'Words',values:{opacity:30},
  selector:{type:'range',basedOn:'words',units:'index',start:0,end:1}});
 assert.equal(animator.selector.basedOn,'words');
 await t.reopen();
 const shot=await t.frame(compId,'design');
 assert.ok(shot.length>0);t.note('verified',{group:result.groupName,animator:animator.name});
}
async function footage(t){
 const compId=await t.comp('Frames'),group=path.join(t.dir,'sequence');
 fs.mkdirSync(group);
 const [id]=await t.layers(compId,[plate([.4,.7,.8])]);
 const frames=[0,1/30,2/30].map((at,i)=>({at,outputPath:path.join(group,'Sample-000'+i+'.png')}));
 await t.set('preview','preview',{compId,frames});
 const image=await t.set('project','importSequence',{sources:frames.map(r=>r.outputPath),frameRate:30});
 assert.equal(image.frames,3);
 const snapshot=await t.call('project','footageInfo',{itemId:image.itemId});
 assert.equal(snapshot.footage.offline,false);
 await t.set('project','manageFootage',{itemId:image.itemId,mode:'interpret',settings:{conformFrameRate:25}});
 await t.reopen();
 const verified=await t.call('project','footageInfo',{itemId:image.itemId});
 assert.equal(verified.footage.frameRate,25);t.note('verified',{id,frames:image.frames,itemId:image.itemId});
}
async function templates(t){
 const compId=await t.comp('Templates');await t.save();
 const result=await t.set('composition','probeRenderTemplates',{compId,settings:{disposable:true,kind:'output',limit:3}});
 assert.ok(result.temporaryRowRemoved&&result.matches.length);
 const row=await t.call('composition','renderTemplates',{compId});assert.equal(row.queueItems,0);
 t.note('verified',{outputs:result.matches.map(x=>x.name)});
}
async function run(){
 const profile=process.argv[2]||'timeline',profiles={timeline,design,footage,templates};
 if(!Object.hasOwn(profiles,profile))throw Error('UNKNOWN_TEST_PROFILE');
 const t=context('expanded-'+profile);
 try{
  await t.begin();await profiles[profile](t);await t.save();await t.close();
  t.note('complete',{profile});
 }catch(e){t.note('failed',{profile,code:e.message.slice(0,200)});throw e;}
}
if(require.main===module)run().catch(e=>{console.error(e.stack.split('\n').slice(0,6).join('\n'));process.exitCode=1;}).finally(transport.close);
