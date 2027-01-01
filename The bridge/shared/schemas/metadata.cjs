'use strict';
// Disk here means user project or media files, excluding the SK operation journal.
// The Adobe hosts do not expose proof that the current global undo entry belongs to SK.
function classify(d){
 let mutatesDisk=d.access==='export';
 if(d.access==='edit'){
  if(d.scope==='launch')mutatesDisk=false;
  else if(d.topic==='history')mutatesDisk=true;
  else if(d.app==='ae')mutatesDisk=['create','save','close'].includes(d.verb);
  else mutatesDisk=!['open','focus-project','open-library','activate','set-proxy'].includes(d.verb);
 }
 return {undoable:false,mutatesDisk};
}
function index(schemas){
 const bindings={},native={
  pr:new Set(['state','health','refresh','uxp-claim','capabilities','batch-resume','inspect','preview','test-project','close-test','tracks-fixture']),
  ae:new Set(['author','operation','operations','capabilities','close-test','refresh','retire-empty-test'])
 };
 for(const d of Object.values(schemas)){
  const name=d.action.replace(/([a-z0-9])([A-Z])/g,'$1_$2').replace(/[.-]/g,'_').toLowerCase();
  if(!/^[a-z][a-z0-9_]*$/.test(name)||Object.hasOwn(bindings,name))throw Error('ACTION_BINDING_CONFLICT');
  bindings[name]=d.action;
  if(d.route.startsWith('/'))native[d.app==='me'?'pr':d.app].add(d.route.slice(1).split('?')[0]);
 }
 const routes=Object.fromEntries(Object.entries(native).map(([app,names])=>[app,[...names].sort()]));
 return {bindings,routes};
}
module.exports={classify,index};
