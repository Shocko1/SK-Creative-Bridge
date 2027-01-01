'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const { razor } = require('../uxp/timeline-razor.js');
const { execute } = require('../src/timeline-razor.cjs');

const cut = '254016000000';
const half = Number(cut) / 2;
const target = { projectPath: 'F:\\Test.prproj', sequenceId: 'S' };
const request = { action: 'preview-linked-razor', target, nodeId: 'v', ticks: cut };
const readHost = file => fs.readFileSync(path.join(__dirname, '..', 'host', file), 'utf8');

function clip(id, peers, start, end, sourceIn) {
  const time = ticks => ({ ticks: String(ticks), seconds: ticks / Number(cut) });
  return {
    nodeId: id, name: 'Test', start: time(start), end: time(end), inPoint: time(sourceIn),
    outPoint: time(sourceIn + end - start), components: { numItems: 0 },
    projectItem: { nodeId: 'source-1', getMediaPath: () => 'F:\\Fixture.mov' },
    getLinkedItems: () => Object.assign(peers.map(nodeId => ({ nodeId })), { numItems: peers.length }),
    getSpeed: () => 1, isSpeedReversed: () => false,
    setSelected(state) { this.selected = state; },
  };
}

function hostFixture(aligned = false) {
  const clips = (...items) => Object.assign(items, { numItems: items.length });
  const track = (...items) => ({ clips: clips(...items), numItems: 0, isLocked: () => false });
  const tracks = (...items) => Object.assign(items, { numTracks: items.length });
  const sequence = {
    sequenceID: target.sequenceId, timebase: String(Number(cut) / 25),
    markers: { getFirstMarker: () => null },
    videoTracks: tracks(track(clip('v', ['a', 'b', 'c'], 0, 4 * half, half)), track(clip('untouched', [], 0, 4 * half, 0))),
    audioTracks: tracks(track(clip('a', ['v', 'b', 'c'], 0, 4 * half, half)),
      track(clip('b', ['v', 'a', 'c'], aligned ? 0 : half, aligned ? 4 * half : 5 * half, aligned ? half : 0)), track(clip('c', ['v', 'a', 'b'], 0, 4 * half, half))),
  };
  const context = vm.createContext({
    app: { project: { path: target.projectPath, activeSequence: sequence }, enableQE: () => {} },
    PrBridgeBase: { _normPath: value => value },
    qe: { project: { getActiveSequence: () => ({
      getVideoTrackAt: i => sequence.videoTracks[i], getAudioTrackAt: i => sequence.audioTracks[i],
    }) } },
  });
  for (const file of ['bridge.jsx', 'tracks.jsx', 'timeline-razor.jsx']) vm.runInContext(readHost(file), context);
  function split(invalidLinks, unlinkedRight = false) {
    const original = ['v', 'a', 'b', 'c'];
    const right = ['v2', 'a2', 'b2', 'c2'];
    for (let i = 0; i < original.length; i++) {
      const lane = i === 0 ? sequence.videoTracks[0] : sequence.audioTracks[i - 1];
      const offset = i === 2 && !aligned;
      const start = offset ? half : 0;
      const end = offset ? 5 * half : 4 * half;
      const sourceIn = offset ? 0 : half;
      lane.clips = clips(
        clip(original[i], original.filter(id => id !== original[i]), start, Number(cut), sourceIn),
        clip(right[i], (unlinkedRight ? [] : invalidLinks ? original : right).filter(id => id !== right[i]),
          Number(cut), end, sourceIn + Number(cut) - start)
      );
    }
  }
  return { host: context.PrBridgeTimelineRazor, sequence, split, context };
}

test('pre-write recheck identifies a changed field and leaves linked neighbors untouched',()=>{
 const {host,sequence,cuts}=qeFixture();
 const prepared=JSON.parse(JSON.stringify(host.prepare({...request,adapter:'qe-relink'})));
 const check=()=>host.compare({target,prepared});
 assert.equal(check().match,true);
 const before=JSON.stringify(sequence);
 prepared.selected[0].projectItemId='different-source';
 const next=check();
 assert.equal(next.match,false);assert.ok(next.difference.field.endsWith('.projectItemId'));
 assert.throws(()=>host.qeCut({target,prepared}),e=>e.message==='RAZOR_PREVIEW_STALE'&&e.diagnostics.beforeWrite===true&&e.diagnostics.difference.field===next.difference.field);
 assert.equal(cuts(),0);assert.equal(JSON.stringify(sequence),before);
});

