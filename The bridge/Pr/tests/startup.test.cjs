'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {test}=require('node:test');
const vm=require('node:vm');

const bridge=path.resolve(__dirname,'..');
const source=fs.readFileSync(path.join(bridge,'panel.js'),'utf8');
const panelId='local.editwithai.premiere.bridge.panel';
const startupId='local.editwithai.premiere.bridge.startup';
test('background startup stays hidden and only the dockable panel paints when requested',()=>{
 const xml=fs.readFileSync(path.join(bridge,'CSXS','manifest.xml'),'utf8');
 const items=xml.match(/<DispatchInfo>[\s\S]*?<\/DispatchInfo>/g)||[];
 assert.equal(items.length,2);
 const hidden=items.find(x=>x.includes('<Type>Custom</Type>')),panel=items.find(x=>x.includes('<Type>Panel</Type>'));
 assert.match(hidden,/<AutoVisible>false<\/AutoVisible>/);assert.match(hidden,/<StartOn>/);
 assert.match(panel,/<AutoVisible>true<\/AutoVisible>/);assert.match(panel,/<Menu>SK<\/Menu>/);
 assert.doesNotMatch(panel,/<StartOn>/);
});

async function launch(extensionId,connected,backgroundStartup=true,late=false){
  const opened=[],calls=[],hostScripts=[];
  const status={};
  let starts=0,stops=0,refresh,acceptHost,bridgeHost,readHealth;
  const mockRequire=module=>{
    if(module==='fs')return {existsSync:filename=>!filename.endsWith('mutation.lock'),statSync:filename=>({mtimeMs:1})};
    switch(path.basename(module)){
    case 'client.cjs':return {request:async route=>{
      calls.push(route);
      if(route==='/health')return connected?{status:'success',appVersion:'27.0.0'}:null;
      return {status:'success'};
    }};
    case 'server.cjs':return {Server:class {
      constructor(_root,host,options){bridgeHost=host;readHealth=options.dispatchHealth;}
      async start(){connected=true;starts++;}
      async stop(){connected=false;stops++;}
    }};
    case 'api-ui.cjs':return {install(){}};
    case 'api-store.cjs':return {};
    case 'refresh.cjs':return {installRefresh(document,options){refresh=options;}};
    default:return require(module);
    }
  };
  mockRequire.cache={};
  const listeners={};
  const window={
    PR_BRIDGE_ROOT:bridge,PR_BRIDGE_STARTUP:backgroundStartup,location:{reload(){}},
    addEventListener(event,listener){listeners[event]=listener;}
  };
  const context={
    require:mockRequire,window,setTimeout:(fn,ms)=>late&&ms===10000?setImmediate(fn):setTimeout(fn,ms),clearTimeout,document:{getElementById:()=>status},
    CSInterface:class {
      getExtensionID(){return extensionId;}
      getHostEnvironment(){return {appVersion:'27.0.0'};}
      requestOpenExtension(id){opened.push(id);}
      evalScript(script,callback){hostScripts.push(script);if(late)acceptHost=callback;else callback('loaded');}
    }
  };
  vm.runInNewContext(source,context,{filename:'panel.js'});
  await new Promise(resolve=>setImmediate(resolve));
  if(late)await new Promise(resolve=>setImmediate(resolve));
  return {opened,calls,hostScripts,status,refresh,listeners,acceptHost,bridgeHost,readHealth,get starts(){return starts;},get stops(){return stops;}};
}

test('invisible startup loads the host and starts the single server without opening the visible SK panel',async()=>{
  const state=await launch(startupId,false);
  assert.equal(state.starts,1);
  assert.deepEqual(state.opened,[]);
  assert.match(state.status.textContent,/^Ready/);
  assert.ok(state.hostScripts.some(script=>script.includes('project.jsx')));
  assert.ok(state.hostScripts.some(script=>script.includes('timeline-items.jsx')));
  state.listeners.beforeunload();
  assert.equal(state.stops,1);
});

test('visible SK panel uses the existing server and requests a guarded remote refresh',async()=>{
  const state=await launch(panelId,true);
  assert.equal(state.starts,0);
  assert.deepEqual(state.opened,[]);
  assert.match(state.status.textContent,/^Ready/);
  await state.refresh.stop();
  assert.deepEqual(state.calls,['/health','/health','/refresh']);
  assert.equal(state.stops,0);
  assert.equal(state.listeners.beforeunload,undefined);
});

test('older registered panel can continue owning its server until the new installation is registered',async()=>{
  const state=await launch(panelId,false,false);
  assert.equal(state.starts,1);
  assert.deepEqual(state.opened,[]);
  assert.ok(state.refresh);
});

test('startup preserves an already active bridge session',async()=>{
  const state=await launch(startupId,true);
  assert.equal(state.starts,0);
  assert.deepEqual(state.opened,[]);
  assert.match(state.status.textContent,/already active/);
});

test('delayed Home loader keeps diagnostics available and rejects edits until the original callback',async()=>{
  const state=await launch(startupId,false,true,true);
  assert.equal(state.starts,1);
  assert.equal(state.readHealth().hostIssue,'PREMIERE_SCRIPTING_TIMEOUT');
  await assert.rejects(state.bridgeHost('projectCloseSaved',{}),{code:'PREMIERE_SCRIPTING_TIMEOUT'});
  assert.equal(state.hostScripts.length,1);
  state.acceptHost('loaded');
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(state.readHealth().hostIssue,null);
  assert.equal(state.hostScripts.length,1);
  assert.match(state.status.textContent,/^Ready/);
});

test('missing Premiere reply after a read is typed and leaves no pending mutation',async()=>{
  const {dispatcher}=require('../src/dispatch.cjs');
  const d=dispatcher(()=>new Promise(()=>{}),{readTimeout:3,probeAfter:2});
  await assert.rejects(d.run('state',{}),{code:'EDITOR_STATE_TIMEOUT'});
  await assert.rejects(d.run('projectStatus',{}),{code:'HOST_REPLY_UNCERTAIN'});
  assert.deepEqual(d.health(),{busy:null,fault:null});
});
