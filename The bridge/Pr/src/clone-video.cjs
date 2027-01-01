'use strict';

const { target } = require('./editing.cjs');
const { atomic, read, hash } = require('./store.cjs');

function validate(request) {
  target(request);
  if (!['preview-clone-video', 'clone-video'].includes(request.action)) throw Error('INVALID_CLONE_ACTION');
  if (typeof request.nodeId !== 'string' || !request.nodeId || request.nodeId.length > 200 ||
      !Number.isFinite(request.start) || request.start < 0 || request.start > 21600 ||
      !Number.isInteger(request.videoTrack) || request.videoTrack < 0 || request.videoTrack > 63) {
    throw Error('INVALID_CLONE_TARGET');
  }
  if (request.action === 'clone-video' &&
      (typeof request.operationId !== 'string' || !request.operationId || request.operationId.length > 200 ||
       typeof request.previewRevision !== 'string' || !/^[a-f0-9]{64}$/.test(request.previewRevision))) {
    throw Error('CLONE_PREVIEW_AND_OPERATION_REQUIRED');
  }
}

function checked(result) {
  if (!result?.ok) throw Error(result?.code || 'CLONE_HOST_FAILED');
  return result;
}

async function execute(store, host, transport, request) {
  let release, file;
  try {
    validate(request);
    release = store.lock();
    const fingerprint = hash(request);
    if (request.action === 'clone-video') {
      file = store.journal(request.target, request.operationId);
      const old = read(file);
      if (old) {
        if (old.kind !== 'native-clone-video' || old.fingerprint !== fingerprint) throw Error('OPERATION_CONFLICT');
        if (old.status !== 'complete') throw Error('RECOVERY_REQUIRED');
        const verified = checked(await host('cloneVideoVerifyReplay', { target: request.target, copy: old.copy }));
        return { status: 'success', operationId: request.operationId, item: verified.item, verified: true, replayed: true };
      }
    }
    const prepared = checked(await host('cloneVideoPrepare', request));
    const { original, start, end } = prepared;
    const previewRevision = hash(prepared);
    if (request.action === 'preview-clone-video') {
      return {
        status: 'success', previewRevision, source: original.info, componentMatchNames: original.components.map(component => component.matchName),
        destination: { videoTrack: request.videoTrack, start, end },
      };
    }
    if (previewRevision !== request.previewRevision) throw Error('CLONE_PREVIEW_STALE');
    if (!transport.ready()) throw Error('UXP_PANEL_NOT_CONNECTED');

    const journal = { kind: 'native-clone-video', status: 'applying', fingerprint, request, prepared };
    atomic(file, journal);
    const worker = await transport.call('clone-video', {operationId:request.operationId,
      target: request.target, fromTrack: original.info.track, toTrack: request.videoTrack, index: prepared.sourceIndex,
      sourcePath: original.info.sourcePath, sourceTicks: original.allTicks, destinationTicks: prepared.destinationTicks,
    });
    if (!worker?.committed) throw Error('CLONE_NATIVE_COMMIT_NOT_VERIFIED');
    const verified = checked(await host('cloneVideoVerifyNew', {
      target: request.target, videoTrack: request.videoTrack, prepared,
    }));
    journal.copy = verified.copy;
    atomic(file, journal);
    journal.saveEvidence = checked(await host('save', { target: request.target })).saveEvidence || null;
    journal.status = 'complete';
    atomic(file, journal);
    return {
      status: 'success', operationId: request.operationId, item: verified.item, verified: true, replayed: false,
      ...store.report(request.target, request.operationId, { kind: journal.kind, request, item: verified.item }),
    };
  } catch (error) {
    const code = error.code || error.message;
    return { status: 'error', code, issuePath: store.error(code, error.message, { operationId: request?.operationId, journalPath: file }) };
  } finally {
    if (release) release();
  }
}

module.exports = { execute, validate };