test('preflight finds one video and three linked audio tracks, assuring same-side links and untouched clips', () => {
  const { host, split } = hostFixture();
  const prepared = host.prepare(request);
  assert.equal(prepared.selected.length, 4);
  assert.equal(prepared.retained.length, 1);
  split(false);
  const result = host.verify({ target, prepared });
  assert.deepEqual(Array.from(result.left), ['v', 'a', 'b', 'c']);
  assert.deepEqual(Array.from(result.right), ['v2', 'a2', 'b2', 'c2']);
});

test('preflight and readback refuse locked tracks, partial peer coverage and cross-cut linking', () => {
  const { host, sequence, split } = hostFixture();
  assert.throws(() => host.prepare({ ...request, ticks: '254016000001' }), /RAZOR_CUT_MUST_BE_ON_VIDEO_FRAME/);
  sequence.audioTracks[2].isLocked = () => true;
  assert.throws(() => host.prepare(request), /RAZOR_TRACK_LOCKED/);
  sequence.audioTracks[2].isLocked = () => false;
  assert.throws(() => host.prepare({ ...request, ticks: sequence.timebase }), /RAZOR_CUT_MUST_BE_INSIDE_EVERY_LINKED_CLIP/);
  const prepared = host.prepare(request);
  split(true);
  assert.throws(() => host.verify({ target, prepared }), /RAZOR_RESULT_LINKAGE_MISMATCH/);
});

function workerFixture(withRazor) {
  const calls = [];
  const asset = { getMediaFilePath: async () => 'F:/Fixture.mov' };
  const item = {
    getStartTime: async () => ({ ticks: '0' }), getEndTime: async () => ({ ticks: String(4 * half) }),
    getInPoint: async () => ({ ticks: '0' }), getOutPoint: async () => ({ ticks: String(4 * half) }),
    getProjectItem: async () => asset,
  };
  const track = { getTrackItems: () => [item] };
  const sequence = { guid: '{s}', getVideoTrack: async () => track, getAudioTrack: async () => track };
  let lock = false;
  const project = {
    path: 'f:/Test.prproj', getActiveSequence: async () => sequence,
    lockedAccess(callback) { lock = true; callback(); lock = false; },
    executeTransaction(callback, label) {
      assert.equal(lock, true);
      assert.equal(label, 'SK Split Linked Clips');
      callback({ addAction: edit => calls.push(edit) });
      return true;
    },
  };
  const editor = withRazor ? { createRazorTrackAction: (...params) => params } : {};
  const api = {
    Project: { getActiveProject: async () => project }, SequenceEditor: { getEditor: () => editor },
    ClipProjectItem: { cast: clip => clip }, TickTime: { createWithTicks: ticks => ({ ticks }) },
    Constants: { TrackItemType: { CLIP: 1 }, MediaType: { VIDEO: 'video' } },
  };
  const selector = { type: 'video', track: 0, sourcePath: 'F:/fixture.mov', ticks: ['0', String(4 * half), '0', String(4 * half)] };
  return { api, calls, selected: [selector, { ...selector, type: 'audio' }] };
}

test('UXP feature-detects older hosts and cuts the linked video track in one native transaction', async () => {
  await assert.rejects(razor(workerFixture(false).api, { target, preview: true }), /NATIVE_LINKED_RAZOR_UNAVAILABLE/);
  const { api, calls, selected } = workerFixture(true);
  assert.equal((await razor(api, { target, preview: true })).available, true);
  assert.equal(calls.length, 0);
  await assert.rejects(razor(api, { target, ticks: cut, selected: [{ ...selected[0], sourcePath: 'different' }] }),
    /RAZOR_TARGET_CHANGED/);
  assert.equal(calls.length, 0);
  assert.equal((await razor(api, { target, ticks: cut, selected })).committed, true);
  assert.deepEqual(calls, [['video', 0, { ticks: cut }, true, 'video']]);
});

test('older native endpoint uses the checked QE preview and refuses an unverified host build', async () => {
  const calls = [];
  const result = await execute({
    lock: () => () => calls.push('released'), error: () => null,
  }, async (action, payload) => {
    calls.push([action, payload.adapter]);
    return { ok: false, code: 'LINKED_RAZOR_HOST_BUILD_UNVERIFIED' };
  }, {
    call: async (action, payload) => { calls.push([action, payload.preview]); return { available: false }; },
  }, request);
  assert.equal(result.code, 'LINKED_RAZOR_HOST_BUILD_UNVERIFIED');
  assert.deepEqual(calls, [['linked-razor', true], ['timelineRazorPrepare', 'qe-relink'], 'released']);
});

