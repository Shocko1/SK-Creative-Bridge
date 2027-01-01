'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('fs'),os=require('os'),path=require('path');
const {Server}=require('../src/server.cjs');
test('authenticated refresh refuses mutation lock, then stops server and requests panel reload',async()=>{const root=fs.mkdtempSync(path.join(os.tmpdir(),'sk-refresh-'));let reloads=0;const s=new Server(root,async()=>({ok:true}),{onReload:()=>reloads++});try{await s.start();const headers={Authorization:'Bearer '+s.token,'Content-Type':'application/json',Connection:'close'},url='http://127.0.0.1:'+s.session.port;const release=s.store.lock();let r=await fetch(url+'/refresh',{method:'POST',headers,body:'{}'}).then(r=>r.json());assert.equal(r.code,'BRIDGE_LOCKED');assert.equal(reloads,0);release();r=await fetch(url+'/refresh',{method:'POST',headers,body:'{}'}).then(r=>r.json());assert.equal(r.refreshing,true);await new Promise(ok=>setTimeout(ok,200));assert.equal(reloads,1);assert(!fs.existsSync(s.sessionFile));}finally{await s.stop();fs.rmSync(root,{recursive:true,force:true});}});

test('panel unload during test-project close releases only its own lock before host callback',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'sk-close-'));let entered,finish;
 const started=new Promise(ok=>entered=ok),gate=new Promise(ok=>finish=ok);
 const s=new Server(root,async action=>{assert.equal(action,'closeTest');entered();await gate;return {ok:true};});
 let request,stopping;
 try{await s.start();const projectPath=path.join(root,'One time use things','test.prproj');fs.mkdirSync(path.dirname(projectPath));fs.writeFileSync(projectPath,'fixture');
 request=fetch('http://127.0.0.1:'+s.session.port+'/close-test',{method:'POST',headers:{Authorization:'Bearer '+s.token,'Content-Type':'application/json',Connection:'close'},body:JSON.stringify({projectPath})}).then(r=>r.json());
 await started;assert(fs.existsSync(path.join(s.store.runtime,'mutation.lock')));
 stopping=s.stop();assert(!fs.existsSync(path.join(s.store.runtime,'mutation.lock')));
 finish();assert.equal((await request).status,'success');await stopping;
 assert(!fs.existsSync(s.sessionFile));
 }finally{finish();if(request)await request.catch(()=>{});if(stopping)await stopping;await s.stop();fs.rmSync(root,{recursive:true,force:true});}
});
test('panel stop does not clear an unrelated mutation lock',async()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'sk-close-'));const s=new Server(root,async()=>({ok:true}));let release;
 try{await s.start();release=s.store.lock();await s.stop();assert(fs.existsSync(path.join(s.store.runtime,'mutation.lock')));release();release=null;}
 finally{if(release)release();await s.stop();fs.rmSync(root,{recursive:true,force:true});}
});

test('refresh closes a keep-alive response so the old socket cannot pin panel reload',async()=>{const root=fs.mkdtempSync(path.join(os.tmpdir(),'sk-refresh-idle-')),http=require('node:http'),agent=new http.Agent({keepAlive:true});let reloaded;const done=new Promise(r=>reloaded=r),s=new Server(root,async()=>({ok:true}),{onReload:reloaded});try{await s.start();const response=await new Promise((ok,no)=>{const q=http.request({hostname:'127.0.0.1',port:s.session.port,path:'/refresh',method:'POST',agent,headers:{Authorization:'Bearer '+s.token,'Content-Type':'application/json'}},r=>{let b='';r.on('data',c=>b+=c);r.on('end',()=>ok({connection:r.headers.connection,body:JSON.parse(b)}));});q.on('error',no);q.end('{}');});assert.equal(response.connection,'close');assert.equal(response.body.refreshing,true);await Promise.race([done,new Promise((_,no)=>{const t=setTimeout(()=>no(Error('reload pinned by idle socket')),1500);t.unref();})]);assert(!fs.existsSync(s.sessionFile));}finally{agent.destroy();await s.stop();fs.rmSync(root,{recursive:true,force:true});}});