#!/usr/bin/env node
'use strict';
const {spawnSync} = require('node:child_process');
const path = require('node:path');
const {hostPath} = require('./host-path.cjs');

function main(argv) {
  const [action, ...args] = argv;
  if (!action || action === '--help') {
    console.log('cross-agent-openagents check | workspace | consumer | group | listen');
    return;
  }
  if (!['check', 'workspace', 'consumer', 'group', 'listen'].includes(action))
    throw Error('Unknown OpenAgents connector action.');
  if (action !== 'check' && action !== 'workspace') hostPath();
  const connect = action === 'check' || action === 'listen';
  const file = path.join(__dirname, (connect ? 'connect' : action) + '.cjs');
  const child = spawnSync(process.execPath, [file, ...(connect ? argv : args)], {
    stdio:'inherit', shell:false, windowsHide:true
  });
  process.exitCode = child.status ?? 1;
}
if (require.main === module) {
  try { main(process.argv.slice(2)); }
  catch (e) { console.error(e.message); process.exitCode = 1; }
}
module.exports = {main};
