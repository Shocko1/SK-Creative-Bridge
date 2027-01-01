'use strict';
// The session stays private to this Windows user. Each request carries exactly
// one independent credential. Never trust a scope supplied by the caller.
const crypto=require('crypto');
function rules(app) {
 const map=Object.create(null);
 for(const d of Object.values(require('./schemas/catalog.cjs').schemas)){
  if((d.app==='me'?'pr':d.app)!==app||!d.route.startsWith('/'))continue;
  const key=d.route.split('?')[0]+' '+(d.verb||'');
  if(map[key]&&map[key]!==d.access)throw Error('AMBIGUOUS_WIRE_SCOPE');
  map[key]=d.access;
 }
 // Only explicitly identified non-mutating operations get read credentials.
 if(app==='pr')Object.assign(map,{'/capabilities ':'read','/inspect ':'read','/uxp-claim ':'read'});
 else Object.assign(map,{'/capabilities ':'read','/operations inspect':'read','/operations list':'read','/render ':'export','/preview ':'export',
    '/composition queueInMediaEncoder':'export','/layer cameraTrackStatus':'read','/project previewRemoveFootage':'read'});
 return map;
}
const keys={read:'token',edit:'editToken',export:'exportToken'};
function protect(session,app){
 session.scopeVersion=1;
 session.scopeRules=rules(app);
 for(const k of ['editToken','exportToken'])session[k]=crypto.randomBytes(32).toString('hex');
 return session;
}
function scopeFor(session,endpoint,payload){
 if(payload===undefined)return 'read';
 const path=endpoint.split('?')[0];
 // Fixed render endpoints select their handler by route alone.
 if(session.scopeRules?.[path+' ']==='export')return 'export';
 const action=typeof payload?.action==='string'?payload.action:'';
 // Unknown commands require editing access even if their names look read-only.
 const value=session.scopeRules?.[path+' '+action];
 return value==='read'||value==='export'?value:'edit';
}
function tokenFor(session,route,payload){
 if(!session.scopeVersion)return session.token;
 const key=keys[scopeFor(session,route,payload)];
 if(session.scopeVersion!==1||!session.scopeRules||!/^[0-9a-f]{64}$/.test(session[key]))throw Error('INVALID_SESSION_SCOPE');
 return session[key];
}
function authenticate(session,legacy,headers){
 if(headers.origin!==undefined||typeof headers.authorization!=='string')return null;
 const supplied=Buffer.from(headers.authorization);
 const equal=k=>{
  if(typeof k!=='string')return false;
  const expected=Buffer.from('Bearer '+k);
  return supplied.length===expected.length&&crypto.timingSafeEqual(supplied,expected);
 };
 // Only isolated pre-registration test servers can have no published scopes.
 if(!session?.scopeVersion)return equal(legacy)?'test':null;
 if(session.scopeVersion!==1)return null;
 for(const [scope,key] of Object.entries(keys))if(equal(session[key]))return scope;
 return null;
}
function permits(session,scope,route,payload){
 return scope==='test'&&!session?.scopeVersion||!!scope&&scope===scopeFor(session,route,payload);
}
module.exports={protect,scopeFor,tokenFor,authenticate,permits,rules};
