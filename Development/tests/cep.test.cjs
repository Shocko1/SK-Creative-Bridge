'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const bridge = path.resolve(__dirname, '..', '..', 'The bridge');
const adapter = path.join(bridge, 'shared', 'cep.js');
function load(runtime) {
  const context = vm.createContext({ window: { __adobe_cep__: runtime }, require });
  vm.runInContext(fs.readFileSync(adapter, 'utf8'), context, { filename: adapter });
  return vm.runInContext('({ cs: new CSInterface(), directory: SystemPath.EXTENSION })', context);
}

test('CEP adapter preserves the native receiver, extension ID and host version', () => {
  const host = {
    id: 'local.test.startup',
    getExtensionId() { return this.id; },
    getHostEnvironment() { return JSON.stringify({ appVersion: '27.0.0' }); }
  };
  const { cs } = load(host);
  assert.equal(cs.getExtensionID(), host.id);
  assert.equal(cs.getHostEnvironment().appVersion, '27.0.0');
  host.getHostEnvironment = () => ({ appVersion: '26.5.1' });
  assert.equal(cs.getHostEnvironment().appVersion, '26.5.1');
  host.getHostEnvironment = () => '{bad';
  assert.throws(() => cs.getHostEnvironment());
  assert.throws(() => load(undefined), /CEP host/);
});

test('CEP adapter handles plain extension paths and file URLs with Unicode and reserved characters', () => {
  const expected = path.resolve('SK test #1 20% \u2728');
  let location = pathToFileURL(expected).href;
  const { cs, directory } = load({ getSystemPath(name) {
    assert.equal(name, 'extension');
    return location;
  } });
  assert.equal(cs.getSystemPath(directory), expected);
  location = expected;
  assert.equal(cs.getSystemPath(directory), expected);
  assert.throws(() => cs.getSystemPath('other'), /extension path/);
  location = '';
  assert.throws(() => cs.getSystemPath(directory), /Missing/);
});

test('CEP adapter forwards startup and asynchronous JSX results unchanged', async () => {
  const requests = [];
  const { cs } = load({
    requestOpenExtension(...args) { requests.push(args); },
    evalScript(input, done) { setImmediate(done, input === 'bad' ? 'EvalScript error.' : input); }
  });
  cs.requestOpenExtension('local.test.startup', '');
  assert.deepEqual(requests, [['local.test.startup', '']]);
  const run = input => new Promise(done => cs.evalScript(input, done));
  assert.deepEqual(await Promise.all([run('1'), run('bad')]), ['1', 'EvalScript error.']);
  assert.throws(() => cs.evalScript('no callback'), /callback/);
});

test('both installers and the Premiere fallback pages load the shared adapter before the panel', () => {
  for (const source of ['Pr/index.html', 'Pr/startup.html', 'Pr/install.ps1', 'Ae/install.ps1']) {
    const entry = path.join(bridge, source);
    const text = fs.readFileSync(entry, 'utf8');
    const relative = path.relative(path.dirname(entry), adapter).split(path.sep).join('/');
    assert.ok(text.includes(relative), source);
    assert.ok(text.indexOf(relative) < text.indexOf('panel.js'), source);
  }
});

test('CEP loads classic globals and preserves raw Windows path characters with cep_node', () => {
  for (const value of ['Raw #1', '100% done', 'SK raw #1 100%']) {
    const runtime = { getSystemPath: () => 'file:///C:/' + value + '/ext' };
    const window = { __adobe_cep__: runtime, cep_node: { require } };
    vm.runInNewContext(fs.readFileSync(adapter, 'utf8'), { window });
    const cs = new window.CSInterface();
    assert.equal(cs.getSystemPath(window.SystemPath.EXTENSION), 'C:\\' + value + '\\ext');
  }
});
