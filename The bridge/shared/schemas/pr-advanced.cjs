'use strict';
module.exports=function register(define){
 const node={type:'string',minLength:1,maxLength:200},ticks={type:'string',pattern:'^(0|[1-9][0-9]{0,18})$'};
 const modes=['roll','slide','ripple-trim','close-gaps','link','unlink','clip','label','nest','multicam-angles','switch-angle','track-name','apply-chain','reorder-effects','bypass-effect','text','transcript','speed'];
 const edit={type:'object',required:['mode'],properties:{
  mode:{enum:modes},nodeId:node,nodeIds:{type:'array',items:node,minItems:1,maxItems:200},
  frames:{type:'integer',minimum:-1000000,maximum:1000000},edge:{enum:['start','end']},
  rate:{type:'number',minimum:0.01,maximum:100},reversed:{type:'boolean'},maintainAudioPitch:{type:'boolean'},useQE:{type:'boolean'},
  startTicks:ticks,endTicks:ticks,name:node,enabled:{type:'boolean'},label:{type:'integer',minimum:0,maximum:15},
  type:{enum:['video','audio']},track:{type:'integer',minimum:0,maximum:127},order:{type:'array',items:{type:'integer',minimum:0},minItems:1},
  componentIndex:{type:'integer',minimum:0},propertyIndex:{type:'integer',minimum:0},bypass:{type:'boolean'},
  text:{type:'string',maxLength:16000},fontName:node,fontSize:{type:'number',exclusiveMinimum:0},
 bold:{type:'boolean'},italic:{type:'boolean'},allCaps:{type:'boolean'},smallCaps:{type:'boolean'},collapseStyles:{type:'boolean'},locale:node,replaceTranscript:{type:'boolean'},
  allowDifferentGeometry:{type:'boolean'},allowMissingControls:{type:'boolean'}
 },additionalProperties:false,
 if:{properties:{mode:{const:'speed'}}},then:{required:['nodeId','rate','reversed']},
 else:{not:{anyOf:[{required:['rate']},{required:['reversed']},{required:['maintainAudioPitch']},{required:['useQE']}]}}};
 const advanced=(v,access,fields,description,overrides={})=>define('pr.advanced.'+v,'/advanced',v,'sequence',access,fields,description,overrides);
 advanced('proxy-status','read','','Read the application-wide Premiere proxy switch. An attached proxy is a separate asset.');
 advanced('set-proxy','edit','expected enabled','Change the global switch only after reading it, then restore the original value with a fresh ID when done.',{expected:{type:'boolean'}});
 advanced('inspect','read','mode nodeId? componentIndex? propertyIndex? locale?','Use timeline for locked tracks and links, effects for parameter chains, text for a specific native text control, transcript for language packs and existing transcription, multicam to detect an existing multicamera master.',{mode:{enum:['timeline','effects','text','transcript','multicam']}});
 for(const v of ['preview','apply'])advanced(v,v==='apply'?'edit':'read','edit sourcePath?'+(v==='apply'?' previewRevision':''),
  'Preview then apply the same edit object and previewRevision. Modes '+modes.join(', ')+'. For speed submit nodeId, rate, reversed and optional maintainAudioPitch. Default requires ClipSpeed. Explicit useQE:true on qualified 27.x builds requires target.documentId, maintainAudioPitch:false and one full linked source for constant rates (0.1x to 10x, forward or reverse) yielding whole sequence frames. Matching linked peers are included without rippling. Use approved local JSON sourcePath only for apply-chain or transcript. Label and transcript affect a source item. See Pr/ADVANCED.md for exact fields.',{edit});
 advanced('save-chain','edit','nodeId outputPath indices','Write a new local JSON recipe for ordered non-intrinsic components. Source clips stay untouched.',{indices:{type:'array',minItems:1,maxItems:32,items:{type:'integer',minimum:0}}});
 for(const v of ['preview','preview-remove','add','remove']){
  const write=v==='add'||v==='remove';
  define('pr.audio-transition.'+v,'/audio-transition',v,'sequence',write?'edit':'read','nodeId edge frames adjacentNodeId? transitionName?'+(write?' previewRevision':''),
   'Check native transition availability at this edge before writing. Defaults to Constant Power.',{frames:{type:'integer',minimum:1,maximum:1200},transitionName:{enum:['Constant Power','Constant Gain','Exponential Fade']}});
 }
};
