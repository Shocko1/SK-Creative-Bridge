'use strict';
// Project intended changes from approved inputs and request a matching native
// readback where the host has one. Never send the mutation on a preview path.
const {schemas}=require('./schemas/catalog.cjs');
const partner={
 'ae.project.removeFootage':'ae.project.previewRemoveFootage',
 'pr.captions.insert':'pr.timeline.inspect','pr.edit.set':'pr.timeline.inspect',
 'pr.timeline.place':'pr.timeline.inspect','pr.geometry.trim':'pr.timeline.inspect',
 'pr.project.rename-item':'pr.project.tree','pr.project.move-item':'pr.project.tree',
 'pr.project.create-bin':'pr.project.tree','pr.project.import-media':'pr.project.tree',
 'pr.project.import-comp':'pr.project.tree','pr.library.duplicate-sequence':'pr.library.inspect',
 'pr.library.extract-range':'pr.library.inspect',
 'pr.library.relink':'pr.library.preview-relink','pr.library.attach-proxy':'pr.library.preview-proxy',
 'pr.audio.duck-audio':'pr.audio.preview-duck','pr.linked.cut':'pr.linked.preview',
 'pr.audio-transition.add':'pr.audio-transition.preview','pr.audio-transition.remove':'pr.audio-transition.preview-remove',
 'pr.items.remove':'pr.items.preview-remove','pr.items.clone-video':'pr.items.preview-clone-video',
 'pr.items.ripple-delete':'pr.items.preview-ripple-delete','pr.markers.change':'pr.markers.preview-change',
 'pr.advanced.apply':'pr.advanced.preview','pr.advanced.set-proxy':'pr.advanced.proxy-status',
 'pr.precision.slip-video':'pr.precision.inspect-speed','pr.precision.set-keys':'pr.precision.inspect-keys',
 'pr.precision.add-transition':'pr.precision.inspect-transitions','pr.precision.update-transition':'pr.precision.inspect-transitions',
 'pr.precision.remove-transition':'pr.precision.inspect-transitions','pr.markers.add':'pr.markers.list',
 'pr.control.apply':'pr.control.inspect','pr.tracks.move':'pr.tracks.inspect',
 'pr.library.update-settings':'pr.library.inspect','pr.effects.add':'pr.effects.inspect',
 'pr.effects.set':'pr.effects.inspect','pr.effects.remove':'pr.effects.inspect'
};
function description(d){
 if(d.access==='read')return 'read';
 if(d.action==='pr.batch.insert')return 'pr.batch.preflight';
 if(d.app==='ae'&&d.scope==='ae'&&require('../Ae/src/schema.cjs').mutations.has(d.verb))return 'native preview';
 return schemas[partner[d.action]]?.access==='read'?partner[d.action]:
  ['pr','ae'].includes(d.app)&&!['none','launch'].includes(d.scope)&&!['open','create'].includes(d.verb)?
  'host identity and projected inputs':'projected inputs only';
}
function estimate(d,p){
 const out={action:d.action,fields:[],count:0};
 for(const [key,value] of Object.entries(p)){
  if(['action','operationId','target','projectPath','expectedRevision','previewRevision','documentId'].includes(key))continue;
  if(Array.isArray(value)){out[key+'Count']=value.length;out.count+=value.length;}
  else if(value&&typeof value==='object')out.fields.push(...Object.keys(value).slice(0,15).map(k=>key+'.'+k));
  else if(['mode','nodeId','edge','start','duration','at','track','videoTrack','audioTrack','name','startTicks','endTicks','durationTicks','cutTicks','matchName','frames','itemId','compId','layerId','enabled'].includes(key))
   out[key]=typeof value==='string'?value.slice(0,128):value;
  else out.fields.push(key);
 }
 out.fields=out.fields.slice(0,24);
 return out;
}
async function project(io,d,p,target){
 const change=estimate(d,p);
 const summary={status:'success',dispatched:false,intended:change,preview:'projected inputs only',hostChecked:false,
  verification:'input-only'};
 if(d.action==='pr.captions.insert'){
  const checked=require('../Pr/src/caption-review.cjs').verify(p.sourcePath,p.reviewPath,{target:p.target,revision:p.revision});
  change.approved=checked.approved;change.cueCount=checked.cues;
 }
 const validator={'pr.timeline.place':'placement','pr.geometry.trim':'geometry','pr.edit.set':'editing'}[d.action];
 if(validator)require('../Pr/src/'+validator+'.cjs').validate(p);
 if(d.topic==='effects'&&d.app==='pr')require('../Pr/src/effects.cjs').validate(p);
 if(d.topic==='library'&&d.app==='pr')require('../Pr/src/library.cjs').valid(p);
 const peer=schemas[partner[d.action]];
 if(!peer||peer.access!=='read'||peer.app!==d.app){
  if(description(d)==='host identity and projected inputs'&&typeof io.state==='function'){
   const state=await io.state(d.app);
   if(!state?.connected||state.readiness==='busy')throw Error(state?.code||'HOST_NOT_READY');
   if(target.sessionId&&target.sessionId!==state.sessionId)throw Error('STALE_SESSION');
   if(target.projectPath&&(!state.projectPath||!require('./workspace.cjs').equal(target.projectPath,state.projectPath)))
    throw Error('PROJECT_TARGET_MISMATCH');
   if(target.documentId&&target.documentId!==state.documentId)throw Error('DOCUMENT_ID_MISMATCH');
   if(d.scope==='sequence'&&d.verb!=='activate'&&target.sequenceId!==state.sequenceId)throw Error('SEQUENCE_TARGET_MISMATCH');
   if(d.app==='ae'&&target.expectedRevision!=null&&target.expectedRevision!==state.revision)throw Error('PROJECT_REVISION_MISMATCH');
   return {...summary,preview:'host identity and projected inputs',hostChecked:true,verification:'identity-only'};
  }
  return summary;
 }
 const body={};
 for(const k of Object.keys(peer.inputSchema.properties))if(p[k]!==undefined)body[k]=p[k];
 if(peer.inputSchema.required.some(k=>body[k]===undefined))return summary;
 if(peer.verb)body.action=peer.verb;
 if(peer.scope==='sequence')body.target=p.target;
 else {body.projectPath=p.projectPath;if(p.documentId)body.documentId=p.documentId;
  if(peer.app==='ae'&&p.expectedRevision!=null)body.expectedRevision=p.expectedRevision;}
 if(d.action==='pr.markers.add'){body.limit=1;body.name=p.name;}
 if(peer.action==='pr.timeline.inspect'||peer.action==='pr.project.tree')body.limit=1;
 const live=await io.request(d.app,peer.route,body,target.sessionId);
 if(!live||live.status==='error'||live.ok===false)throw Error(live?.code||'PREFLIGHT_FAILED');
 if(d.action==='pr.markers.add'&&live.total>0)throw Error('MARKER_NAME_EXISTS');
 if(peer.action==='pr.timeline.inspect'&&p.revision&&p.revision!==live.revision)throw Error('STALE_TIMELINE');
 if(peer.action==='pr.project.tree'&&p.expectedRevision&&live.revision!==p.expectedRevision)throw Error('PROJECT_REVISION_MISMATCH');
 if(live.previewRevision&&p.previewRevision&&live.previewRevision!==p.previewRevision)throw Error('EDIT_PREVIEW_CHANGED');
 if(live.eligible===false)throw Error(live.code||'PREVIEW_INELIGIBLE');
 const verification=peer.verb?.includes('preview')?'native-preview':'live-readback';
 return {...live,status:'success',preview:peer.action,hostChecked:true,verification,intended:change,dispatched:false};
}
module.exports={description,estimate,project};
