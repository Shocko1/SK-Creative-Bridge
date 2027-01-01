'use strict';
// Dates refer to internal fixture runs, not certification for a new installation.
// Older qualification hashes do not establish an execution time. Leave that unknown.
const matrix=require('./compatibility-matrix.json');
const {compare}=require('./adobe-discovery.cjs');
const evidence=new Map();
function add(app,build,op,reportedAt,fixture){
 const id=app+'.'+op;
 if(!evidence.has(id))evidence.set(id,new Map());
 evidence.get(id).set(build,{build,reportedAt,fixture});
}
for(const row of matrix.evidence)for(const op of row.actions||[])
 add(row.app,row.fileVersion,op,row.lastVerifiedAt||null,'recorded live fixture');
const report='2026-12-28';
for(const op of ['advanced.preview','advanced.apply','markers.add','markers.change'])
 add('pr','27.0.1.7',op,report,'Premiere scratch sequences and marker profile');
for(const op of ['layer.splitLayer','layer.sequenceLayers','composition.updateComposition','project.importSequence',
 'project.manageFootage','composition.probeRenderTemplates','shape.buildShape','text.addTextAnimator','render.start','render.status'])
 add('ae','27.0.1.10',op,report,'After Effects disposable profiles and render');
for(const op of ['export.composition','export.status'])
 add('me','27.0.1.6',op,report,'Dedicated 120-frame H.264 delivery');
function describe(action,build){
 const rows=evidence.get(action);
 const verifiedBuilds=rows?[...rows.keys()].sort((a,b)=>compare(b,a)):[];
 const latest=rows?.get(verifiedBuilds[0]);
 const selected=build?rows?.get(build):latest;
 return {verifiedBuilds,lastVerifiedBuild:latest?.build||null,lastVerifiedAt:latest?.reportedAt||null,
  dateBasis:latest?.reportedAt?'acceptance record':'unknown',
  evidenceTier:selected?'live-fixture':latest?'other-build':'registered',
  evidence:selected?selected.fixture:latest?'verified on another build':'registered, live verification required'};
}
const keyframe=new Set(['pr.precision.set-keys','pr.audio.duck-audio','pr.edit.set','ae.property.editKeys',
 'ae.property.setProperty','ae.layer.setTransform','ae.layer.timeRemap','ae.text.updateText','ae.layer.editMarker',
 'ae.composition.editMarker','ae.layer.applyMotionSolution','ae.layer.setEffectControl']);
function traits(d){
 const viewer=d.action==='ae.layer.layerAction'||d.verb==='trackCamera',needsSelection=viewer||d.verb==='applyPreset';
 const requiresProject=!['none','local','launch'].includes(d.scope)&&!['open','create'].includes(d.verb);
 return {canRead:d.access==='read',canWrite:d.access!=='read',canKeyframe:keyframe.has(d.action),
  requiresProject,requiresSelection:needsSelection,requiresActiveViewer:viewer,
  ...(d.verb==='layerAction'?{viewerModes:['textToShapes','textToMasks','vectorToShapes','audioToKeys']}:{}),
  mayOpenDialog:d.scope==='launch'||d.app!=='local'&&(require('./quiet-boundary.cjs').watchStep(d)||
    d.topic==='render'||['importMedia','applyPreset','close','save','exportTemplate'].includes(d.verb))};
}
module.exports={describe,traits};
