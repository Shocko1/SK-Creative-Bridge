'use strict';
// The numeric AE item ID binds the saved composition in its source document.
// Only that item's dynamicLinkGUID may be sent to the already running encoder.
const path=require('node:path');
const delivery=require('./delivery.cjs'),jobs=require('../shared/workspace.cjs');
const transport=require('../shared/transport.cjs');
const buildMatrix=require('../shared/build-matrix.cjs');
const check=(ok,why)=>{if(!ok)throw Error(why)};
const {FORMAT_SPECS,validateRequest}=require('./direct-format.cjs');
function validate(p){
 const token=/^AE-COMP-([1-9][0-9]*)$/.exec(p.target?.sequenceId||'');
 check(token&&Number.isSafeInteger(+token[1])&&/\.aep$/i.test(p.target.projectPath)&&
       path.isAbsolute(p.target.projectPath),'AE_TARGET_REQUIRED');
 check(p.sourcePath===undefined||jobs.equal(p.sourcePath,p.target.projectPath),'AE_TARGET_MISMATCH');
 check(typeof p.aeSessionId==='string'&&/^[0-9a-f]{24}$/.test(p.aeSessionId)&&
    Number.isSafeInteger(p.aeRevision)&&p.aeRevision>0,'AE_DOCUMENT_IDENTITY_REQUIRED');
 validateRequest(p);
 check((p.enqueueOnly===true&&p.dedicated!==true||p.enqueueOnly===false&&p.dedicated===true)&&p.startQueue===undefined,'AME_SHARED_QUEUE_UNSAFE');
 return +token[1];
}
function assertQualified(p,version,io=transport){
 const sess=io.session('ae'),pr=io.session('pr');
 const aeBuild=buildMatrix.fullBuild(sess.owner?.build),prBuild=buildMatrix.fullBuild(pr.owner?.build);
 const codec=FORMAT_SPECS[p.format]?.audioOnly?p.expect?.audioCodec:p.expect?.videoCodec;
 check(sess.id===p.aeSessionId&&pr.pid===process.pid&&
    buildMatrix.directCompositionSupported({aeBuild,meBuild:version,prBuild,format:p.format,
      codec,presetSha256:p.presetSha256,mode:p.dedicated===true?'dedicated':'enqueue-only',
      projectPath:p.target.projectPath,request:p}),'AE_DIRECT_PAIR_UNVERIFIED');
 return {sess,aeBuild,prBuild};
}
async function prove(p,version,io=transport){
 const compId=validate(p),projectPath=p.target.projectPath;
 const {sess,aeBuild,prBuild}=assertQualified(p,version,io);
 const state=()=>io.request('ae','/state',undefined,sess.id,12000);
 function assertSaved(s){
  const reportedAe=buildMatrix.normalizeBuild(s?.appVersion);
  check(s.status==='success'&&reportedAe&&(reportedAe===aeBuild||aeBuild.startsWith(reportedAe+'.'))&&s.projectPath&&jobs.equal(projectPath,s.projectPath)&&
        s.dirty===false&&s.revision===p.aeRevision&&s.documentInstance,'AE_SAVED_SNAPSHOT_REQUIRED');
 }
 const first=await state();assertSaved(first);
 const sha=await delivery.sha(projectPath);
 const reply=await io.request('ae','/composition',{action:'composition',projectPath,compId,expectedRevision:p.aeRevision},sess.id);
 const c=reply.composition;
 check(reply.status==='success'&&c?.id===compId&&typeof c.dynamicLinkGUID==='string'&&
  /^(?:[a-f0-9]{32}|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/i.test(c.dynamicLinkGUID)&&
  !/^0+$/.test(c.dynamicLinkGUID.replace(/-/g,'')),'AE_GUID_UNVERIFIED');
 const end=await state();assertSaved(end);
 check(end.documentInstance===first.documentInstance&&sha===await delivery.sha(projectPath),'AE_SAVED_SNAPSHOT_CHANGED');
 check(Number.isFinite(c.duration)&&c.duration>0&&Number.isFinite(c.fps)&&c.fps>0,'INVALID_COMPOSITION_DURATION');
 return {compId,guid:c.dynamicLinkGUID,sha,doc:first.documentInstance,format:p.format,duration:c.duration,fps:c.fps,aeBuild,prBuild};
}
async function verify(j){
 if(!j.source.composition)return;
 const s=await prove(j.request,j.source.version);
 check(JSON.stringify(s)===JSON.stringify(j.source.composition)&&s.sha===j.source.sha256,'AE_SAVED_SNAPSHOT_CHANGED');
}
module.exports={validate,assertQualified,prove,verify,FORMAT_SPECS};
