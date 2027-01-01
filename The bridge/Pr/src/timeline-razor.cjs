'use strict';

const { target } = require('./editing.cjs');
const { atomic, read, hash } = require('./store.cjs');

const action = 'linked-razor';
const optionalTransportErrors = new Set(['NATIVE_LINKED_RAZOR_UNAVAILABLE', 'UNKNOWN_UXP_ACTION', 'UXP_PANEL_NOT_CONNECTED']);

async function adapter(transport, target) {
  try {
    const support = await transport.call(action, { target, preview: true });
    return support?.available ? 'uxp-native' : 'qe-relink';
  } catch (error) {
    if (!optionalTransportErrors.has(error.code || error.message)) throw error;
    return 'qe-relink';
  }
}

function checked(result) {
  if (!result?.ok) throw Error(result?.code || 'RAZOR_HOST_FAILED');
  return result;
}

function validate(request) {
  target(request);
  if (![action, 'preview-linked-razor', 'resolve-linked-clips'].includes(request.action) ||
      typeof request.nodeId !== 'string' || !request.nodeId || request.nodeId.length > 200) throw Error('INVALID_RAZOR_TARGET');
  if (request.action === 'resolve-linked-clips') return;
  if (typeof request.ticks !== 'string' || !/^[1-9][0-9]{0,15}$/.test(request.ticks) ||
      !Number.isSafeInteger(Number(request.ticks))) throw Error('INVALID_RAZOR_TARGET');
  if (request.action === action &&
      (typeof request.operationId !== 'string' || !request.operationId || request.operationId.length > 200 ||
       typeof request.previewRevision !== 'string' || !/^[a-f0-9]{64}$/.test(request.previewRevision))) {
    throw Error('RAZOR_PREVIEW_REQUIRED');
  }
}

async function execute(store, host, transport, request) {
  let release, journalPath;
  try {
    validate(request);
    const apply = request.action === action;
    release = store.lock();
    if (request.action === 'resolve-linked-clips') {
      const linked = checked(await host('timelineRazorPrepare', request));
      return { status: 'success', ...linked };
    }
    const fingerprint = hash(request);
    if (apply) {
      journalPath = store.journal(request.target, request.operationId);
      const old = read(journalPath);
      if (old) {
        if (old.kind !== action || old.fingerprint !== fingerprint) throw Error('OPERATION_CONFLICT');
        if (old.status !== 'complete') throw Error('RECOVERY_REQUIRED');
        const verified = checked(await host('timelineRazorVerify', { target: request.target, prepared: old.prepared }));
        return { status: 'success', ...verified, adapter: old.prepared.adapter, verified: true, replayed: true, saved:true,saveEvidence:old.saveEvidence };
      }
    }

    const candidate = await adapter(transport, request.target);
    const prepared = checked(await host('timelineRazorPrepare', { ...request, adapter: candidate }));
    const backend=prepared.adapter;
    if(backend!=='qe-relink' && !(backend==='uxp-native' && candidate===backend))
      throw Error('RAZOR_ADAPTER_UNVERIFIED');
    const previewRevision = hash(prepared);
    if (!apply) {
      if(backend==='qe-relink'&&prepared.hostBuild){
        const comparison=checked(await host('timelineRazorCompare',{target:request.target,prepared}));
        if(comparison.match!==true)return {status:'error',code:'RAZOR_PREVIEW_STALE',dispatched:false,
          diagnostics:{beforeWrite:true,difference:comparison.difference}};
      }
      return {
        status: 'success', previewRevision, ticks: request.ticks, adapter: backend,
        seconds: Number(request.ticks) / 254016000000,
        items: prepared.selected.map(({ nodeId, type, track }) => ({ nodeId, type, track })),
      };
    }
    if (previewRevision !== request.previewRevision) throw Error('RAZOR_PREVIEW_STALE');

    const journal = { kind: action, status: 'applying', fingerprint, request, prepared };
    atomic(journalPath, journal);
    if (backend === 'uxp-native') {
      const native = await transport.call(action, {
        operationId:request.operationId, target: request.target, ticks: request.ticks, selected: prepared.selected,
      });
      if (!native?.committed) throw Error('NATIVE_LINKED_RAZOR_NOT_COMMITTED');
    } else {
      const changed=await host('timelineRazorQe', { target: request.target, prepared });
      if(changed?.code==='RAZOR_PREVIEW_STALE'&&changed.diagnostics?.beforeWrite===true){
        atomic(journalPath,{...journal,status:'rejected',dispatched:false,diagnostics:changed.diagnostics});
        return {status:'error',code:changed.code,dispatched:false,diagnostics:changed.diagnostics};
      }
      checked(changed);
    }
    const verified = checked(await host('timelineRazorVerify', { target: request.target, prepared }));
    const saved=checked(await host('save', { target: request.target }));
    atomic(journalPath, { ...journal, status: 'complete', saveEvidence:saved.saveEvidence });
    return { status: 'success', ...verified, adapter: backend, verified: true, saved:true, saveEvidence:saved.saveEvidence, replayed: false };
  } catch (error) {
    const code = error.code || error.message;
    return {
      status: 'error', code,
      issuePath: store.error(code, error.message, { operationId: request?.operationId, target:request?.target, journalPath }),
    };
  } finally {
    if (release) release();
  }
}

module.exports = { execute, validate };
