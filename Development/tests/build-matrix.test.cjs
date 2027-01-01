'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const bm = require('../../The bridge/shared/build-matrix.cjs');
const direct = require('../../The bridge/Me/direct.cjs');

test('build-matrix normalizes Adobe versions and matches exact and wildcard family rules', () => {
  assert.equal(bm.normalizeBuild('27.0.1x10'), '27.0.1.10');
  assert.equal(bm.normalizeBuild('27.0x78'), '27.0.0.78');
  assert.equal(bm.normalizeBuild('27.0.1.7'), '27.0.1.7');
  assert.equal(bm.normalizeBuild('27.0.1 beta'), null);

  assert.equal(bm.matchesRule('27.0.1.7', '27.0.1.7'), true);
  assert.equal(bm.matchesRule('27.0.1.8', '27.0.1.7'), false);
  assert.equal(bm.matchesRule('27.0.2.4', '27.*'), true);
  assert.equal(bm.matchesRule('27.1.0.1', '27.*'), true);
  assert.equal(bm.matchesRule('26.5.4.9', '26.5.*'), true);
  assert.equal(bm.matchesRule('26.4.0.1', '26.5.*'), false);
});

test('workerAtLeast compares UXP worker versions without hardcoded arrays', () => {
  assert.equal(bm.workerAtLeast('0.5.11', '0.5.6'), true);
  assert.equal(bm.workerAtLeast('0.5.11', '0.5.11'), true);
  assert.equal(bm.workerAtLeast('0.5.25', '0.5.10'), true);
  assert.equal(bm.workerAtLeast('0.6.0', '0.5.11'), true);
  assert.equal(bm.workerAtLeast('0.5.5', '0.5.6'), false);
  assert.equal(bm.workerAtLeast('invalid', '0.5.6'), false);
});

test('family discovery never qualifies an adapter without the exact tuple, codec, mode and preset', () => {
  const known={aeBuild:'27.0.1.10',meBuild:'27.0.1.6',prBuild:'27.0.1.7',codec:'h264',mode:'dedicated',
    format:'H.264',presetSha256:'8e146441a78703d87cae8ef02f874fd7e1313a07d51257da6703961dca13893c'};
  const future={aeBuild:'27.0.2.3',meBuild:'27.0.2.1',prBuild:'27.0.2.5'};
  assert.equal(bm.directCompositionSupported(known),true);
  assert.equal(bm.directCompositionSupported({...known,mode:'enqueue-only'}),true);
  assert.equal(bm.directCompositionSupported({...known,codec:'prores',format:'QuickTime',
    presetSha256:'dafaae6b90706be994597010f58bdf3369cd093e9f9b6820b83e5c721ac48741'}),true);
  for(const key of Object.keys(known))assert.equal(bm.directCompositionSupported({...known,[key]:undefined}),false,key);
  assert.ok(bm.directTuple(future));
  assert.equal(bm.directCompositionSupported({...known,presetSha256:'1'.repeat(64)}),false);
  for (const format of ['H.264', 'HEVC (H.265)', 'QuickTime', 'MXF OP1a', 'AVI', 'Animated GIF', 'Waveform Audio', 'MP3', 'AIFF']) {
    assert.equal(bm.directCompositionSupported({...known,format}),format==='H.264',format);
    assert.equal(bm.directCompositionSupported({...known,...future,format}),false,format);
  }
  assert.equal(bm.directCompositionSupported({ aeBuild: '27.0.1.10', meBuild: '26.5.4.3', format: 'H.264' }), false);
  assert.equal(bm.directCompositionSupported({ aeBuild: '27.0.1.10', meBuild: '27.0.1.6', format: 'UnknownFormat' }), false);
});

test('direct.validate validates codecs and file extensions across all unlocked formats', () => {
  const base = {
    target: { projectPath: 'F:\\Job\\Scene.aep', sequenceId: 'AE-COMP-5' },
    aeSessionId: 'a'.repeat(24),
    aeRevision: 2,
    enqueueOnly: true,
  };
  assert.equal(direct.validate({ ...base, format: 'HEVC (H.265)', outputPath: 'F:\\Job\\out.mp4', expect: { videoCodec: 'hevc', width: 1920, height: 1080 } }), 5);
  assert.equal(direct.validate({ ...base, format: 'QuickTime', outputPath: 'F:\\Job\\out.mov', expect: { videoCodec: 'prores', width: 1920, height: 1080 } }), 5);
  assert.equal(direct.validate({ ...base, format: 'Waveform Audio', outputPath: 'F:\\Job\\out.wav', expect: { audioCodec: 'pcm_s16le' } }), 5);
  assert.throws(() => direct.validate({ ...base, format: 'QuickTime', outputPath: 'F:\\Job\\out.mp4', expect: { videoCodec: 'prores', width: 1920, height: 1080 } }), /DIRECT_DELIVERY_EXPECTATIONS_REQUIRED/);
});

test('Premiere Server fails over deterministically into UXP-allowed port pool 56322-56325 when 56321 is busy', async t => {
  const net = require('node:net');
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const { Server } = require('../../The bridge/Pr/src/server.cjs');

  const blocker = net.createServer();
  let ownsBlocker = false;
  await new Promise((resolve, reject) => {
    blocker.once('error', err => (err.code === 'EADDRINUSE' ? resolve() : reject(err)));
    blocker.listen(56321, '127.0.0.1', () => { ownsBlocker = true; resolve(); });
  });
  t.after(() => (ownsBlocker ? new Promise(resolve => blocker.close(() => resolve())) : undefined));

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sk-port-pool-'));
  fs.mkdirSync(path.join(root, 'One time use things'), { recursive: true });
  fs.mkdirSync(path.join(root, 'The bridge', 'Pr', 'runtime'), { recursive: true });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const srv = new Server(root, async () => ({ ok: true }), { appVersion: '27.0.1', appData: root });
  srv.listenPort = 56321;
  const started = await srv.start();
  t.after(() => srv.stop());
  assert.ok([56322, 56323, 56324, 56325].includes(started.port), `Expected failover in 56322..56325, got ${started.port}`);
});

