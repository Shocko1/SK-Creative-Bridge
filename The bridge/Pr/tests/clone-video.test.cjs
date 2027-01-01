'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');
const { execute } = require('../src/clone-video.cjs');
const { Store, hash } = require('../src/store.cjs');
const { cloneVideo } = require('../uxp/clone-video.js');

const target = { projectPath: 'F:/test.prproj', sequenceId: 'abc' };
const inTicks = '254016000000';
const outTicks = '508032000000';
const destinationTicks = '762048000000';
const sourcePath = 'F:/sample.mp4';
const sourceInfo = { nodeId: 'v1', type: 'video', track: 0, start: 0, end: 1, inPoint: 1, outPoint: 2, sourcePath };
const cloneInfo = { ...sourceInfo, nodeId: 'v2', track: 1, start: 3, end: 4 };
const original = {
  itemId: 'item',
  allTicks: ['0', inTicks, inTicks, outTicks],
  info: sourceInfo,
  components: [{ matchName: 'Motion', properties: [] }],
};
const prepared = { ok: true, original, baseline: [sourceInfo], sourceIndex: 0, start: 3, end: 4, destinationTicks };
const copy = { ...original, info: cloneInfo };

function fixture(t, runWorker) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sk-clone-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const store = new Store(root);
  const calls = [];
  const host = async (action, p) => {
    calls.push(action);
    if (action === 'cloneVideoPrepare') return prepared;
    if (action === 'cloneVideoVerifyNew') return { ok: true, item: cloneInfo, copy };
    if (action === 'cloneVideoVerifyReplay') {
      assert.equal(p.copy.info.nodeId, cloneInfo.nodeId);
      return { ok: true, item: cloneInfo };
    }
    assert.equal(action, 'save');
    return { ok: true };
  };
  const transport = {
    ready() { return true; },
    async call(action, request) {
      calls.push(action);
      assert.equal(action, 'clone-video');
      assert.deepEqual(request.sourceTicks, original.allTicks);
      assert.equal(request.destinationTicks, destinationTicks);
      return runWorker();
    },
  };
  const preview = { target, action: 'preview-clone-video', nodeId: 'v1', videoTrack: 1, start: 3 };
  const apply = { ...preview, action: 'clone-video', operationId: 'test', previewRevision: hash(prepared) };
  return { store, host, transport, calls, apply, preview };
}

test('clone uses an exact preview, verifies before saving, and replay does not mutate', async t => {
  const { store, host, transport, calls, apply, preview } = fixture(t, () => ({ committed: true }));
  const reviewed = await execute(store, host, transport, preview);
  assert.equal(reviewed.previewRevision, apply.previewRevision);
  assert.deepEqual(reviewed.componentMatchNames, ['Motion']);
  const result = await execute(store, host, transport, apply);
  assert.equal(result.item.nodeId, 'v2');
  assert.equal((await execute(store, host, transport, apply)).replayed, true);
  assert.deepEqual(calls, ['cloneVideoPrepare', 'cloneVideoPrepare', 'clone-video', 'cloneVideoVerifyNew', 'save', 'cloneVideoVerifyReplay']);
});

test('clone refuses stale previews and journals interrupted native actions without retry', async t => {
  const { store, host, transport, calls, apply } = fixture(t, () => { throw Error('The script object is no longer valid.'); });
  assert.equal((await execute(store, host, transport, { ...apply, previewRevision: 'a'.repeat(64) })).code, 'CLONE_PREVIEW_STALE');
  assert.equal((await execute(store, host, transport, apply)).code, 'The script object is no longer valid.');
  assert.equal((await execute(store, host, transport, apply)).code, 'RECOVERY_REQUIRED');
  assert.deepEqual(calls, ['cloneVideoPrepare', 'cloneVideoPrepare', 'clone-video']);
});

test('clone leaves an unverified native result unsaved and requires review before reuse', async t => {
  const { store, host, transport, calls, apply } = fixture(t, () => ({ committed: true }));
  const unverified = (action, payload) => action === 'cloneVideoVerifyNew'
    ? { ok: false, code: 'CLONE_CONTENT_NOT_PRESERVED' }
    : host(action, payload);
  assert.equal((await execute(store, unverified, transport, apply)).code, 'CLONE_CONTENT_NOT_PRESERVED');
  assert.equal((await execute(store, unverified, transport, apply)).code, 'RECOVERY_REQUIRED');
  assert.deepEqual(calls, ['cloneVideoPrepare', 'clone-video']);
});

