'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {test} = require('node:test');
const vm = require('node:vm');

const bridge = path.resolve(__dirname,'..');
class CompItem {constructor(id){this.id=id;}}
const source = fs.readFileSync(path.join(bridge,'panel.js'),'utf8');

async function launch({panel=false,lineage='clear', processError=null, host={}, evaluationFailures=0, evaluationTimeout=false, global={}, skip}={}) {
    const state = {started:0,stopped:0,refresh:0,evaluations:0,connected:false,status:{},listeners:{}};
    const engine=vm.createContext({app:host,CompItem,$:{global}});
    engine.$.evalFile=file=>path.basename(file)===skip?undefined:vm.runInContext(fs.readFileSync(file,'utf8'),engine,{filename:file});
    const requireForPanel = name=>{
        switch (path.basename(name)) {
        case 'process':
            return {platform:'win32',pid:4321,env:{SystemRoot:'C:\\Windows',LOCALAPPDATA:'C:\\Local'}};
        case 'child_process':
            return {execFile(file,args,options,done){
                assert.equal(path.basename(file),'powershell.exe');
                assert.ok(args.includes('-NonInteractive'));
                assert.match(args.at(-1),/\$currentProcess = 4321/);
                assert.match(args.at(-1),/aerender\(core\)/);
                assert.match(args.at(-1),/dynamiclinkmanager/);
                assert.match(args.at(-1),/CommandLine -match "\^\\s\*-m\\s\*\$"/);
                assert.equal(options.windowsHide,true);
                done(processError,lineage+'\r\n');
            }};
        case 'panel-client.cjs':return {async show(){state.panel=true;}};
        case 'server.cjs':
            return {AEServer:class {
                constructor(_root,_host,_store,_author,options) { assert.equal(options.appVersion,'27.0.0');state.host=_host; }
                async start() { state.started++; }
                async stop() { state.stopped++; }
            }};
        case 'store.cjs': return {};
        case 'refresh.cjs': return {installRefresh(){state.refresh++;}};
        default: return require(name);
        }
    };
    requireForPanel.cache = {};
    state.window = {
        AE_BRIDGE_ROOT:bridge,location:{},
        addEventListener(type,callback) { state.listeners[type]=callback; }
    };
    const context = {
        require:requireForPanel,window:state.window,document:{getElementById:()=>state.status},
        setTimeout(callback,delay) { return setImmediate(callback); },
        clearTimeout:clearImmediate,
        CSInterface:class {
            getExtensionID(){return 'local.editwithai.aftereffects.bridge.'+(panel?'panel':'startup');}
            getHostEnvironment() { return {appVersion:'27.0.0'}; }
            evalScript(script,callback) {
                if(script.includes('SKAfterEffectsPanelConnected')) {
                    state.connected = true;
                    callback('connected');
                    return;
                }
                state.evaluations++;
                if(evaluationTimeout) return;
                if(state.evaluations <= evaluationFailures) {
                    callback('EvalScript error.');
                    return;
                }
                callback(vm.runInContext(script,engine));
            }
        }
    };
    vm.runInNewContext(source,context,{filename:'panel.js'});
    for(let index=0; index<6; index++) await new Promise(resolve=>setImmediate(resolve));
    return state;
}

test('opening the visible panel connects as a client without hosting a server', async()=>{
    const s=await launch({panel:true,host:{isRenderEngine:false,isWatchFolder:false}});
    assert.equal(s.panel,true);assertInactive(s);s.listeners.beforeunload();assert.equal(s.stopped,0);
});
test('one hidden startup, one on-demand SK panel, no visible startup script calls',()=>{
 const xml=fs.readFileSync(path.join(bridge,'CSXS','manifest.xml'),'utf8');
 const items=xml.match(/<DispatchInfo>[\s\S]*?<\/DispatchInfo>/g)||[];
 assert.equal(items.length,2);
 const hidden=items.find(x=>x.includes('<Type>Custom</Type>')),panel=items.find(x=>x.includes('<Type>Panel</Type>'));
 assert.match(hidden,/<AutoVisible>false<\/AutoVisible>/);assert.match(hidden,/<StartOn>/);
 assert.match(panel,/<AutoVisible>true<\/AutoVisible>/);assert.match(panel,/<Menu>SK<\/Menu>/);
 assert.doesNotMatch(panel,/<StartOn>/);
 assert.match(xml,/<Menu>SK<\/Menu>/);assert.equal((xml.match(/<StartOn>/g)||[]).length,1);
 const wake=fs.readFileSync(path.join(bridge,'startup.jsx'),'utf8');assert.doesNotMatch(wake,/executeCommand|findMenuCommandId/);
 for(const mode of ['isRenderEngine','isWatchFolder','editor']){
  const log=[];const env={app:{[mode]:true,scheduleTask:()=>log.push('wake')},$:{global:{}}};
  vm.runInNewContext(wake,env);assert.equal(log.length,mode==='editor'?1:0);
 }
});
function assertInactive(state) {
    assert.equal(state.started,0);
    assert.equal(state.window.aeBridge,undefined);
    assert.equal(state.connected,false);
    assert.equal(state.refresh,0);
}

