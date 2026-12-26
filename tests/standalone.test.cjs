'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),cp=require('node:child_process');
const {standalone,packages}=require('../scripts/pack.cjs');
const {server}=require('../packages/cli/index.cjs');
const names=['doubao','codearts','trae-cn','qwenwork','astudio','openagents'];
test('independent packages have portable entry points without other products or platform engines',t=>{
  const tmp=fs.mkdtempDisposableSync(path.join(os.tmpdir(),'ca-products-'));
  t.after(()=>tmp.remove());
  for(const name of names){
    const dest=path.join(tmp.path,name);
    standalone(path.join(__dirname,'..'),name,dest);
    const pkg=require(path.join(dest,'package.json'));
    assert.equal(pkg.name,'@cross-agent/'+name);
    assert.equal(pkg.version,require('../package.json').version);
    assert.equal(pkg.bin['cross-agent-'+name],'index.cjs');
    assert(!pkg.scripts&&!pkg.dependencies);
    assert.deepEqual(fs.readdirSync(dest).sort(),[...pkg.files,'package.json'].sort());
    assert(!fs.existsSync(path.join(dest,'adapters')));
    const cli=path.join(dest,'index.cjs');
    const run=args=>cp.spawnSync(process.execPath,[cli,...args],{cwd:tmp.path,encoding:'utf8',timeout:10000,windowsHide:true});
    assert.equal(run(['--help']).status,0);
    assert.notEqual(run(['send','--live']).status,0);
    if(name==='openagents'){
      assert.equal(pkg.peerDependenciesMeta['@cross-agent/cli'].optional,true);
      assert.notEqual(run(['consumer','doctor','raccoon']).status,0);
    }else{
      assert.throws(()=>require(cli).run('send',{agent:'raccoon'},false));
      assert(!pkg.files.includes('workspace.cjs'));
    }
  }
  assert.deepEqual(packages,['cli','workbuddy','raccoon',...names]);
  assert.throws(()=>standalone(__dirname,'../foreign',tmp.path));
});
test('both workflows check the entire connector artifact set without widening npm publication',()=>{
  const workflow=f=>fs.readFileSync(path.resolve(__dirname,'../.github/workflows/'+f+'.yml'),'utf8');
  for(const file of ['checks','preview']){
    const body=workflow(file);
    assert.match(body,/length\s*==\s*11/);
    for(const name of names)assert(body.includes(file==='checks'?'cross-agent-'+name+'-':"'"+name+"'"));
  }
  assert.equal((workflow('checks').match(/for part in raccoon workbuddy cli; do/g)||[]).length,2);
});
test('MCP keeps CLI work behind its own explicit authorization and physical directory',()=>{
  const call=(s,n,a)=>s({id:1,jsonrpc:'2.0',method:'tools/call',params:{name:n,arguments:a}}).result;
  const tools=s=>s({id:2,jsonrpc:'2.0',method:'tools/list'}).result.tools;
  const standard=server({live:true,cwd:__dirname});
  const cli=server({live:true,cwd:__dirname,cliOnly:true});
  assert(!tools(standard).some(x=>x.name==='cross_agent_cli_send'));
  for(const s of [server(),standard,cli]){
    const read=tools(s).find(x=>x.name==='cross_agent_models').inputSchema.properties.agent.enum;
    for(const name of names.slice(0,-1))assert(read.includes(name));
    assert(call(s,'cross_agent_cli_send',{agent:'doubao',task:'test',cwd:__dirname,model:'test',requestId:'bad',cliOnly:true}).isError);
    assert(call(s,'cross_agent_cli_send',{agent:'doubao',task:'test',model:'test',requestId:'bad',cliOnly:false}).isError);
  }
});
