'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const {manifest}=require('../integrations/orca/plugin.cjs');
test('Orca registration is diagnostic by default and live only for one physical local directory',
  {skip:process.platform!=='win32'},()=>{
  const cli=fs.realpathSync.native(require.resolve('../packages/cli/index.cjs'));
  const base=['--cli',cli],live=[...base,'--live','--allow-dir'];
  const cwd=fs.realpathSync.native(__dirname);
  const servers=manifest(base).contributes.mcpServers;
  assert.deepEqual(servers,[{name:'cross-agent',command:process.execPath,args:[cli,'mcp']}]);
  assert.deepEqual(manifest([...live,cwd]).contributes.mcpServers[0].args,[cli,'mcp','--live','--allow-dir',cwd]);
  for(const bad of [[],live,[...base,'--live'],[...live,path.parse(cwd).root],[...live,cwd.slice(2)],
    [...live,'\\\\host\\share'],['--cli',cli.slice(2)],['--cli',__filename]])assert.throws(()=>manifest(bad));
});
