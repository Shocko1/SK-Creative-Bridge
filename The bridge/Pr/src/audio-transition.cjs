'use strict';

const { target } = require('./editing.cjs');
const { atomic, read, hash } = require('./store.cjs');

function validate(request) {
  target(request);
  if(request.transitionName!==undefined&&!['Constant Power','Constant Gain','Exponential Fade'].includes(request.transitionName))throw Error('UNKNOWN_AUDIO_TRANSITION');
  if (!['preview', 'add', 'preview-remove', 'remove'].includes(request.action) ||
      typeof request.nodeId !== 'string' || !request.nodeId || request.nodeId.length > 200 ||
      !['start', 'end', 'center'].includes(request.edge) ||
      !Number.isInteger(request.frames) || request.frames < 1 || request.frames > 1200) {
    throw Error('INVALID_AUDIO_TRANSITION_REQUEST');
  }
  if (request.edge === 'center') {
    if (typeof request.adjacentNodeId !== 'string' || !request.adjacentNodeId ||
        request.adjacentNodeId.length > 200 || request.adjacentNodeId === request.nodeId || request.frames % 2) {
      throw Error('CENTER_AUDIO_TRANSITION_REQUIRES_TWO_CLIPS_AND_EVEN_FRAMES');
    }
  } else if (request.adjacentNodeId !== undefined) {
    throw Error('CENTER_AUDIO_TRANSITION_REQUIRES_CENTER_EDGE');
  }
  if (['add', 'remove'].includes(request.action) &&
      (typeof request.operationId !== 'string' || !request.operationId || request.operationId.length > 200 ||
       typeof request.previewRevision !== 'string' || !/^[0-9a-f]{64}$/.test(request.previewRevision))) {
    throw Error('AUDIO_TRANSITION_PREVIEW_AND_OPERATION_REQUIRED');
  }
}

function checked(result) {
  if (!result?.ok) {
    const error = Error(result?.code || 'AUDIO_TRANSITION_HOST_ERROR');
    error.diagnostics = result?.diagnostics;
    throw error;
  }
  return result;
}

async function execute(store, host, request) {
  let release, journalPath;
  try {
    validate(request);
    release = store.lock();
    const fingerprint = hash(request);
    const removal = ['preview-remove', 'remove'].includes(request.action);
    if (['add', 'remove'].includes(request.action)) {
      journalPath = store.journal(request.target, request.operationId);
      const existing = read(journalPath);
      if (existing) {
        if (existing.kind !== 'native-audio-transition' || existing.fingerprint !== fingerprint) throw Error('OPERATION_CONFLICT');
        if (existing.status !== 'complete') throw Error('RECOVERY_REQUIRED');
        const replay = checked(await host('audioTransitionVerify', {
          target: request.target, transition: existing.transition, clip: existing.prepared.clip, adjacent: existing.prepared.adjacent, removal
        }));
        return { status: 'success', transition: replay.transition, removed: removal, verified: true, replayed: true };
      }
    }
    const prepared = checked(await host('audioTransitionPrepare', request));
    const previewRevision = hash(prepared);
    if (['preview', 'preview-remove'].includes(request.action)) {
      return {
        status: 'success', previewRevision, clip: prepared.clip,
        transition: prepared.expected, adjacent: prepared.adjacent, removal, experimental: true
      };
    }
    if (request.previewRevision !== previewRevision) throw Error('STALE_AUDIO_TRANSITION_PREVIEW');

    const journal = { kind: 'native-audio-transition', status: 'applying', fingerprint, request, prepared };
    atomic(journalPath, journal);
    const result = checked(await host('audioTransitionApply', { ...request, prepared }));
    journal.transition = result.transition;
    atomic(journalPath, journal);
    journal.saveEvidence = checked(await host('save', { target: request.target })).saveEvidence || null;
    journal.status = 'complete';
    atomic(journalPath, journal);
    return {
      status: 'success', operationId: request.operationId, transition: journal.transition, removed: removal, verified: true, replayed: false,
      ...store.report(request.target, request.operationId, { kind: journal.kind, request, transition: journal.transition })
    };
  } catch (error) {
    const code = error.code || error.message;
    return {
      status: 'error', code,
      issuePath: store.error(code, error.message, {
        operationId: request?.operationId, journalPath, diagnostics: error.diagnostics
      })
    };
  } finally {
    if (release) release();
  }
}

module.exports = { execute, validate };
