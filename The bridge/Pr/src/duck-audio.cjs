'use strict';
// Speech spans are absolute sequence ticks, excluding display timecode. Level
// keys live in the clip's source-time domain. Only straight playback is safe.
const {hash}=require('./store.cjs');
const perMs=254016000n, capacity=4000,chunkSize=2000;
function check(x,code){if(!x)throw Error(code)}
function tick(x){
 check(typeof x==='string'&&/^(0|[1-9]\d{0,17})$/.test(x),'INVALID_DUCK_TICKS');return BigInt(x);
}
const max=(a,b)=>a>b?a:b,min=(a,b)=>a<b?a:b;
function timing(o){
 const value=(key,def,lo)=>{
  const v=o[key]===undefined?def:o[key];
  check(Number.isSafeInteger(v)&&v>=lo&&v<=60000,'INVALID_DUCK_TIMING');return BigInt(v)*perMs;
 };
 check(Number.isFinite(o.reductionDb)&&o.reductionDb>=.1&&o.reductionDb<=60,'INVALID_DUCK_REDUCTION');
 return {attack:value('attackMs',120,1),hold:value('holdMs',120,0),release:value('releaseMs',350,1),
    merge:value('mergeGapMs',200,0),multiplier:10**(-o.reductionDb/20)};
}
function control(info){
 const c=info.clip;
 check(c.type==='audio'&&!c.disabled&&!info.transition&&!info.locked&&
   info.marks.speed===1&&!info.marks.reversed,'DUCK_REQUIRES_UNLOCKED_STRAIGHT_AUDIO');
 const rows=info.marks.components.map((v,i)=>({v,i})).filter(({v})=>
  /^(Internal Volume (?:Stereo|Mono)|AE\.ADBE Audio Volume)$/.test(v.matchName));
 check(rows.length===1,'VOLUME_COMPONENT_UNVERIFIED');
 const {i,v}=rows[0],levels=v.properties.map((p,j)=>({p,j})).filter(({p})=>p.name==='Level');
 check(levels.length===1,'VOLUME_LEVEL_UNVERIFIED');
 return {componentIndex:i,expectedMatchName:v.matchName,propertyIndex:levels[0].j,propertyName:'Level'};
}
function dialogue(p,info){
 check((p.intervals!==undefined)!==(p.dialogueTrack!==undefined),'CHOOSE_INTERVALS_OR_DIALOGUE_TRACK');
 let raw=p.intervals;
 if(p.dialogueTrack!==undefined){
  check(Number.isInteger(p.dialogueTrack)&&p.dialogueTrack>=0&&p.dialogueTrack!==info.clip.track,'INVALID_DIALOGUE_TRACK');
  raw=JSON.parse(info.baseline).filter(v=>v.type==='audio'&&v.track===p.dialogueTrack&&!v.disabled);
 }
 check(Array.isArray(raw)&&raw.length>0&&raw.length<=10000,'DIALOGUE_INTERVALS_REQUIRED');
 return raw.map(v=>{
  const a=tick(v?.startTicks),b=tick(v?.endTicks);check(a<b,'INVALID_DUCK_RANGE');return {a,b};
 }).sort((x,y)=>x.a===y.a?0:x.a<y.a?-1:1);
}
function make(info,p,view){
 const identity=control(info);
 const {attack,hold,release,merge,multiplier}=timing(p),speech=dialogue(p,info);
 const c=info.clip,start=tick(c.startTicks),end=tick(c.endTicks),input=tick(c.inPointTicks),out=tick(c.outPointTicks);
 check(end>start&&end-start===out-input,'SOURCE_TIME_MAPPING_UNVERIFIED');
 check(view.supported&&Array.isArray(view.keys)&&typeof view.varying==='boolean','KEYS_UNSUPPORTED');
 const existing=view.keys.map(k=>({x:tick(k.ticks),value:k.value}));
 const validLevel=v=>Number.isFinite(v)&&v>=0&&v<=1.00001;
 check(validLevel(view.sample)&&existing.every((k,i)=>validLevel(k.value)&&(!i||existing[i-1].x<k.x))&&
  (view.varying?existing.length>0:existing.length===0),'VOLUME_STATE_UNVERIFIED');
 const groups=[];
 for(const s of speech){
  const prev=groups.at(-1);
  if(prev&&s.a-prev.b<=max(merge,attack+hold+release))prev.b=max(prev.b,s.b);
  else groups.push({...s});
 }
 const keys=[],ranges=[];
 const toSource=t=>input+t-start;
 for(const {a,b} of groups){
  const pre=a-attack,recover=b+hold,post=recover+release;
  if(post<=start||pre>=end)continue;
  const lo=max(start,pre),hi=min(end,post),first=toSource(lo),last=toSource(hi);
  const before=existing.filter(k=>k.x<=first).at(-1),after=existing.find(k=>k.x>=last);
  check(!existing.some(k=>k.x>first&&k.x<last),'DUCK_EXISTING_KEYS_PROTECTED');
  // Bracketing keys with unequal levels do not prove a flat underlying volume.
  check(!before||!after||before.value===after.value,'DUCK_EXISTING_CURVE_PROTECTED');
  const base=before?.value??after?.value??view.sample;
  check(base>0,'SILENT_CLIP_LEVEL');
  const factor=t=>t<a?1+(multiplier-1)*Number(t-pre)/Number(attack):
   t<=recover?multiplier:multiplier+(1-multiplier)*Number(t-recover)/Number(release);
  const points=[...new Set([lo,a,recover,hi].filter(x=>x>=lo&&x<=hi))];
  for(const t of points){
   const x=toSource(t),level=base*factor(t),old=existing.find(k=>k.x===x);
   check(x>=input&&x<=out&&validLevel(level),'VOLUME_RANGE_INVALID');
   if(old){check(Math.abs(level-old.value)<1e-8,'DUCK_EXISTING_KEYS_PROTECTED');continue}
   keys.push({ticks:String(x),value:level});
  }
  ranges.push({startTicks:String(lo),endTicks:String(hi)});
 }
 check(keys.length,'NO_DUCK_INTERSECTION');
 check(keys.length+existing.length<=capacity,'SPLIT_AUDIO_AUTOMATION');
 const parts=[];
 for(let i=0;i<keys.length;i+=chunkSize)parts.push(keys.slice(i,i+chunkSize));
 const revision=hash({identity,keys,intervals:speech.map(i=>[String(i.a),String(i.b)]),track:p.dialogueTrack,
  reductionDb:p.reductionDb,attack:String(attack),hold:String(hold),release:String(release),merge:String(merge)});
 return {identity,parts,keys,revision,summary:{mode:'clip-level-automation',nodeId:c.nodeId,keyCount:keys.length,
  groupCount:ranges.length,intervalCount:speech.length,retained:existing.length,reductionDb:p.reductionDb,
  batchCount:parts.length,startTicks:ranges[0].startTicks,endTicks:ranges.at(-1).endTicks},ranges};
}
function verify(before,after,added){
 const expected=new Map([...before.keys,...added].map(k=>[k.ticks,k.value]));
 check(after.varying&&after.keys.length===expected.size,'DUCK_KEY_COUNT_MISMATCH');
 for(const k of after.keys){
  check(expected.has(k.ticks)&&Math.abs(expected.get(k.ticks)-k.value)<=1e-5,'DUCK_KEY_VALUE_MISMATCH');
  expected.delete(k.ticks);
 }
 check(!expected.size,'DUCK_KEYS_MISSING');
}
module.exports={make,control,verify};
