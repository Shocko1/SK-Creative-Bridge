'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { Store } = require('../src/store.cjs');
const { execute } = require('../src/project.cjs');
const { projectMedia } = require('../uxp/project-media.js');

const id = n => '00000000-0000-0000-0000-' + String(n).padStart(12, '0');
const kinds = { ROOT: 4, BIN: 2, CLIP: 1 };

function fixture(t) {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'sk-project-media-'));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
  const projectPath = path.join(scratch, 'Media.prproj');
  const sourcePath = path.join(scratch, 'clip.mp4');
  const protectPath = path.join(scratch, 'protect.wav');
  for (const file of [projectPath, sourcePath, protectPath]) fs.writeFileSync(file, 'fixture');

  function asset(n, name, filename) {
    return { id: id(n), name, type: kinds.CLIP, getMediaFilePath: async () => filename,
      isSequence: async () => false, isOffline: async () => false, isMergedClip: async () => false,
      isMulticamClip: async () => false, getOriginatingProjectPath: async () => projectPath };
  }
  const target = asset(3, 'clip.mp4', sourcePath);
  const protectedItem = asset(4, 'protect.wav', protectPath);
  const members = [target, protectedItem];
  const clips = [];
  const sequence = {
    guid: id(2), name: 'Nested or inactive sequence',
    getVideoTrackCount: async () => 1, getVideoTrack: async () => ({ getTrackItems: async () => clips }),
    getAudioTrackCount: async () => 0, getCaptionTrackCount: async () => 0,
  };
  let mutationCount = 0;
  let saveCount = 0;
  const root = { id: id(1), type: kinds.ROOT, getItems: async () => [...members],
    createRemoveItemAction: item => () => {
      mutationCount++;
      members.splice(members.indexOf(item), 1);
    } };
  const project = { path: projectPath, guid: id(5), getRootItem: async () => root, getSequences: async () => [sequence],
    lockedAccess: fn => fn(), executeTransaction(fn) { fn({ addAction: action => action() }); return true; } };
  const api = { Project: { getActiveProject: async () => project },
    ClipProjectItem: { cast: value => value }, FolderItem: { cast: value => value },
    UniqueSerializeable: { cast: value => ({ getUniqueID: () => value.id }) },
    Constants: { ProjectItemType: kinds, TrackItemType: { CLIP: 1 } } };

  const host = async (action) => {
    if (action === 'projectReferencePreview') return { ok: true, removable: true, references: [] };
    if (action === 'projectLifecycle') { saveCount++; return { ok: true }; }
    if (action !== 'projectTree') throw Error('Unexpected action: ' + action);
    const items = [{ id: 'root', parentId: null, type: 'bin', name: 'Root', mediaPath: null }];
    for (const item of members) items.push({ id: item.id === target.id ? 'target' : item.id,
      parentId: 'root', type: 'item', name: item.name, mediaPath: await item.getMediaFilePath() });
    return { ok: true, items, project: { documentId: 'document', projectPath } };
  };

  const transport = { ready: () => true, call: (action, request) => {
    assert.equal(action, 'project-media');
    return projectMedia(api, request);
  } };
  const store = new Store(scratch);
  const request = { projectPath, itemId: 'target', action: 'preview-remove-media' };
  const call = request => execute(store, host, request, false, transport);
  return {
    api, asset, call, clips, members, projectPath, request, sourcePath, target,
    current() { return { mutationCount, saveCount }; },
  };
}

test('unused project media is removed by exact child identity while its source and other items survive', async t => {
  const f = fixture(t);
  const preview = await f.call(f.request);
  assert.deepEqual(preview.references, { cep: [], uxp: [] });
  assert.equal(preview.removable, true);
  const request = { ...f.request, action: 'remove-media', previewId: preview.previewId,
    expectedRevision: preview.revision, operationId: 'remove-1' };
  assert.equal((await f.call(request)).sourcePreserved, true);
  assert.equal((await f.call(request)).replayed, true);
  assert.deepEqual(f.current(), { mutationCount: 1, saveCount: 1 });
  assert.equal(fs.readFileSync(f.sourcePath, 'utf8'), 'fixture');
  assert.equal(f.members.length, 1);
  assert.equal(f.members[0].name, 'protect.wav');
});

test('inactive sequence usage that appears after preview blocks removal before a transaction', async t => {
  const f = fixture(t);
  const preview = await f.call(f.request);
  f.clips.push({ getProjectItem: async () => f.target, getStartTime: async () => ({ seconds: 2 }),
    getEndTime: async () => ({ seconds: 8 }) });
  const denied = await f.call({ ...f.request, action: 'remove-media', previewId: preview.previewId,
    expectedRevision: preview.revision, operationId: 'remove-2' });
  assert.equal(denied.code, 'PROJECT_MEDIA_USED_IN_TIMELINE');
  assert.equal((await f.call(f.request)).references.uxp[0].sequenceId, id(2));
  assert.deepEqual(f.current(), { mutationCount: 0, saveCount: 0 });
});

test('changed project tree and ambiguous reused master media paths never remove', async t => {
  const f = fixture(t);
  const preview = await f.call(f.request);
  f.members.push(f.asset(8, 'Another name', f.sourcePath));
  const request = { ...f.request, action: 'remove-media', previewId: preview.previewId,
    expectedRevision: preview.revision, operationId: 'remove-3' };
  assert.equal((await f.call(request)).code, 'PROJECT_TREE_CHANGED');
  assert.equal((await f.call(f.request)).code, 'PROJECT_MEDIA_IDENTITY_AMBIGUOUS');
  assert.deepEqual(f.current(), { mutationCount: 0, saveCount: 0 });
});
