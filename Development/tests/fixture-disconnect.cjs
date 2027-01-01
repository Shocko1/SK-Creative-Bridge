'use strict';
// Loaded only by the disposable parity test, in its own short-lived SDK child.
// Deliver a *real* host write, then lose this client before the parent receipt is committed.
if(!process.env.SK_TEST_HANDOFF_ID||!/^hybrid-[a-zA-Z0-9]+-handoff$/.test(process.env.SK_TEST_HANDOFF_ID))throw Error('ISOLATED_FIXTURE_REQUIRED');
const path=require('node:path');
const box=path.dirname(path.dirname(path.dirname(process.argv[1])));
const use=require('node:module').createRequire(path.join(box,'The bridge/shared/cli.cjs'));
const io=use('./transport.cjs'),original=io.request,{idFor}=use('./plans.cjs');
io.request=async function(app,route,body,...rest){
 const result=await original(app,route,body,...rest);
 if(route==='/timeline-items'&&body?.action==='linked-razor'&&body.operationId===idFor(process.env.SK_TEST_HANDOFF_ID,'cut')&&
    path.basename(body.target.projectPath)==='handoff.prproj'&&result.verified&&result.saveEvidence?.after?.sha256)process.exit(73);
 return result;
};
