'use strict';
const { target } = require('./editing.cjs');
const { atomic, read, hash } = require('./store.cjs');

function checked(value) {
  if (!value?.ok) throw Error(value?.code || 'RIPPLE_HOST_FAILED');
  return value;
}

function validate(p) {
  target(p);
  const apply = p.action === 'ripple-delete';
  if (!apply && p.action !== 'preview-ripple-delete') throw Error('INVALID_RIPPLE_ACTION');
  if (!Array.isArray(p.nodeIds) || p.nodeIds.length < 1 || p.nodeIds.length > 100 ||
      p.nodeIds.some(id => typeof id !== 'string' || !id || id.length > 200) ||
      new Set(p.nodeIds).size !== p.nodeIds.length) throw Error('INVALID_NODE_IDS');
  if (apply && (typeof p.operationId !== 'string' || !p.operationId || p.operationId.length > 200 ||
      typeof p.previewRevision !== 'string' || !/^[a-f0-9]{64}$/.test(p.previewRevision))) throw Error('RIPPLE_PREVIEW_REQUIRED');
  return apply;
}

async function execute(store, host, transport, p) {
  let release, file;
  try {
    const apply = validate(p);
    release = store.lock();
    const fingerprint = hash(p);
    if (apply) {
      file = store.journal(p.target, p.operationId);
      const prior = read(file);
      if (prior) {
        if (prior.kind !== 'ripple-delete' || prior.fingerprint !== fingerprint) throw Error('OPERATION_CONFLICT');
        if (prior.status !== 'complete') throw Error('RECOVERY_REQUIRED');
        const verified = checked(await host('rippleVerify', { target:p.target, prepared:prior.prepared }));
        return {status:'success', ...verified, verified:true, replayed:true};
      }
    }
    const prepared = checked(await host('ripplePrepare', p));
    const previewRevision = hash(prepared);
    if (apply && previewRevision !== p.previewRevision) throw Error('STALE_RIPPLE_PREVIEW');
    const availability = await transport.call('ripple-delete', {target:p.target, preview:true});
    if (!availability?.available) throw Error('NATIVE_RIPPLE_UNAVAILABLE');
    if (!apply) return {status:'success', previewRevision, start:prepared.start, end:prepared.end,
      removed:prepared.selected, shifted:prepared.shifted, seconds:prepared.seconds};
    const afterCheck = checked(await host('ripplePrepare', p));
    if (hash(afterCheck) !== previewRevision) throw Error('STALE_RIPPLE_PREVIEW');
    const journal = {kind:'ripple-delete', status:'applying', fingerprint, request:p, prepared};
    atomic(file, journal);
    const native = await transport.call('ripple-delete', {operationId:p.operationId,target:p.target, items:prepared.nativeItems});
    if (!native?.committed) throw Error('NATIVE_RIPPLE_NOT_COMMITTED');
    const verified = checked(await host('rippleVerify', {target:p.target, prepared}));
    journal.saveEvidence = checked(await host('save', {target:p.target})).saveEvidence || null;
    journal.status = 'complete';
    atomic(file, journal);
    return {status:'success', ...verified, verified:true, replayed:false};
  } catch (error) {
    const code = error.code || error.message;
    return {status:'error', code, issuePath:store.error(code,error.message,{operationId:p?.operationId,journalPath:file})};
  } finally {
    if (release) release();
  }
}
module.exports = { execute, validate };

