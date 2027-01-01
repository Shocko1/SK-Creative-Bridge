'use strict';
const path=require('node:path'),fs=require('node:fs');
const receipts=require('./receipts.cjs');

function requireIdle(state){
 if(state.renderQueueState==='busy')throw Error('AE_RENDER_QUEUE_BUSY');
 if(state.renderQueueState!=='idle'||!Number.isSafeInteger(state.renderQueueItems)||state.renderQueueItems<0)
  throw Error('AE_RENDER_QUEUE_UNKNOWN');
}
function pin(state,requested){
 const {documentInstance,revision,projectPath}=state;
 if(!projectPath||typeof documentInstance!=='string'||!documentInstance||
    !Number.isSafeInteger(revision)||revision<1||typeof state.dirty!=='boolean')throw Error('PROJECT_IDENTITY_UNKNOWN');
 if(path.resolve(projectPath).toLowerCase()!==path.resolve(requested.projectPath).toLowerCase())
  throw Error('PROJECT_TARGET_MISMATCH');
 if(requested.documentInstance!==undefined&&documentInstance!==requested.documentInstance)
  throw Error('PROJECT_INSTANCE_CHANGED');
 if(requested.expectedRevision!==undefined&&revision!==requested.expectedRevision)
  throw Error('PROJECT_REVISION_MISMATCH');
 requireIdle(state);
 return {projectPath:requested.projectPath,documentInstance,expectedRevision:revision};
}

// No client can opt out of the native queue checks. Legacy clients without
// an identity bind to the first observation under the operation lock.
async function saveAndClose(server,binding,initial,previousFile){
 pin(initial,binding);
 const {projectPath,documentInstance,expectedRevision}=binding;
 const prior=await receipts.signature(projectPath);
 if(!prior||prior.sha256!==previousFile?.sha256||prior.mtimeMs!==previousFile.mtimeMs)
  throw Error('AE_PROJECT_FILE_CHANGED');
 const current=await server.state();
 pin(current,binding);
 const saved=await server.host.command('saveForClose',binding);
 const sig=await receipts.signature(projectPath);
 if(!sig||sig.size!==saved.bytes||saved.dirty!==false||saved.revision!==expectedRevision||
    saved.documentInstance!==documentInstance||!Number.isFinite(saved.modified)||
    !saved.projectPath||path.resolve(saved.projectPath).toLowerCase()!==path.resolve(projectPath).toLowerCase()||
    ((current.dirty||initial.dirty||saved.priorDirty)&&sig.sha256===prior.sha256))
  throw Error('AE_PROJECT_SAVE_UNVERIFIED');
 const after=await server.state();
 pin(after,binding);
 if(after.dirty!==false)throw Error('PROJECT_CHANGED_AFTER_SAVE');
 const final=fs.statSync(projectPath);
 if(final.size!==sig.size||final.mtimeMs!==sig.mtimeMs)throw Error('AE_PROJECT_FILE_CHANGED');
 const closed=await server.host.command('closeSaved',{...binding,bytes:saved.bytes,modified:saved.modified});
 if(closed?.closed!==true)throw Error('AE_CLOSE_UNVERIFIED');
 return {...saved,...closed};
}
module.exports={pin,requireIdle,saveAndClose};
