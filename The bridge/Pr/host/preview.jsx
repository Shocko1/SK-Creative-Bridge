var PrBridgePreview={
 exportRange:function(p){var s=PrBridgeHost.target(p.target),oldIn=s.getInPointAsTime().seconds,oldOut=s.getOutPointAsTime().seconds,result,restored=false;
  try{s.setInPoint(p.start);s.setOutPoint(p.end);if(Math.abs(s.getInPointAsTime().seconds-p.start)>.02||Math.abs(s.getOutPointAsTime().seconds-p.end)>.02)throw new Error('PREVIEW_RANGE_NOT_SET');result=s.exportAsMediaDirect(p.outputPath.replace(/\//g,"\\"),p.presetPath.replace(/\//g,"\\"),1);}
  finally{s.setInPoint(oldIn);s.setOutPoint(oldOut);restored=Math.abs(s.getInPointAsTime().seconds-oldIn)<.000001&&Math.abs(s.getOutPointAsTime().seconds-oldOut)<.000001;if(!restored)throw new Error('PREVIEW_RANGE_RESTORE_FAILED');}
  if(!(new File(p.outputPath)).exists)throw new Error('PREVIEW_EXPORT_FAILED: '+String(result));return {ok:true,rangeRestored:restored,hostResult:String(result)};
 },
 exportProduction:function(p){
  var s=PrBridgeHost.target(p.target),fps=254016000000/Number(s.timebase);
  var sequenceEnd=(Number(s.end)-Number(s.zeroPoint||0))/254016000000;
  if(!isFinite(sequenceEnd)||sequenceEnd<=0||!isFinite(fps)||fps<=0)throw new Error('EXPORT_SEQUENCE_DURATION_UNREADABLE');
  var output=new File(p.outputPath),preset=new File(p.presetPath);
  if(output.exists)throw new Error('EXPORT_OUTPUT_EXISTS');
  if(!preset.exists)throw new Error('EXPORT_PRESET_NOT_FOUND');
  if(typeof s.getExportFileExtension!=='function')throw new Error('EXPORT_PRESET_CHECK_UNAVAILABLE');
  var extension=String(s.getExportFileExtension(preset.fsName)||'').replace(/^\./,'').toLowerCase();
  if(!extension||String(output.name).split('.').pop().toLowerCase()!==extension)throw new Error('EXPORT_PRESET_EXTENSION_MISMATCH');
  var duration=sequenceEnd,rangeRestored=true,result;
  if(p.range.kind==='full'){
   result=s.exportAsMediaDirect(output.fsName,preset.fsName,0);
  }else{
   var start=Math.round(p.range.start*fps)/fps,end=Math.round(p.range.end*fps)/fps;
   if(start<0||end>sequenceEnd+0.000001||end<=start)throw new Error('INVALID_EXPORT_RANGE');
   var oldIn=s.getInPointAsTime().seconds,oldOut=s.getOutPointAsTime().seconds;
   try{
    s.setInPoint(start);
    s.setOutPoint(end);
    if(Math.abs(s.getInPointAsTime().seconds-start)>0.000001||Math.abs(s.getOutPointAsTime().seconds-end)>0.000001)throw new Error('EXPORT_RANGE_NOT_SET');
    duration=end-start;
    result=s.exportAsMediaDirect(output.fsName,preset.fsName,1);
   }finally{
    s.setInPoint(oldIn);
    s.setOutPoint(oldOut);
    rangeRestored=Math.abs(s.getInPointAsTime().seconds-oldIn)<=0.000001&&Math.abs(s.getOutPointAsTime().seconds-oldOut)<=0.000001;
    if(!rangeRestored)throw new Error('EXPORT_RANGE_RESTORE_FAILED');
   }
  }
  if(!(new File(p.outputPath)).exists)throw new Error('EXPORT_FAILED');
  return {ok:true,duration:duration,fps:fps,rangeRestored:rangeRestored,hostResult:String(result)};
 }
};
