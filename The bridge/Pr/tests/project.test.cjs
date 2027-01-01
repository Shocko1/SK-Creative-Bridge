'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { Store } = require('../src/store.cjs');
const { execute } = require('../src/project.cjs');

function fixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'sk-project-'));
  const root = path.join(directory, 'toolbox');
  fs.mkdirSync(path.join(root, 'One time use things'), { recursive: true });
  t.after(() => fs.rmSync(directory, { force: true, recursive: true }));
  const store = new Store(root);
  const projectPath = path.join(directory, 'Sample.prproj');
  const project = { ok: true, projectPath, documentId: 'document-id', sequenceCount: 0, activeSequenceId: null, dirty: null };
  const calls = [];
  let items = [{ id: 'root-bin', parentId: null, name: 'Root', type: 'bin', mediaPath: null }];
  const sequence = {
    name: 'Empty', sequenceId: 'seq-1', itemId: 'item-1',
    width: 1920, height: 1080, timebase: '4233600000', audioTracks: 6, videoTracks: 3, clipCount: 0,
  };
  const host = async (action, p) => {
    calls.push([action, p]);
    if (action === 'projectStatus') return fs.existsSync(projectPath) ? project : { ok: true, projectPath: null };
    if (action === 'projectLifecycle') {
      if (p.action === 'create') fs.writeFileSync(p.projectPath, 'project', { flag: 'wx' });
      return { ...project, projectPath: p.projectPath, closed: p.action === 'close' };
    }
    if (action === 'projectTree') return { ok: true, items: structuredClone(items), project };
    if (action === 'projectPanelEdit') {
      const item = { id: 'bin-1', parentId: 'root-bin', name: p.name, type: 'bin', mediaPath: null };
      items.push(item);
      return { ok: true, item };
    }
    if (action === 'projectEmptySequence') return { ok: true, sequence };
    if (action === 'projectSequenceVerify') return { ok: true, sequence };
    throw Error('Unexpected host action ' + action);
  };
  return { calls, host, projectPath, root, sequence, store, setItems(value) { items = value; } };
}

test('creates and saves a named project before the first sequence and refuses overwrite', async t => {
  const { store, host, calls, projectPath } = fixture(t);
  assert.equal((await execute(store, host, { action: 'status' })).projectPath, null);
  const created = await execute(store, host, { action: 'create', projectPath });
  assert.equal(created.status, 'success');
  assert.equal(created.sequenceCount, 0);
  assert.equal(created.dirty, null);
  assert.ok(Date.parse(created.lastSavedAt));
  assert.equal((await execute(store, host, { action: 'create', projectPath })).code, 'PROJECT_ALREADY_EXISTS');
  assert.equal(calls.filter(([name, p]) => name === 'projectLifecycle' && p.action === 'create').length, 1);
  assert.equal((await execute(store, host, { action: 'close', projectPath, documentId: 'document-id' })).closed, true);
});

test('blocks production creation in the toolbox and permits explicit scratch fixtures', async t => {
  const { store, host, root, projectPath } = fixture(t);
  const scratch = path.join(root, 'One time use things', 'scratch.prproj');
  assert.equal((await execute(store, host, { action: 'create', projectPath: scratch })).code, 'PROJECT_PATH_INSIDE_TOOLBOX');
  assert.equal((await execute(store, host, { action: 'create', projectPath, testOnly: true })).code, 'TEST_PATH_OUTSIDE_SCRATCH');
  assert.equal((await execute(store, host, { action: 'create', projectPath: scratch, testOnly: true })).status, 'success');
});

test('checks project tree revision, journals bin edits and verifies replay', async t => {
  const { store, host, calls, projectPath, setItems } = fixture(t);
  await execute(store, host, { action: 'create', projectPath });
  const tree = await execute(store, host, { action: 'tree', projectPath });
  const request = { action: 'create-bin', projectPath, binId: 'root-bin', name: 'Sources', operationId: 'bin', expectedRevision: tree.revision };
  assert.equal((await execute(store, host, { ...request, expectedRevision: 'stale' })).code, 'PROJECT_TREE_CHANGED');
  assert.equal((await execute(store, host, request)).item.name, 'Sources');
  assert.equal((await execute(store, host, request)).replayed, true);
  assert.equal(calls.filter(([name]) => name === 'projectPanelEdit').length, 1);
  setItems([]);
  assert.equal((await execute(store, host, request)).code, 'PROJECT_ITEM_CHANGED');
});

test('creates and verifies an empty first sequence with expected settings and never reapplies on replay', async t => {
  const { store, host, calls, projectPath } = fixture(t);
  await execute(store, host, { action: 'create', projectPath });
  const request = {
    action: 'create-empty', projectPath, name: 'Empty', operationId: 'empty-first',
    expectedSettings: { width: 1920, height: 1080, audioTracks: 6, timebase: '4233600000' },
  };
  assert.equal((await execute(store, host, request, true)).sequence.clipCount, 0);
  assert.equal((await execute(store, host, request, true)).replayed, true);
  assert.equal(calls.filter(([name]) => name === 'projectEmptySequence').length, 1);
  assert.equal((await execute(store, host, { ...request, operationId: 'wrong', expectedSettings: { width: 1080 } }, true)).code, 'SEQUENCE_SETTING_MISMATCH_WIDTH');
  assert.equal((await execute(store, host, { ...request, operationId: 'wrong', expectedSettings: { width: 1080 } }, true)).code, 'RECOVERY_REQUIRED');
});
