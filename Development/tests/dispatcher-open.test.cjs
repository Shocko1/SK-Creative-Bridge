'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),path=require('node:path');
const {attach}=require('../../The bridge/shared/attach-project.cjs');
const scope={allowed:(v,permission)=>{assert.equal(permission,'read');return v}};
for(const app of ['pr','ae'])test(app+' safe warm attach uses a single open and verifies the path',async()=>{
 const project=path.resolve('test.'+(app==='pr'?'prproj':'aep'));
 let opens=0,active=null,unsavedDocument=true;
 const io={state:async()=>({connected:true,sessionId:'first',projectPath:active,readiness:unsavedDocument?'unsavedProject':'emptyProject'}),
  request:async(a,r,p)=>{if(p.action==='open'){opens++;active=project}return {ok:true,status:'success',unsavedDocument,projectPath:active}}};
 await assert.rejects(attach(app,project,io,scope),/ANOTHER_PROJECT_IS_OPEN/);
 unsavedDocument=false;active=project+'other';
 await assert.rejects(attach(app,project,io,scope),/ANOTHER_PROJECT_IS_OPEN/);
 assert.equal(opens,0);
 active=null;await assert.rejects(attach(app,project,io,scope,true),/QUIET_OPEN_REQUIRES_ACTIVE_PROJECT/);
 assert.equal(opens,0);assert.equal((await attach(app,project,io,scope)).attached,false);
 assert.equal((await attach(app,project,io,scope)).attached,true);
 assert.equal(opens,1);
});
