'use strict';
const fs = require('node:fs');
const path = require('node:path');
const failure = 'Install the matching @cross-agent/cli alongside @cross-agent/openagents for this action.';

// Resolve only from the connector's installation. A workspace message, caller
// cwd, NODE_PATH, PATH and package.json main/bin cannot select the executable.
function manifest(dir) {
  const file = path.join(dir, 'package.json');
  if (!fs.existsSync(file)) return null;
  if (!fs.lstatSync(file).isFile()) throw Error(failure);
  const pkg = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (typeof pkg?.version !== 'string' || !pkg.version) throw Error(failure);
  return pkg;
}

function verified(dir, version) {
  const pkg = manifest(dir);
  if (pkg?.name !== '@cross-agent/cli' || pkg.version !== version) throw Error(failure);
  for (const name of ['index.cjs', 'desktop.cjs']) {
    if (!fs.lstatSync(path.join(dir, name)).isFile()) throw Error(failure);
  }
  return path.join(dir, 'index.cjs');
}

function hostPath() {
  try {
    const here = fs.realpathSync.native(__dirname);
    const parent = path.dirname(here);
    const local = manifest(here);
    if (local?.name === '@cross-agent/openagents') {
      const nested = path.join(here, 'node_modules', '@cross-agent', 'cli');
      const flat = path.basename(parent) === '@cross-agent' &&
        path.basename(path.dirname(parent)) === 'node_modules';
      const candidate = fs.existsSync(nested) ? nested : flat ? path.join(parent, 'cli') : null;
      if (!candidate) throw Error(failure);
      const real = fs.realpathSync.native(candidate);
      if (path.relative(candidate, real)) {
        // pnpm links peers across sibling entries in its local virtual store.
        const bucket = path.dirname(path.dirname(parent));
        const store = path.dirname(bucket);
        // Registry installs use a version, while GitHub tarball installs use
        // a file locator that pnpm can shorten. The manifest pins the version.
        const locator = path.relative(store, real).split(path.sep)[0];
        const peer = path.join(store, locator, 'node_modules', '@cross-agent', 'cli');
        if (!flat || path.basename(store) !== '.pnpm' ||
            !path.basename(bucket).startsWith('@cross-agent+openagents@') ||
            !locator.startsWith('@cross-agent+cli@') ||
            !/^\d+\.\d+\.\d+$/.test(local.version) || path.relative(peer, real)) throw Error(failure);
      }
      return verified(real, local.version);
    }
    if (local || path.basename(here) !== 'openagents') throw Error(failure);
    const bundled = manifest(parent);
    if (bundled) return verified(parent, bundled.version);
    if (path.basename(parent) !== 'integrations') throw Error(failure);
    const root = path.dirname(parent);
    const workspace = manifest(root);
    if (workspace?.name !== 'cross-agent-workspace') throw Error(failure);
    const source = path.join(root, 'packages', 'cli');
    if (path.relative(source, fs.realpathSync.native(source))) throw Error(failure);
    return verified(source, workspace.version);
  } catch {
    throw Error(failure);
  }
}
module.exports = {hostPath};
