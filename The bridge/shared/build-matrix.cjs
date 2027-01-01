'use strict';
// A family allows capability discovery. Only evidence matching this operation authorizes a risky write.
const fs = require('node:fs');
const path = require('node:path');
const { compare } = require('./adobe-discovery.cjs');

const MATRIX_PATH = path.join(__dirname, 'compatibility-matrix.json');
function loadMatrix() {
  return JSON.parse(fs.readFileSync(MATRIX_PATH, 'utf8').replace(/^\uFEFF/, ''));
}
function components(raw,min,max) {
  if(typeof raw!=='string'||raw.length>80)return null;
  const parts=raw.split('.');
  if(parts.length<min||parts.length>max||parts.some(n=>!/^(?:0|[1-9]\d*)$/.test(n)||!Number.isSafeInteger(+n)))return null;
  return parts;
}
function normalizeBuild(raw) {
  if(typeof raw!=='string'||raw!==raw.trim()||raw.length>80)return null;
  const parts=raw.split(/x/i);
  if(parts.length===1)return components(parts[0],2,4)?.join('.')||null;
  if(parts.length!==2||!components(parts[1],1,1))return null;
  const main=components(parts[0],2,3);
  return main?[...main,...(main.length===2?['0']:[]),parts[1]].join('.'):null;
}
function fullBuild(raw) {
  const norm=normalizeBuild(raw);
  return norm&&norm.split('.').length===4?norm:null;
}
function matchesRule(actualRaw, pattern) {
  const actual=normalizeBuild(actualRaw);
  if(!actual||typeof pattern!=='string'||pattern!==pattern.trim())return false;
  if(pattern.endsWith('.*'))return !!components(pattern.slice(0,-2),1,3)&&actual.startsWith(pattern.slice(0,-1));
  if(pattern.startsWith('>=')){
    const min=normalizeBuild(pattern.slice(2));
    return !!min&&compare(actual,min)>=0;
  }
  return actual===normalizeBuild(pattern);
}
function matchesAny(actual, rules) {
  return Array.isArray(rules)&&rules.some(rule=>matchesRule(actual,rule));
}
function workerAtLeast(version, minVersion, maxMajor=0) {
  const a=components(version,3,3),b=components(minVersion,3,3);
  return !!(a&&b&&+a[0]<=maxMajor&&compare(version,minVersion)>=0);
}
function premiereRules(key,matrix=loadMatrix()) {
  const block=matrix.premiere?.[key]||{};
  return [...(block.verifiedBuilds||[]),...(block.eligibleFamilies||[])];
}
function eligible(build,matrix=loadMatrix()) {
  return matchesAny(fullBuild(build),matrix.eligibleFamilies);
}
function encoderEligible(build,matrix=loadMatrix()) {
  return matchesAny(fullBuild(build),matrix.afterEffects?.directComposition?.eligibleFamilies);
}
function verifiedPair(key,pr,worker,matrix=loadMatrix()) {
  const build=fullBuild(pr);
  if(!build||!components(worker,3,3))return null;
  return matrix.premiere?.[key]?.verifiedPairs?.find(v=>v.build===build&&v.worker===worker)||null;
}
function razorSupported(pr,matrix=loadMatrix()) {
  const build=fullBuild(pr);
  if(!eligible(build,matrix))return false;
  return matrix.premiere?.qeLinkedRazor?.verifiedBuilds?.includes(build)||
    require('./qualification.cjs').recorded('qeLinkedRazor',{pr:build},null,{adapter:'qe-relink'});
}
function speedMode(work) {
  const rate=work?.rate;
  if(typeof rate!=='number'||!(rate>=0.1&&rate<=10)||
     Math.round(rate*1e6)/1e6!==rate||typeof work.reversed!=='boolean'||(rate===1&&!work.reversed))return null;
  return String(rate)+(work.reversed?'x-reverse':'x-forward');
}
function qeLinkedSpeedSupported(pr,worker,work,{projectPath}={},matrix=loadMatrix()) {
  const build=fullBuild(pr),mode=speedMode(work);
  if(!mode||!workerAtLeast(worker,'0.5.10')||!matchesAny(build,matrix.premiere?.linkedSpeed?.eligibleFamilies))return false;
  if(verifiedPair('linkedSpeed',build,worker,matrix)?.modes?.includes(mode))return true;
  return require('./qualification.cjs').recorded('qeLinkedSpeed',{pr:build},worker,{mode},projectPath);
}
function directTuple({aeBuild,meBuild,prBuild}={},matrix=loadMatrix()) {
  const t={pr:fullBuild(prBuild),ae:fullBuild(aeBuild),me:fullBuild(meBuild)};
  const values=Object.values(t);
  return values.every(b=>b&&encoderEligible(b,matrix))&&new Set(values.map(b=>b.split('.')[0])).size===1?t:null;
}
function directScope({format,codec,presetSha256,mode}={},matrix=loadMatrix()) {
  if(!matrix.afterEffects?.directComposition?.supportedFormats?.includes(format)||
    !['enqueue-only','dedicated'].includes(mode)||typeof codec!=='string'||!/^[a-z0-9_]{1,36}$/.test(codec)||
    typeof presetSha256!=='string'||!/^[a-f0-9]{64}$/.test(presetSha256))return null;
  return {format,codec,presetSha256,mode};
}
function directEvidence(t,matrix=loadMatrix()){
  if(!t)return [];
  const pairs=(matrix.afterEffects?.directComposition?.verifiedPairs||[]).filter(p=>p.afterEffects===t.ae&&p.premiere===t.pr&&p.mediaEncoder===t.me);
  return pairs.flatMap(p=>(p.modes||[]).map(mode=>directScope({...p,codec:p.videoCodec||p.audioCodec,mode},matrix)))
    .concat(require('./qualification.cjs').qualifiedScopes('me.export.composition',t,null).map(s=>directScope(s,matrix))).filter(Boolean);
}
function directCompositionSupported(input={},matrix=loadMatrix()) {
  const tuple=directTuple(input,matrix),scope=directScope(input,matrix);
  if(!tuple||!scope)return false;
  return directEvidence(tuple,matrix).some(p=>Object.keys(scope).every(k=>scope[k]===p[k]))||
    require('./qualification.cjs').recorded('me.export.composition',tuple,null,scope,input.projectPath,input.request);
}
module.exports={MATRIX_PATH,loadMatrix,normalizeBuild,fullBuild,matchesRule,matchesAny,workerAtLeast,premiereRules,
  eligible,encoderEligible,verifiedPair,razorSupported,speedMode,qeLinkedSpeedSupported,directTuple,directScope,
  directEvidence,directCompositionSupported};
