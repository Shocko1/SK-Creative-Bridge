'use strict';
const {target}=require('./editing.cjs');
async function execute(store,transport,p){let release;try{target(p);if(p.action!=='activate'||typeof p.expectedActiveSequenceId!=='string'||!p.expectedActiveSequenceId)throw Error('INVALID_SEQUENCE_NAVIGATION');if(!transport.ready())throw Error('UXP_PANEL_NOT_CONNECTED');release=store.lock();return {status:'success',...await transport.call('activate-sequence',p)};}catch(e){return {status:'error',code:e.message};}finally{if(release)release();}}
module.exports={execute};
