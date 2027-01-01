'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path');
const {checkMedia,validate}=require('../../Pr/src/export.cjs');
const rendered={duration:6,fps:60};
const color={colorSpace:'bt709',colorTransfer:'bt709',colorPrimaries:'bt709',colorRange:'tv'};
const request={operationId:'tag-proof',action:'start',target:{projectPath:'disposable.prproj',sequenceId:'proof'},
 outputPath:path.resolve('out.mp4'),presetPath:path.resolve('preset.epr'),range:{kind:'full'}};
const sample=(v={})=>({format:{duration:'6.00'},streams:[
 {codec_type:'video',disposition:{attached_pic:1},color_space:'bt709'},
 {codec_type:'video',codec_name:'h264',avg_frame_rate:'60/1',width:1080,height:1920,...v}]});
test('Missing color tags stay unknown and a strict delivery cannot infer them from size',()=>{
 const source=sample({color_space:'unknown',color_primaries:'unspecified'});
 const report=checkMedia(source,rendered,{width:1080});
 for(const field of Object.keys(color))assert.equal(report[field],null);
 assert.throws(()=>checkMedia(source,rendered,color),e=>e.message==='EXPORT_COLOR_TAG_MISSING'&&e.details.observed.colorSpace===null);
});
test('Export reads all four ffprobe declarations and rejects the wrong matrix before publishing',()=>{
 const source=sample({color_space:'bt709',color_transfer:'bt709',color_primaries:'bt709',color_range:'tv'});
 validate({...request,expect:color});
 const report=checkMedia(source,rendered,color);
 for(const field of Object.keys(color))assert.equal(report[field],color[field]);
 assert.throws(()=>checkMedia(source,rendered,{colorSpace:'bt2020nc'}),/EXPORT_COLOR_TAG_MISMATCH/);
 assert.throws(()=>checkMedia(source,rendered,{colorRange:'pc'}),/EXPORT_COLOR_TAG_MISMATCH/);
});
test('Reject ambiguous color requirements before dispatch',()=>{
 for(const expect of [{colorMatrix:'bt709'},{colorSpace:'unknown'},{colorRange:'limited'},{colorPrimaries:2020},
  {colorSpace:'bt709',videoStreams:0},{colorTransfer:'unspecified'}])
  assert.throws(()=>validate({...request,expect}),/INVALID_EXPORT_EXPECTATIONS/);
 validate({...request,expect:{colorPrimaries:'bt2020',colorSpace:'bt2020nc',colorTransfer:'smpte2084',colorRange:'tv'}});
});
