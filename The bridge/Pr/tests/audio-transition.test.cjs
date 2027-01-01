'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const { execute } = require('../src/audio-transition.cjs');
const { Store } = require('../src/store.cjs');
const ticksPerSecond = 254016000000;
const frameTicks = ticksPerSecond / 25;
const tickTime = ticks => ({ ticks: String(ticks), seconds: ticks / ticksPerSecond });

function fixture(options = {}) {
  const clip = (nodeId, frames) => ({
    nodeId, start: tickTime(frames * frameTicks), end: tickTime((frames + 25) * frameTicks),
    inPoint: tickTime(5 * frameTicks), outPoint: tickTime(30 * frameTicks),
    getSpeed: () => 1, isSpeedReversed: () => false,
    projectItem: {
      getMediaPath: () => 'F:/media.wav',
      getOutPoint: () => tickTime((options.insufficient ? 30 : 100) * frameTicks)
    }
  });
  const audio = clip('a1', 25);
  const incoming = clip('a2', options.rightGap ? 51 : 50);
  const timeline = [
    { nodeId: audio.nodeId, type: 'audio', track: 0, start: 1, end: 2, disabled: false }
  ];
  if (options.center) {
    timeline.push({
      nodeId: incoming.nodeId, type: 'audio', track: 0,
      start: incoming.start.seconds, end: incoming.end.seconds, disabled: false
    });
  }
  const added = [];
  const calls = [];
  const qeClip = {
    type: 'Clip', start: audio.start, end: audio.end,
    addTransition(transition, atHead, duration) {
      calls.push({ transition, atHead, duration });
      if (options.noOp) return false;
      const [seconds, frames] = duration.split('.').map(Number);
      const length = seconds * ticksPerSecond + frames * frameTicks;
      const head = options.invert ? !atHead : atHead;
      let start = head ? Number(audio.start.ticks) : Number(audio.end.ticks) - length;
      if (options.center && !head) start = Number(audio.end.ticks) - length / 2;
      const item = {
        type: 'Transition', name: transition.name, start: tickTime(start), end: tickTime(start + length),
        remove(ripple, shift) {
          assert.equal(ripple, false);
          assert.equal(shift, false);
          added.splice(added.indexOf(item), 1);
        }
      };
      added.push(item);
    }
  };
  const qtrack = {
    get numItems() { return 1 + (options.domOnly ? 0 : added.length); },
    getItemAt(index) { return index === 0 ? qeClip : added[index - 1]; }
  };
  const audioTracks = { numTracks: 1 };
  if (options.domOnly || options.center) {
    audioTracks[0] = { get transitions() { return Object.assign(added.slice(), { numItems: added.length }); } };
  }
  const seq = { timebase: String(frameTicks), audioTracks, videoTracks: { numTracks: 0 } };
  const context = vm.createContext({
    qe: { project: { getAudioTransitionByName(name) { return { name }; } } },
    PrBridgeHost: {
      target: () => seq,
      all: () => timeline.map(item => ({ ...item })),
      info: clip => ({ ...timeline.find(item => item.nodeId === clip.nodeId) })
    },
    PrBridgeTracks: {
      index: () => ({ a1: { clip: audio, type: 'audio', track: 0 }, a2: { clip: incoming, type: 'audio', track: 0 } }),
      track: () => qtrack, qe: () => ({}), locked: () => !!options.locked,
      same: (left, right) => JSON.stringify(left) === JSON.stringify(right)
    }
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../host/audio-transition.jsx'), 'utf8'), context);
  const target = { projectPath: 'F:/sample.prproj', sequenceId: 's1' };
  const request = { action: 'preview', target, nodeId: audio.nodeId, edge: 'start', frames: 8 };
  return { adapter: context.PrBridgeAudioTransition, target, request, timeline, added, calls };
}

test('selects the exact QE audio clip and reads native Constant Power start and end in frames', () => {
  const f = fixture();
  for (const edge of ['start', 'end']) {
    const request = { ...f.request, edge };
    const prepared = f.adapter.prepare(request);
    assert.equal(prepared.nativeDuration, '0.08');
    const result = f.adapter.apply({ ...request, prepared });
    assert.equal(result.transition.name, 'Constant Power');
    assert.equal(result.transition.endTicks - result.transition.startTicks, 8 * frameTicks);
    assert.equal(result.transition.startTicks, (edge === 'start' ? 25 : 42) * frameTicks);
    const verified = f.adapter.verify({ target: f.target, clip: prepared.clip, transition: result.transition });
    assert.equal(verified.transition.endTicks, result.transition.endTicks);
  }
  assert.deepEqual(f.calls.map(call => call.atHead), [true, false]);
});

test('refuses occupied interval, adjacent clip, locked track and an overlong fade with no native calls', () => {
  const f = fixture();
  f.added.push({ type: 'Transition', name: 'Constant Gain', start: tickTime(25 * frameTicks), end: tickTime(30 * frameTicks) });
  assert.throws(() => f.adapter.prepare(f.request), /AUDIO_TRANSITION_REGION_OCCUPIED/);
  f.added.pop();
  f.timeline.push({ nodeId: 'neighbor', type: 'audio', track: 0, start: 0, end: 1 });
  assert.throws(() => f.adapter.prepare(f.request), /ADJACENT_AUDIO_REQUIRES_CROSSFADE/);
  assert.throws(() => fixture({ locked: true }).adapter.prepare(f.request), /TRACK_LOCKED/);
  assert.throws(() => f.adapter.prepare({ ...f.request, frames: 26 }), /AUDIO_TRANSITION_CLIP_TOO_SHORT_OR_DISABLED/);
  assert.equal(f.calls.length, 0);
});

test('prefers CEP track transitions when QE has not refreshed its clip list', () => {
  const f = fixture({ domOnly: true });
  const prepared = f.adapter.prepare(f.request);
  const result = f.adapter.apply({ ...f.request, prepared });
  assert.equal(result.transition.name, 'Constant Power');
  assert.equal(result.transition.startTicks, 25 * frameTicks);
  assert.equal(f.adapter.verify({ target: f.target, clip: prepared.clip, transition: result.transition }).ok, true);
});

test('fails native no-op and wrong-edge placement with exact observed geometry', () => {
  for (const option of ['noOp', 'invert']) {
    const f = fixture({ [option]: true });
    const prepared = f.adapter.prepare(f.request);
    assert.throws(() => f.adapter.apply({ ...f.request, prepared }), error =>
      /NATIVE_READBACK_MISMATCH/.test(error.message) &&
      error.diagnostics.observed.length === (option === 'invert' ? 1 : 0));
    assert.equal(f.calls.length, 1);
  }
});

test('requires fresh preview and journals uncertain outcomes without another native call', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sk-audio-transition-'));
  t.after(() => fs.rmSync(root, { force: true, recursive: true }));
  const store = new Store(root);
  const f = fixture({ noOp: true });
  let saves = 0;
  const host = async (action, payload) => {
    try {
      if (action === 'save') { saves++; return { ok: true }; }
      if (action === 'audioTransitionPrepare') return f.adapter.prepare(payload);
      if (action === 'audioTransitionApply') return f.adapter.apply(payload);
      if (action === 'audioTransitionVerify') return f.adapter.verify(payload);
      throw Error(action);
    } catch (error) { return { ok: false, code: error.message, diagnostics: error.diagnostics }; }
  };
  const preview = await execute(store, host, f.request);
  assert.equal(preview.status, 'success');
  const request = { ...f.request, action: 'add', operationId: 'test-transition', previewRevision: preview.previewRevision };
  const stale = await execute(store, host, { ...request, previewRevision: 'a'.repeat(64) });
  assert.equal(stale.code, 'STALE_AUDIO_TRANSITION_PREVIEW');
  assert.equal(f.calls.length, 0);
  const failed = await execute(store, host, request);
  assert.equal(failed.code, 'AUDIO_TRANSITION_NATIVE_READBACK_MISMATCH');
  const retry = await execute(store, host, request);
  assert.equal(retry.code, 'RECOVERY_REQUIRED');
  assert.equal(f.calls.length, 1);
  assert.equal(saves, 0);
});

test('successful journal replay rechecks the recorded native transition and never adds another', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sk-audio-transition-replay-'));
  t.after(() => fs.rmSync(root, { force: true, recursive: true }));
  const store = new Store(root);
  const f = fixture();
  let saves = 0;
  const methods = { audioTransitionPrepare: 'prepare', audioTransitionApply: 'apply', audioTransitionVerify: 'verify' };
  const host = async (action, payload) => {
    if (action === 'save') { saves++; return { ok: true }; }
    return f.adapter[methods[action]](payload);
  };
  const preview = await execute(store, host, f.request);
  const request = { ...f.request, action: 'add', operationId: 'test-transition', previewRevision: preview.previewRevision };
  assert.equal((await execute(store, host, request)).replayed, false);
  assert.equal((await execute(store, host, request)).replayed, true);
  assert.equal(saves, 1);
  assert.equal(f.calls.length, 1);
  f.added.pop();
  assert.equal((await execute(store, host, request)).code, 'AUDIO_TRANSITION_CHANGED_OR_MISSING');
  assert.equal(f.calls.length, 1);
});


