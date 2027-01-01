(function () {
    'use strict';
    const path = require('path'), fs = require('fs'), process = require('process'), cs = new CSInterface();
    const dir = window.AE_BRIDGE_ROOT || cs.getSystemPath(SystemPath.EXTENSION);
    const root = path.resolve(dir,'..','..');
    const status = document.getElementById('status');
    const author = {
        validate:plan=>loadAuthor().validate(plan),
        validateLayers:(layers,duration)=>loadAuthor().validateLayers(layers,duration),
        prepare:plan=>loadAuthor().prepare(plan),
        run:(...args)=>loadAuthor().run(...args)
    };
    function loadAuthor() {
        const file = path.join(dir,'author.cjs');
        delete require.cache[file];
        return require(file);
    }
    function evaluate(code,deadline=300000) {
        return new Promise((resolve,reject)=>{
            const timeout=setTimeout(()=>reject(Error('AE_EVAL_TIMEOUT')),deadline);
            cs.evalScript(code,result=>{
                clearTimeout(timeout);
                if(result === 'EvalScript error.') reject(Error('AE_EVAL_FAILED'));
                else resolve(result);
            });
        });
    }
    async function startupHostMode() {
        // Dynamic Link also loads CEP in its own process. Check its lineage before using AE.
        if (process.env.SK_AE_PREPARE_ID||process.env.SK_PROBE_ID) return 'render';
        if (process.platform === 'win32') {
            const {execFile} = require('child_process');
            const shell = path.join(process.env.SystemRoot || 'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
            const script = [
                '$ErrorActionPreference = "Stop"',
                '$currentProcess = '+process.pid,
                'for ($depth=0; $depth -lt 8 -and $currentProcess -gt 1; $depth++) {',
                '    $entry = Get-CimInstance Win32_Process -Filter ("ProcessId=" + $currentProcess)',
                '    if (!$entry) { if ($depth -eq 0) { throw "CEP process not found" }; break }',
                '    if ($entry.Name -match "^(aerender(core)?|dynamiclinkmanager)([.]exe)?$") { "render"; exit }',
                '    if ($entry.Name -ieq "AfterFX.exe" -and $entry.CommandLine -match "^\\s*-m\\s*$") { "render"; exit }',
                '    $currentProcess = $entry.ParentProcessId',
                '}',
                '"clear"'
            ].join('\n');
            const lineage = await new Promise((resolve,reject)=>{
                execFile(shell,['-NoProfile','-NonInteractive','-Command',script],{windowsHide:true,timeout:5000},(error,stdout)=>{
                    const result = typeof stdout === 'string' ? stdout.trim() : '';
                    if(error || !['clear','render'].includes(result)) reject(Error('AE_STARTUP_PROCESS_CHECK_FAILED'));
                    else resolve(result);
                });
            });
            if(lineage === 'render') return lineage;
        }
        const modeScript = '(function(){' +
            'if(app.isRenderEngine===true)return "render";' +
            'if(app.isWatchFolder===true)return "watchFolder";' +
            'if(app.isRenderEngine===false&&app.isWatchFolder===false)return "editor";' +
            'return "unknown";}());';
        let mode;
        for(let attempt=1;attempt<=3;attempt++) {
            try {
                mode = await evaluate(modeScript,4000);
                break;
            } catch (error) {
                if(attempt===3) throw Error('AE_STARTUP_HOST_UNVERIFIED: '+error.message);
                await new Promise(resolve=>setTimeout(resolve,500));
            }
        }
        if (!['editor','render','watchFolder'].includes(mode)) throw Error('AE_STARTUP_HOST_UNVERIFIED');
        return mode;
    }
    const literal = input=>JSON.stringify(input).replace(/\u2028/g,'\\u2028').replace(/\u2029/g,'\\u2029');
    const sourceFiles = ['src/layers.jsx','src/host.jsx','host/base.jsx','host/properties.jsx','host/keyframes.jsx',
        'host/project.jsx','host/compositions.jsx','host/layers.jsx','host/shapes.jsx','host/masks.jsx','host/text.jsx',
        'host/controls.jsx','host/effects-presets.jsx','host/timing.jsx','host/render-queue.jsx']
        .map(file=>path.join(dir,file));
    function version() {
        const hash=require('crypto').createHash('sha256');
        for (const file of sourceFiles) hash.update(fs.readFileSync(file));
        return hash.digest('hex');
    }
    const bundle=version();
    const loadStatements = sourceFiles.map(file=>'$.evalFile('+literal(file)+');').join('\n');
    let installedStamp;
    const host = {
        async command(action,input={}) {
            const stamp=sourceFiles.map(file=>fs.statSync(file).mtimeMs).join(':');
            if(stamp!==installedStamp){
                if (version()!==bundle) throw Error('AE_BUNDLE_CHANGED_RESTART_REQUIRED');
                // ExtendScript evalFile inherits its caller's scope. Load at top level and retain
                // the callable on $.global so it survives the next independent CEP callback.
                const loaded=await evaluate('try{'+
                    // A refresh reloads CEP, but AE keeps its ExtendScript engine. Rebuild the
                    // complete fixed module list and invalidate old document handles as a unit.
                    'if(!$.global.SK_AE || $.global.SK_AE.bundleVersion!=="'+bundle+'" || typeof $.global.SK_AE.command!=="function"){'+
                    '$.global.SK_AE=null;'+loadStatements+
                    'if(!$.global.SK_AE || $.global.SK_AE.moduleCount!==12)throw Error("AE_MODULES_INCOMPLETE");'+
                    'if(typeof skAfterEffectsHost!=="function"||typeof addMotionLayers!=="function")throw Error("AE_DISPATCHER_MISSING");'+
                    '$.global.SK_AE.command=skAfterEffectsHost;$.global.SK_AE.bundleVersion="'+bundle+'";}'+
                    '"loaded";}catch(error){$.global.SK_AE=null;String(error.message||error);}');
                if(loaded!=='loaded')throw Error('AE_HOST_LOAD_FAILED: '+loaded);
                if (version()!==bundle) throw Error('AE_BUNDLE_CHANGED_RESTART_REQUIRED');
                installedStamp=stamp;
            }
            const quickRead = action==='state' || action==='cameraTrackStatus' || action==='restoreCameraTrackSelection';
            const result = await evaluate('(function(){try{var sk=$.global.SK_AE;'+
                'if(!sk||sk.bundleVersion!=="'+bundle+'")return \'{"status":"error","code":"AE_BUNDLE_MISMATCH"}\';'+
                'return sk.command('+literal(action)+','+literal(input)+');'+
                '}catch(e){return "AE_HOST_EXCEPTION_"+String(e.line||0)+"_"+String(e.number||0);}}());',quickRead?8000:300000);
            if(!result||typeof result!=='string')throw Error('AE_EMPTY_HOST_RESPONSE');
            if(!result.startsWith('{'))throw Error(/^AE_HOST_EXCEPTION_\d+_-?\d+$/.test(result)?result:'AE_INVALID_HOST_RESPONSE');
            const response = JSON.parse(result);
            if (response.status !== 'success') {
                const code=response.code||'AE_COMMAND_FAILED';
                const detail=response.line&&!/^[A-Z0-9_]+$/.test(code)?
                    ' ['+action+' '+(response.file||'host.jsx')+' line '+response.line+']':'';
                throw Error(code+detail);
            }
            return response.result;
        },
        state() { return this.command('state'); },
        run(file) { return evaluate('$.evalFile('+literal(file)+'); "done";'); },
        closeTest(projectPath) { return this.command('closeTest',{projectPath}); }
    };
    let server, unloading = false;
    async function start() {
        const mode = await startupHostMode();
        if (unloading) return;
        if (mode !== 'editor') {
            status.textContent = mode === 'render' ? 'Idle in the After Effects render engine' : 'Idle in After Effects Watch Folder';
            return;
        }
        const extensionId=cs.getExtensionID();
        if(extensionId==='local.editwithai.aftereffects.bridge.panel' && !window.AE_DOCKED_FALLBACK){
            return require(path.join(dir,'src','panel-client.cjs')).show({
                cs,status,document,root,locked:()=>fs.existsSync(path.join(dir,'runtime','mutation.lock'))
            });
        }
        if(extensionId!=='local.editwithai.aftereffects.bridge.startup' &&
            !(extensionId==='local.editwithai.aftereffects.bridge.panel'&&window.AE_DOCKED_FALLBACK===true))
            throw Error('AE_EXTENSION_ID_UNRECOGNIZED');
        const serverFile = path.join(dir,'src','server.cjs');
        for(const name of ['retire-test.cjs','queue-gate.cjs','commands.cjs','schema.cjs','advanced-schema.cjs','motion.cjs','receipts.cjs','output.cjs','history.cjs','render.cjs','render-plan.cjs','render-sequence.cjs']){
            delete require.cache[path.join(dir,'src',name)];
        }
        delete require.cache[path.join(root,'The bridge','shared','workspace.cjs')];
        delete require.cache[serverFile];
        const {AEServer} = require(serverFile);
        const store = require(path.join(root,'The bridge','Pr','src','store.cjs'));
        const appVersion = cs.getHostEnvironment().appVersion;
        if(!process.env.LOCALAPPDATA)throw Error('LOCAL_APPDATA_MISSING');
        const sessionDirectory=path.join(process.env.LOCALAPPDATA,'EditWithAI','Ae');
        server = window.aeBridge = new AEServer(root,host,store,author,{appVersion,sessionDirectory,validateOwner:true,onReload:()=>window.location.reload()});
        await server.start();
        if (unloading) return;
        status.textContent = 'Ready';
        evaluate('$.global.SKAfterEffectsPanelConnected = true; "connected";').catch(()=>{});
        require(path.join(root,'The bridge','Pr','src','refresh.cjs')).installRefresh(document,{
            locked:()=>fs.existsSync(path.join(dir,'runtime','mutation.lock')),
            stop:()=>server.stop(),
            reload:()=>window.location.reload()
        });
    }
    const startup = start().catch(e=>{ status.textContent = 'Error: '+e.message; });
    window.addEventListener('beforeunload',()=>{
        unloading = true;
        startup.then(()=>server && server.stop()).catch(()=>{});
    });
})();