test('read-only link resolution returns the exact peers from either a picture or an audio node', async () => {
  const { host } = hostFixture();
  const result = await execute({ lock: () => () => {}, error: () => null },
    async (action, input) => {
      assert.equal(action, 'timelineRazorPrepare');
      return host.prepare(input);
    }, null, { action: 'resolve-linked-clips', target, nodeId: 'b' });
  assert.equal(result.linked, true);
  assert.deepEqual(Array.from(result.items, item => item.nodeId), ['b', 'a', 'c', 'v']);
  assert.equal(result.items[0].startTicks, String(half));
  const unlinked = host.prepare({ action: 'resolve-linked-clips', target, nodeId: 'untouched' });
  assert.equal(unlinked.linked, false);
  assert.equal(unlinked.items.length, 1);
});

function qeFixture() {
  const { host, sequence, split, context } = hostFixture(true);
  const tracks = [sequence.videoTracks[0], ...sequence.audioTracks];
  const unaffected = sequence.videoTracks[1].clips[0];
  let cuts = 0;
  unaffected.selected = true;
  for (const track of tracks) {
    track.razor = () => {
      cuts++;
      if (cuts === tracks.length) split(false, true);
      return true;
    };
  }
  sequence.zeroPoint = '0';
  sequence.getSettings = () => ({ videoFrameRate: 25 });
  sequence.videoDisplayFormat = 25;
  sequence.getSelection = () => [...sequence.videoTracks, ...sequence.audioTracks]
    .flatMap(track => track.clips).filter(clip => clip.selected);
  sequence.linkSelection = () => {
    const selected = sequence.getSelection();
    for (const item of selected) {
      const peers = selected.filter(peer => peer !== item);
      item.getLinkedItems = () => Object.assign(peers, { numItems: peers.length });
    }
    return true;
  };
  context.$ = { os: 'Windows/64' };
  host.verifiedBuilds=require('../../shared/compatibility-matrix.json').premiere.qeLinkedRazor.verifiedBuilds;
  context.app.version = '27.0.0';
  context.app.build = '88';
  context.Time = class { getFormatted() { return '00:00:01:00'; } };
  for (const file of ['automation.jsx', 'timeline-items.jsx']) vm.runInContext(readHost(file), context);
  return { host, context, sequence, cuts: () => cuts };
}

test('an advertised native operation on an unqualified build remains read-only',()=>{
  const {host,cuts}=qeFixture();
  const prepared=host.prepare({...request,adapter:'uxp-native'});
  assert.equal(prepared.adapter,'qe-relink');
  host.verifiedBuilds=[];
  assert.throws(()=>host.prepare({...request,adapter:'uxp-native'}),/LINKED_RAZOR_HOST_BUILD_UNVERIFIED/);
  assert.throws(()=>host.qeCut({target,prepared}),/LINKED_RAZOR_HOST_BUILD_UNVERIFIED/);
  assert.equal(cuts(),0);
  host.nativeBuilds=[host.hostBuild()];
  assert.equal(host.prepare({...request,adapter:'uxp-native'}).adapter,'uxp-native');
  assert.equal(cuts(),0);
});

test('verified-build fallback re-links the new half and restores the exact original selection', () => {
  const { host, sequence, cuts } = qeFixture();
  const prepared = host.prepare({ ...request, adapter: 'qe-relink' });
  assert.equal(cuts(), 0);
  const result = host.qeCut({ target, prepared });
  assert.equal(cuts(), 4);
  assert.deepEqual(Array.from(result.left), ['v', 'a', 'b', 'c']);
  assert.deepEqual(Array.from(result.right), ['v2', 'a2', 'b2', 'c2']);
  assert.deepEqual(sequence.getSelection().map(item => item.nodeId), ['untouched']);
});

test('fallback refuses unpinned versions, added effects, keyframes and stale previews before QE mutation', () => {
  const { host, context, sequence, cuts } = qeFixture();
  const input = { ...request, adapter: 'qe-relink' };
  context.app.build = '89';
  assert.throws(() => host.prepare(input), /LINKED_RAZOR_HOST_BUILD_UNVERIFIED/);
  context.app.build = '88';
  const item = sequence.videoTracks[0].clips[0];
  const property = { displayName: 'Opaque', getValue: () => 100, isTimeVarying: () => false };
  const properties = Object.assign([property], { numItems: 1 });
  const effect = { matchName: 'Added Effect', properties };
  item.components = Object.assign([effect], { numItems: 1 });
  assert.throws(() => host.prepare(input), /RAZOR_QE_EFFECT_UNSUPPORTED/);
  effect.matchName = 'AE.ADBE Opacity';
  property.isTimeVarying = () => true;
  assert.throws(() => host.prepare(input), /RAZOR_QE_KEYFRAMES_UNSUPPORTED/);
  property.isTimeVarying = () => false;
  const prepared = host.prepare(input);
  property.getValue = () => 80;
  assert.throws(() => host.qeCut({ target, prepared }), /RAZOR_PREVIEW_STALE/);
  assert.equal(cuts(), 0);
});
