'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {manifest,scope}=require('../integrations/orca/plugin.cjs');
const orca=require('../integrations/orca/index.cjs');
test('Orca registration is diagnostic by default and live only for one physical local directory',
  {skip:process.platform!=='win32'},t=>{
  const cli=fs.realpathSync.native(require.resolve('../packages/cli/index.cjs'));
  const base=['--cli',cli],live=[...base,'--live','--allow-dir'];
  const cwd=fs.realpathSync.native(__dirname);
  const servers=manifest(base).contributes.mcpServers;
  assert.deepEqual(servers,[{name:'cross-agent',command:process.execPath,args:[cli,'mcp']}]);
  t.mock.method(orca,'workspaceId',()=>'original');
  const [entry,command,allowed,hash]=manifest([...live,cwd]).contributes.mcpServers[0].args;
  assert.equal(entry,require.resolve('../integrations/orca/plugin.cjs'));
  assert.equal(command,cli);
  assert.equal(allowed,cwd);
  assert.match(hash,/^[a-f0-9]{64}$/);
  for(const bad of [[],live,[...base,'--live'],[...live,path.parse(cwd).root],[...live,cwd.slice(2)],
    [...live,'\\\\host\\share'],['--cli',cli.slice(2)],['--cli',__filename]])assert.throws(()=>manifest(bad));
});
test('only the original registered workspace gets live tools',{skip:process.platform!=='win32'},t=>{
  const dir=fs.mkdtempDisposableSync(path.join(os.tmpdir(),'orca-scope-'));
  t.after(()=>dir.remove());
  const base=fs.realpathSync.native(dir.path);
  const cwd=path.join(base,'target');
  fs.mkdirSync(cwd);
  let workspace='first';
  t.mock.method(orca,'workspaceId',()=>{
    if(!workspace)throw Error('Unavailable');
    return workspace;
  });
  let host=base;
  t.mock.method(process,'cwd',()=>host);
  for(const key of ['ORCA_SHARED_TOOL_PROCESS_PROVIDER','ORCA_WORKSPACE_ID']){
    const original=process.env[key];
    t.after(()=>{if(original===undefined)delete process.env[key];else process.env[key]=original});
    delete process.env[key];
  }
  const generate=()=>manifest(['--cli',require.resolve('../packages/cli/index.cjs'),'--live','--allow-dir',cwd]);
  const hash=generate().contributes.mcpServers[0].args.at(-1);
  assert.equal(scope(cwd,hash),undefined);
  host=cwd;
  const live=scope(cwd,hash);
  assert.equal(live.ino,fs.statSync(cwd,{bigint:true}).ino);
  assert.equal(live.recheck(),true);
  process.env.ORCA_SHARED_TOOL_PROCESS_PROVIDER='codex';
  assert.equal(scope(cwd,hash),undefined);
  delete process.env.ORCA_SHARED_TOOL_PROCESS_PROVIDER;
  process.env.ORCA_WORKSPACE_ID='other';
  assert.throws(live.recheck);
  delete process.env.ORCA_WORKSPACE_ID;
  assert.equal(scope(cwd,'wrong'),undefined);
  workspace='another';
  assert.throws(live.recheck);
  assert.equal(scope(cwd,hash),undefined);
  workspace=null;
  assert.throws(live.recheck);
  assert.throws(generate);
  assert.equal(scope(cwd,hash),undefined);
  workspace='first';
  fs.renameSync(cwd,path.join(base,'old'));
  fs.mkdirSync(cwd);
  assert.equal(scope(cwd,hash),undefined);
  assert.throws(live.recheck);
});
