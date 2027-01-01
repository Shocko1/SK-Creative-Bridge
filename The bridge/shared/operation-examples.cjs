'use strict';
// One example per operation, built only on request. Paths and IDs are illustrative.
// The example never grants a directory, opens a host or mutates a project.
const root='D:/Edits/',revision='a'.repeat(64),video=root+'clip.mp4',clipId='000f4261';
const sequenceId='00000000-0000-4000-8000-000000000001',alt='00000000-0000-4000-8000-000000000002';
const opacity=[{matchName:'ADBE Transform Group'},{matchName:'ADBE Opacity'}];
const key={componentIndex:0,propertyIndex:0,propertyName:'Opacity',expectedMatchName:'AE.ADBE Opacity'};
const clips=[{sourcePath:video,in:0,out:1}],destination={kind:'seconds',seconds:0};
const exportJob={presetSha256:revision,outputPath:root+'delivery.mp4',presetPath:root+'portrait.epr',range:{kind:'full'}};
const linked={nodeId:clipId,type:'video',start:0,end:1,track:0};
const marker={mode:'update',guid:'<guid from pr.markers.list>',values:{comments:'Intro approved',colorIndex:2}};
const shape={vertices:[[100,100],[300,100],[300,250],[100,250]],closed:true};
const assignment={
  'ae.layer.setParent':{parentLayerId:3,preserveWorldTransform:true},
  'ae.layer.trackerOverlay':{settings:{enabled:true}},
  'ae.layer.setTrackMatte':{matteLayerId:3,matteType:'alpha'},
  'ae.layer.setEffectControl':{effectIndex:1,parameterIndex:1,effectMatchName:'ADBE Slider Control',effectName:'Slider Control',parameterMatchName:'ADBE Slider Control-0001',value:50},
  'ae.project.removeFootage':{itemIds:[3]},'ae.project.previewRemoveFootage':{itemIds:[3]},
  'pr.advanced.proxy-status':{},'pr.advanced.set-proxy':{expected:false,enabled:true},
  'pr.advanced.inspect':{mode:'timeline'},
  'pr.advanced.preview':{edit:{mode:'track-name',type:'video',track:0,name:'Primary picture'}},
  'pr.advanced.apply':{edit:{mode:'track-name',type:'video',track:0,name:'Primary picture'},previewRevision:revision},
  'pr.advanced.save-chain':{nodeId:clipId,outputPath:root+'style.json',indices:[3]},
  'ae.project.footageInfo':{itemId:4},
  'ae.project.manageFootage':{itemId:4,mode:'interpret',settings:{conformFrameRate:25}},
  'ae.project.importSequence':{sources:[root+'frames/take001.png',root+'frames/take002.png'],frameRate:30},
  'ae.composition.addGradient':{name:'Sunrise',settings:{type:'linear',start:[0,0],end:[640,0],stops:[{at:0,color:[1,0,0]},{at:0.5,color:[0,1,0]},{at:1,color:[0,0,1]}]}},
  'ae.layer.splitLayer':{at:1,name:'Second shot'},'ae.layer.layerAction':{mode:'fit'},
  'ae.layer.cameraRig':{settings:{origin:[960,540,0],xPoint:[1060,540,0],planePoint:[960,640,0]}},
  'ae.composition.addMediaControl':{name:'Replacement video'},
  'ae.composition.probeRenderTemplates':{settings:{disposable:true,kind:'output',limit:3}},
  'ae.shape.buildShape':{settings:{name:'Badge',items:[{kind:'star',points:5,outerRadius:42,innerRadius:23},{kind:'fill',color:[1,.4,.2,1]}]}},
  'ae.preview.frames':{frames:[{at:0,outputPath:root+'start.png'},{at:1,outputPath:root+'later.png'}]},
  'pr.project.import-media':{sources:[video]},'pr.project.import-comp':{sourcePath:root+'Title.aep',compName:'Title'},
  'pr.project.save':{captureRevision:true},'pr.project.create-bin':{name:'Sources'},
  'pr.library.relink':{expectedSha256:revision},'pr.library.preview-relink':{expectedSha256:revision},
  'pr.library.save-as':{outputPath:root+'second.prproj'},'pr.library.open-library':{sourcePath:root+'library.prproj'},
  'pr.library.focus-project':{sourcePath:root+'library.prproj'},
  'pr.library.import-sequences':{sourcePath:root+'library.prproj',sequenceIds:[sequenceId]},
  'pr.library.create-preset':{presetPath:root+'portrait.sqpreset'},
  'pr.library.update-settings':{settings:{zeroTicks:'2540160000000'}},
  'pr.sequence.create-empty':{name:'Main',sourcePath:video},
  'pr.timeline.inspect':{limit:8},'pr.timeline.place':{kind:'media',sourcePath:video,start:0,duration:1,videoTrack:0,audioTrack:0},
  'pr.captions.insert':{sourcePath:root+'approved.srt',reviewPath:root+'approved.review.json'},
  'pr.control.apply':{operations:[{kind:'playhead',expected:0,value:1}]},
  'pr.tracks.move':{operations:[{nodeId:clipId,toTrack:1}]},'pr.geometry.trim':{operations:[{nodeId:clipId,outPoint:.9}]},
  'pr.edit.set':{operations:[{nodeId:clipId,componentIndex:0,propertyIndex:0,componentMatchName:key.expectedMatchName,propertyName:key.propertyName,value:80}]},
  'pr.audio.preview-duck':{reductionDb:9,intervals:[{startTicks:'127008000000',endTicks:'254016000000'}]},
  'pr.audio.duck-audio':{reductionDb:9,intervals:[{startTicks:'127008000000',endTicks:'254016000000'}]},
  'local.media.inspect-mix':{sourcePath:root+'delivery.mp4',expect:{channels:2,sampleRate:48000,maxTruePeakDbtp:-1}},
  'pr.precision.inspect-keys':key,'pr.precision.set-keys':{...key,keys:[{ticks:'0',value:40},{ticks:'127008000000',value:90}]},
  'pr.precision.slip-video':{frames:15},'pr.precision.discover-transitions':{query:'Cross Dissolve'},
  'pr.effects.catalog':{mediaType:'video',query:'Blur',limit:8},
  'pr.effects.add':{matchName:'AE.ADBE Lumetri'},'pr.effects.remove':{expectedMatchName:'AE.ADBE Lumetri',componentIndex:2},
  'pr.effects.set':{componentIndex:0,expectedMatchName:key.expectedMatchName,parameters:[{index:0,name:'Opacity',expected:100,value:80}]},
  'pr.markers.findOne':{name:'Intro',scope:'sequence'},'pr.markers.add':{name:'Intro',startTicks:'127008000000'},
  'pr.markers.preview-change':marker,'pr.markers.change':marker,
  'pr.frames.preview':{timeTicks:'127008000000',width:640,height:360},
  'pr.batch.insert':{destination,clips},'pr.batch.preflight':{destination,clips},
  'pr.export.start':exportJob,'me.export.enqueue':exportJob,
  'me.export.composition':{aeSessionId:'1'.repeat(24),aeRevision:1,format:'H.264',enqueueOnly:true,expect:{videoCodec:'h264',width:1080,height:1920},outputPath:exportJob.outputPath,presetPath:exportJob.presetPath,presetSha256:revision},
  'me.export.transcode':{sourcePath:video,outputPath:exportJob.outputPath,presetPath:exportJob.presetPath,presetSha256:revision},
  'me.transfer.plan':{clips:[linked],nodeIds:[clipId]},'me.queue.presets':{name:'Match Source',limit:5},
  'ae.composition.addComposition':{composition:{name:'Title',width:1920,height:1080,fps:30,duration:3}},
  'ae.composition.updateComposition':{values:{motionBlur:true}},
  'ae.composition.exportTemplate':{outputPath:root+'Title.mogrt'},
  'ae.composition.editMarker':{at:.25,mode:'add',values:{comment:'Title begins'}},
  'ae.property.setProperty':{path:opacity,value:67,expectedValue:100},
  'ae.property.editKeys':{mode:'merge',range:[0,1],keys:[{at:0,value:20},{at:.5,value:90}]},
  'ae.property.separateDimensions':{path:[opacity[0],{matchName:'ADBE Position'}],enabled:true},
  'ae.property.expressionTemplate':{mode:'wiggle',frequency:2,amplitude:3,expectedExpression:''},
  'ae.preview.frame':{at:1,outputPath:root+'preview.png'},
  'ae.project.importProject':{sourcePath:root+'library.aep'},'ae.project.updateItem':{name:'Updated footage'},
  'ae.layer.addLayers':{layers:[{kind:'null',name:'Control',position:[960,540],start:0,end:3}]},
  'ae.layer.updateLayer':{values:{motionBlur:true}},'ae.layer.setTransform':{values:{opacity:70}},
  'ae.layer.addEffect':{matchName:'ADBE Gaussian Blur 2'},'ae.layer.editMarker':{at:1,mode:'add',values:{comment:'End'}},
  'ae.layer.applyPreset':{at:0,presetPath:root+'Title.ffx',presetSha256:revision},
  'ae.layer.editEffect':{mode:'update',index:1,expectedName:'Blur',matchName:'ADBE Gaussian Blur 2',values:{enabled:true}},
  'ae.layer.cameraSamples':{times:[0,.5,1]},
  'ae.layer.applyMotionSolution':{solutionPath:root+'camera.json',solutionSha256:revision},
  'ae.mask.editMask':{mode:'update',index:1,expectedName:'Mask 1',values:{feather:[3,3]}},
  'ae.text.updateText':{values:{fontSize:72,direction:'rtl'}},
  'ae.text.addTextAnimator':{name:'Fade',values:{opacity:0},selector:{units:'percent',start:0,end:25}},
  'ae.render.start':{outputModule:'Lossless',outputPath:root+'output.avi'},
  'local.media.pack-frames':{compId:17,renderOperationId:'verified-twin-render',outputPath:root+'twin.mov'},
  'local.media.verify-sync':{groups:[{id:'dialogue',sampleRate:48000,fps:'60/1',audioBefore:'0',videoBefore:'0',audioAfter:'0',videoAfter:'0'}]},
  'local.camera.solve':{outputPath:root+'camera.json'},'local.motion.stabilize':{outputPath:root+'motion.json'},
  'local.analysis.tiles':{outputRoot:root+'analysis',end:30}
};
function example(d){
 const target={};
 if(!['none','local','launch'].includes(d.scope))target.projectPath=root+(d.app==='ae'||d.action==='local.media.pack-frames'?'example.aep':'example.prproj');
 if(d.scope==='sequence')target.sequenceId=sequenceId;
 if(d.action==='me.export.composition'){target.projectPath=root+'example.aep';target.sequenceId='AE-COMP-17'}
 if(d.scope==='tree')target.expectedRevision=revision;
 if(d.app==='pr'&&d.route==='/project'&&['save','close'].includes(d.verb))target.documentId=alt;
 if(d.scope==='ae'){
  if(d.access!=='read'&&!['create','open'].includes(d.verb))target.expectedRevision=1;
  if(['composition','layer','property','preview','render','mask','text','shape'].includes(d.topic)&&
    !['fonts','effectCatalog','addComposition','compositions','cancel','status'].includes(d.verb))target.compId=1;
  if((['layer','property','mask','text','shape'].includes(d.topic)&&
    !['fonts','addLayers','precompose','sequenceLayers','effectCatalog','addItemLayer','applyMotionSolution'].includes(d.verb))||
    ['addTemplateControl','addMediaControl'].includes(d.verb))target.layerId=2;
  if(d.verb==='probeRenderTemplates')target.projectPath=require('node:path').resolve(__dirname,'../../One time use things/template-test/Fixture.aep').replace(/\\/g,'/');
 }
 if(d.access!=='read'&&d.app!=='local'&&d.scope!=='launch')target.sessionId='<adobe_state sessionId>';
 const defaults={
  sequenceId,itemGuid:alt,otherGuid:alt,otherSequenceId:sequenceId,expectedActiveSequenceId:alt,binId:'000f4231',checkpointId:'<checkpointId from history.list>',
  sourcePath:video,sources:[video],componentIndex:0,index:1,expectedMatchName:key.expectedMatchName,
  guid:'<marker GUID>',nodeId:clipId,replacementNodeId:clipId,nodeIds:[clipId],itemId:d.app==='ae'?3:'000f4230',
  name:'Title',at:.5,path:opacity,geometry:shape,layerIds:[1,2],moveAllAttributes:true,
  clip:{type:'video',track:0,index:0,expected:{sourcePath:video,start:0,end:1,inPoint:0,outPoint:1}},
  start:0,videoTrack:1,mode:'leave-gap',edge:'end',cutTicks:'254016000000',ticks:'127008000000',
  durationTicks:'50803200000',singleSided:true,alignment:1,matchName:'AE.ADBE Cross Dissolve New',
  revision,previewRevision:revision,frames:12,inTicks:'0',outTicks:'254016000000',jobId:'prior-operation-id',
  locked:true,expectedLocked:false,threeD:true,enabled:true,scope:'sequence'
 };
 const input={};
 for(const k of d.inputSchema.required){
  const schema=d.inputSchema.properties[k];
  input[k]=defaults[k]??schema.enum?.[0]??schema.const??({number:1,integer:1,boolean:true,object:{},array:['<'+k+'>']})[schema.type]??'<'+k+'>';
 }
 return {action:d.action,operationId:'example-01',target,input:{...input,...assignment[d.action]}};
}
module.exports={example};