test('independent panel callbacks resolve the same global JSX dispatcher and preserve unknown dirty',async()=>{
    const host={version:'27.0x1',isRenderEngine:false,isWatchFolder:false,
        preferences:{getPrefAsLong:()=>1},project:{rootFolder:{},numItems:0,revision:2,get dirty(){throw Error('not exposed');}}};
    const session=await launch({host});
    const one=await session.host.state(),two=await session.host.state();
    assert.equal(one.appVersion,host.version);assert.equal(one.dirty,null);assert.equal(one.compId,null);
    host.project.activeItem=new CompItem(73);
    assert.equal((await session.host.state()).compId,73);
    host.project.activeItem={id:3};
    assert.equal((await session.host.state()).compId,null);
    assert.ok(one.documentInstance);assert.equal(one.documentInstance,two.documentInstance);
});

test('refresh replaces an old engine once and rejects a partial module reload',async()=>{
    const host={version:'27.0.1',isRenderEngine:false,isWatchFolder:false,preferences:{getPrefAsLong:()=>1},
        project:{rootFolder:{id:7},numItems:0,dirty:false,revision:3}};
    const global={SK_AE:{bundleVersion:'legacy',instance:'stale',command:()=>{throw Error('old dispatcher called');}}};
    const incomplete=await launch({host,global,skip:'masks.jsx'});
    await assert.rejects(incomplete.host.state(),/AE_MODULES_INCOMPLETE/);
    assert.equal(global.SK_AE,null);
    const fresh=await launch({host,global});
    const result=await fresh.host.state();
    assert.notEqual(result.documentInstance,'stale');
    assert.equal(global.SK_AE.moduleCount,12);
    assert.match(global.SK_AE.bundleVersion,/^[0-9a-f]{64}$/);
    const next=await launch({host,global});
    assert.equal((await next.host.state()).documentInstance,result.documentInstance);
    global.SK_AE.bundleVersion='earlier';
    await assert.rejects(next.host.state(),/AE_BUNDLE_MISMATCH/);
    const reloaded=await launch({host,global});
    assert.notEqual((await reloaded.host.state()).documentInstance,result.documentInstance);
});

test('a minimized interactive AE session starts after host initialization and stops on unload',async()=>{
    const state = await launch({host:{isRenderEngine:false,isWatchFolder:false,isUISuppressed:true},evaluationFailures:1});
    assert.equal(state.evaluations,2);
    assert.equal(state.started,1);
    assert.equal(state.refresh,1);
    assert.equal(state.connected,true);
    assert.equal(state.status.textContent,'Ready');
    state.listeners.beforeunload();
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(state.stopped,1);
});

test('a native render process never publishes an editing session regardless of AE flags',async()=>{
    const state = await launch({lineage:'render',host:{isRenderEngine:false,isWatchFolder:false}});
    assertInactive(state);
    assert.equal(state.evaluations,0);
    assert.equal(state.status.textContent,'Idle in the After Effects render engine');
});

test('AE render and Watch Folder modes never publish sessions even when Windows reports no render ancestor',async()=>{
    const engine = await launch({host:{isRenderEngine:true,isWatchFolder:false}});
    assertInactive(engine);
    assert.equal(engine.status.textContent,'Idle in the After Effects render engine');
    const watcher = await launch({host:{isRenderEngine:false,isWatchFolder:true}});
    assertInactive(watcher);
    assert.equal(watcher.status.textContent,'Idle in After Effects Watch Folder');
});

test('inaccessible or unrecognized host remains disconnected and shows the check that failed',async()=>{
    const lineageError = await launch({processError:Error('CIM unavailable')});
    assertInactive(lineageError);
    assert.equal(lineageError.status.textContent,'Error: AE_STARTUP_PROCESS_CHECK_FAILED');
    const missingFlags = await launch({host:{isRenderEngine:false}});
    assertInactive(missingFlags);
    assert.equal(missingFlags.status.textContent,'Error: AE_STARTUP_HOST_UNVERIFIED');
    const unavailable = await launch({evaluationTimeout:true});
    assertInactive(unavailable);
    assert.equal(unavailable.evaluations,3);
    assert.equal(unavailable.status.textContent,'Error: AE_STARTUP_HOST_UNVERIFIED: AE_EVAL_TIMEOUT');
});