test('centers exactly across adjacent clips and refuses a gap or insufficient audio handles', () => {
  const f = fixture({ center: true });
  const request = { ...f.request, edge: 'center', adjacentNodeId: 'a2' };
  const prepared = f.adapter.prepare(request);
  assert.equal(prepared.adjacent.nodeId, 'a2');
  assert.equal(prepared.expected.startTicks, 46 * frameTicks);
  assert.equal(prepared.expected.endTicks, 54 * frameTicks);
  const result = f.adapter.apply({ ...request, prepared });
  assert.equal(result.transition.startTicks, prepared.expected.startTicks);
  assert.equal(result.transition.endTicks, prepared.expected.endTicks);
  assert.throws(() => fixture({ center: true, rightGap: true }).adapter.prepare(request), /SAME_TRACK_CUT/);
  assert.throws(() => fixture({ center: true, insufficient: true }).adapter.prepare(request), /INSUFFICIENT_AUDIO_CROSSFADE_SOURCE_HANDLES/);
});

test('removes only the exact Constant Power row after preview and verifies a replay as absent', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sk-audio-transition-remove-'));
  t.after(() => fs.rmSync(root, { force: true, recursive: true }));
  const store = new Store(root);
  const f = fixture({ domOnly: true });
  const methods = { audioTransitionPrepare: 'prepare', audioTransitionApply: 'apply', audioTransitionVerify: 'verify' };
  const host = async (action, payload) => {
    if (action === 'save') return { ok: true };
    return f.adapter[methods[action]](payload);
  };
  const prepared = f.adapter.prepare(f.request);
  f.adapter.apply({ ...f.request, prepared });
  const end = { ...f.request, edge: 'end' };
  f.adapter.apply({ ...end, prepared: f.adapter.prepare(end) });
  assert.equal(f.added.length, 2);

  const preview = await execute(store, host, { ...f.request, action: 'preview-remove' });
  assert.equal(preview.status, 'success');
  const remove = { ...f.request, action: 'remove', previewRevision: preview.previewRevision, operationId: 'remove-exact' };
  const result = await execute(store, host, remove);
  assert.equal(result.status, 'success');
  assert.equal(result.removed, true);
  assert.equal(f.added.length, 1);
  assert.equal(Number(f.added[0].end.ticks), 50 * frameTicks);
  assert.equal((await execute(store, host, remove)).replayed, true);
});