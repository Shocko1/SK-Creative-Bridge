'use strict';
// SK's two panels use only these five CEP operations. Loaded as a classic script.
// API reference: https://jakkrobbit.github.io/CEP-8-Docs/CSInterface.html
const SystemPath = Object.freeze({ EXTENSION: 'extension' });

class CSInterface {
  constructor() {
    const runtime = window.__adobe_cep__;
    if (!runtime) throw new Error('SK requires an Adobe CEP host');
    this.host = runtime;
  }

  getExtensionID() {
    // The native binding ends with Id, while the panel API ends with ID.
    return this.host.getExtensionId();
  }

  getHostEnvironment() {
    const info = this.host.getHostEnvironment();
    return typeof info === 'string' ? JSON.parse(info) : info;
  }

  getSystemPath(kind) {
    if (kind !== SystemPath.EXTENSION) throw new Error('Only the extension path is supported');
    const location = this.host.getSystemPath(kind);
    if (typeof location !== 'string' || !location) throw new Error('Missing CEP extension path');
    if (!/^file:/i.test(location)) return location;
    const load = typeof require === 'function' ? require : window.cep_node.require.bind(window.cep_node);
    // Some Windows loaders prepend file:/// to a plain path. A raw hash would
    // otherwise truncate it, and a literal percent can fail URI decoding.
    const drive = /^file:\/\/\/?(?=[a-z]:[\\/])/i;
    if (drive.test(location) && (location.includes('#') || /%(?![a-f\d]{2})/i.test(location))) {
      return load('path').win32.normalize(location.replace(drive, ''));
    }
    return load('url').fileURLToPath(location);
  }

  requestOpenExtension(id, parameters = '') {
    return this.host.requestOpenExtension(id, parameters);
  }

  evalScript(script, reply) {
    if (typeof reply !== 'function') throw new TypeError('A script callback is required');
    return this.host.evalScript(script, reply);
  }
}

window.SystemPath = SystemPath;
window.CSInterface = CSInterface;
