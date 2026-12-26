#!/usr/bin/env node
'use strict';
const {spawnSync} = require('node:child_process');
const path = require('node:path');
const {hostPath} = require('./host-path.cjs');

// Both package layouts use this entry. Pass only workspace access and the
// system settings needed by the connector. The MCP host gets a separate env.
function environment(source=process.env) {
  const env={PYTHONDONTWRITEBYTECODE:'1', PYTHONIOENCODING:'utf-8'};
  for(const key of ['SystemRoot','SystemDrive','WINDIR','COMSPEC','TEMP','TMP','TMPDIR','PATH','PATHEXT',
    'HOME','USERPROFILE','HOMEDRIVE','HOMEPATH','USERDOMAIN','USERNAME','LOCALAPPDATA','APPDATA',
    'ProgramFiles','ProgramW6432','ProgramFiles(x86)','ProgramData','AllUsersProfile',
    'PROCESSOR_ARCHITECTURE','COMPUTERNAME','SESSIONNAME','PUBLIC','LANG','LC_ALL',
    'CROSS_AGENT_OA_URL','CROSS_AGENT_OA_WORKSPACE','CROSS_AGENT_OA_TOKEN','CROSS_AGENT_OA_BEARER']) {
    if(source[key])env[key]=source[key];
  }
  env.PATH=[path.dirname(process.execPath),env.PATH].filter(Boolean).join(path.delimiter);
  return env;
}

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
    stdio:'inherit', shell:false, windowsHide:true,env:environment()
  });
  process.exitCode = child.status ?? 1;
}
if (require.main === module) {
  try { main(process.argv.slice(2)); }
  catch (e) { console.error(e.message); process.exitCode = 1; }
}
module.exports = {main,environment};
