'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {randomUUID}=require('node:crypto');
const {spawnSync}=require('node:child_process');

test('Orca MCP worker receives normalized Windows paths without host secrets',t=>{
  const tmp=fs.mkdtempDisposableSync(path.join(os.tmpdir(),'orca-worker-'));
  t.after(()=>tmp.remove());
  const cwd=fs.realpathSync.native(tmp.path),adapter=path.join(cwd,'adapters','raccoon');
  fs.mkdirSync(adapter,{recursive:true});
  for(const name of ['index.cjs','discovery.cjs','dispatch.cjs'])
    fs.copyFileSync(require.resolve('../packages/cli/'+name),path.join(cwd,name));
  fs.copyFileSync(require.resolve('../packages/shared/environment.cjs'),path.join(cwd,'environment.cjs'));
  fs.writeFileSync(path.join(cwd,'package.json'),JSON.stringify({version:'0.0.0'}));
  fs.writeFileSync(path.join(cwd,'desktop.cjs'),
    "exports.environment=require('./environment.cjs');if(require.main===module)console.log('{}')");
  fs.writeFileSync(path.join(adapter,'package.json'),JSON.stringify({name:'@cross-agent/raccoon',version:'0.0.0'}));
  fs.writeFileSync(path.join(adapter,'index.cjs'),`
    exports.run=()=>({worker:!require('node:worker_threads').isMainThread,
      system:process.env.SystemRoot,programs:process.env.ProgramFiles,
      leaked:'ORCA_TEST_SECRET' in process.env})
  `);
  const system=process.env.SystemRoot||cwd,programs=process.env.ProgramFiles||cwd;
  // Windows main-thread environment lookup ignores case. Worker lookup does not.
  const paths=process.platform==='win32'?{SYSTEMROOT:system,PROGRAMFILES:programs}:{SystemRoot:system,ProgramFiles:programs};
  const request={jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'cross_agent_send',
    arguments:{agent:'raccoon',requestId:randomUUID(),task:'fixture',title:'fixture'}}};
  const result=spawnSync(process.execPath,['index.cjs','mcp','--live','--allow-dir',cwd],{
    cwd,env:{...paths,ORCA_TEST_SECRET:'fixture'},windowsHide:true,timeout:12000,
    encoding:'utf8',input:JSON.stringify(request)+'\n'});
  assert.equal(result.status,0,result.stderr);
  const response=JSON.parse(result.stdout);
  assert.deepEqual(JSON.parse(response.result.content[0].text),{worker:true,system,programs,leaked:false});
});
