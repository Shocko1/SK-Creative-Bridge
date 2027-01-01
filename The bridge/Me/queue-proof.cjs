'use strict';
// An idle encoder may still have someone else's queued work. Never start, stop or
// clear a shared batch. If the saved queue or preferences cannot be proven, abstain.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),{createHash}=require('node:crypto');
function read(file,limit){
 const stats=fs.lstatSync(file);
 if(!stats.isFile()||stats.size>limit||stats.size===0)throw Error('AME_QUEUE_STATE_UNAVAILABLE');
 const bytes=fs.readFileSync(file);
 if(bytes.length!==stats.size)throw Error('AME_QUEUE_STATE_UNAVAILABLE');
 return bytes.toString('utf8').replace(/^\uFEFF/,'');
}
function verify(version,documents=path.join(os.homedir(),'Documents')){
 const m=/^(\d+)\.\d+(?:\.\d+){0,2}$/.exec(String(version));
 if(!m||Number(m[1])<26)throw Error('AME_VERSION_UNVERIFIED');
 const dir=path.join(documents,'Adobe','Adobe Media Encoder',m[1]+'.0');
 let xml,prefs;
 try{
  xml=read(path.join(dir,'batch.xml'),256*1024);
  prefs=read(path.join(dir,'AMEPrefs.xml'),8*1024*1024);
 }catch{throw Error('AME_QUEUE_STATE_UNAVAILABLE')}
 if(!/^\s*(?:<\?xml[^?]*\?>)?\s*<PremiereData Version="[0-9]+">\s*<BatchVersion>[0-9]+<\/BatchVersion>\s*<\/PremiereData>\s*$/.test(xml))
  throw Error('AME_SHARED_QUEUE_NOT_EMPTY');
 for(const name of ['StartWhenIdle','PrefKeyShutdownOnDoneQueue']){
  const key='<key>'+name+'</key>';
  if(prefs.split(key).length!==2||!new RegExp(key+'\\s*<false\\s*/>').test(prefs))throw Error('AME_UNSAFE_QUEUE_PREFERENCES');
 }
 return createHash('sha256').update(xml).digest('hex');
}
async function observe(host,version,expected,documents){
 const session=await host('mediaEncoder',{action:'encoder-status'});
 if(!session?.ok||!session.sessionId)throw Error(session?.code||'AME_STATUS_UNAVAILABLE');
 if(session.batchStatus!=='stopped')throw Error('AME_QUEUE_BUSY');
 const major=Number(String(version).split('.')[0]);
 const target=/^ame(?:-(\d+)(?:\.\d+)*)?(?:-[A-Za-z]{2}_[A-Za-z]{2})?$/i.exec(String(session.encoderTarget));
 if(!target||target[1]&&Number(target[1])!==major||session.appVersion&&session.appVersion!=='undefined'&&
    Number(String(session.appVersion).split('.')[0])!==major)throw Error('AME_VERSION_UNVERIFIED');
 const current={sessionId:session.sessionId,version,hash:verify(version,documents)};
 if(expected&&(current.sessionId!==expected.sessionId||current.hash!==expected.hash||version!==expected.version))throw Error('AME_QUEUE_CHANGED');
 return current;
}
module.exports={verify,observe};