function fakeUxp({ collision = false, transition = false } = {}) {
  const calls = [];
  const time = ticks => ({ ticks });
  const source = {
    async getStartTime() { return time('0'); },
    async getEndTime() { return time(inTicks); },
    async getInPoint() { return time(inTicks); },
    async getOutPoint() { return time(outTicks); },
    async getProjectItem() { return { getMediaFilePath: async () => sourcePath }; },
    async getSpeed() { return 1; },
    async isSpeedReversed() { return false; },
  };
  const occupied = { getStartTime: async () => time(destinationTicks), getEndTime: async () => time('1016064000000') };
  const tracks = [
    { getTrackItems: async () => [source] },
    { getTrackItems: async kind => ((kind === 1 && collision) || (kind === 2 && transition) ? [occupied] : []) },
  ];
  const sequence = { guid: '{ABC}', getVideoTrack: async index => tracks[index] };
  const api = {
    Constants: { TrackItemType: { CLIP: 1, TRANSITION: 2 } },
    Project: {
      getActiveProject: async () => ({
        path: 'F:\\test.prproj',
        getActiveSequence: async () => sequence,
        lockedAccess(callback) { calls.push('locked'); callback(); },
        executeTransaction(callback, label) {
          assert.equal(label, 'SK Clone Video');
          calls.push('transaction');
          callback({ addAction(action) { calls.push(action); } });
          return true;
        },
      }),
    },
    SequenceEditor: {
      getEditor() {
        return {
          createCloneTrackItemAction(item, offset, video, audio, alignToVideo, insert) {
            assert.equal(item, source);
            assert.deepEqual([offset.ticks, video, audio, alignToVideo, insert], [destinationTicks, 1, 0, true, false]);
            return 'native-clone';
          }
        };
      },
    },
    ClipProjectItem: { cast: async item => item },
    TickTime: { createWithTicks: time },
  };
  return { api, calls };
}

const workerRequest = { target, fromTrack: 0, toTrack: 1, index: 0, sourcePath, sourceTicks: original.allTicks, destinationTicks };

test('UXP clones one video item via native overwrite action on empty destination', async () => {
  const { api, calls } = fakeUxp();
  assert.deepEqual(await cloneVideo(api, workerRequest), { committed: true });
  assert.deepEqual(calls, ['locked', 'transaction', 'native-clone']);
});

test('UXP refuses destination clip, transition or changed source before transaction', async () => {
  for (const options of [{ collision: true }, { transition: true }]) {
    const { api, calls } = fakeUxp(options);
    await assert.rejects(cloneVideo(api, workerRequest), /CLONE_DESTINATION_OCCUPIED/);
    assert.deepEqual(calls, []);
  }
  const { api, calls } = fakeUxp();
  await assert.rejects(cloneVideo(api, { ...workerRequest, sourcePath: 'F:/other.mp4' }), /CLONE_SOURCE_CHANGED/);
  assert.deepEqual(calls, []);
});

test('CEP after-check refuses to certify changes to an existing or cloned item', () => {
  const file = path.join(__dirname, '../host/clone-video.jsx');
  let observed = [sourceInfo, cloneInfo];
  let observedCopy = {
    ...copy, allTicks: [destinationTicks, '1016064000000', inTicks, outTicks], links: [],
  };
  const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);
  const context = {
    PrBridgeTracks: { same, index: () => ({ v1: {}, v2: {} }) },
    PrBridgeHost: {
      target: () => ({ videoTracks: { numTracks: 2 }, audioTracks: { numTracks: 1 } }),
      all: () => observed,
    },
  };
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), context, { filename: file });
  const host = context.PrBridgeCloneVideo;
  host.detail = (_, id) => id === 'v1' ? original : observedCopy;
  const input = { target, videoTrack: 1, prepared: { ...prepared, videoCount: 2, audioCount: 1 } };
  assert.equal(host.verifyNew(input).item.nodeId, 'v2');
  observedCopy = { ...observedCopy, components: [] };
  assert.throws(() => host.verifyNew(input), /CLONE_CONTENT_NOT_PRESERVED/);
  observed = [{ ...sourceInfo, start: 2 }, cloneInfo];
  assert.throws(() => host.verifyNew(input), /CLONE_CHANGED_UNRELATED_TIMELINE_ITEMS/);
});
