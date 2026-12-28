'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),cp=require('node:child_process');
const {standalone,packages,assemble,stagePath,verifyArchive}=require('../scripts/pack.cjs');
const {server}=require('../packages/cli/index.cjs');
const names=['doubao','codearts','trae-cn','qwenwork','astudio','orca'];
test('native tarballs use only the assembled file list even if pnpm auto-includes README and LICENSE files',t=>{
  const temp=fs.mkdtempDisposableSync(path.join(os.tmpdir(),'ca-sources-'));
  t.after(()=>temp.remove());
  const stage=path.join(temp.path,'out','cli');
  const root=path.resolve(__dirname,'..');
  for(const name of ['cli','raccoon','workbuddy']){
    const folder=path.join('packages',name);
    const pkg=require(path.join(root,folder,'package.json'));
    for(const file of ['package.json',...pkg.files]){
      const dest=path.join(temp.path,folder,file);
      fs.mkdirSync(path.dirname(dest),{recursive:true});
      fs.copyFileSync(path.join(root,folder,file),dest);
    }
    for(const extra of ['README.private','LICENSE.local'])
      fs.writeFileSync(path.join(temp.path,folder,extra),'local fixture');
  }
  fs.cpSync(path.join(root,'packages/shared'),path.join(temp.path,'packages/shared'),{recursive:true});
  assemble(temp.path,stage);
  assert.deepEqual(require(path.join(stage,'package.json')).files, [...require('../packages/cli/package.json').files,'adapters']);
  for(const name of ['raccoon','workbuddy']){
    const cwd=stagePath(stage,name);
    assert.equal(cwd,path.join(stage,'adapters',name));
    for(const file of ['selection.cjs','environment.cjs'])
      assert.deepEqual(fs.readFileSync(path.join(cwd,file)),fs.readFileSync(path.join(root,'packages/shared',file)));
    const pkg=require(path.join(cwd,'package.json'));
    const members=['package.json',...pkg.files].map(f=>'package/'+f);
    const read=f=>fs.readFileSync(path.join(cwd,f.slice(8)));
    verifyArchive(cwd,members,read);
    for(const extra of ['package/README.private','package/LICENSE.local','package/index.cjs'])
      assert.throws(()=>verifyArchive(cwd,[...members,extra],read),/Unexpected or duplicate/);
    assert.throws(()=>verifyArchive(cwd,members.slice(1),read),/Missing package entry/);
    assert.throws(()=>verifyArchive(cwd,members,f=>f==='package/package.json'
      ?Buffer.from(JSON.stringify({...pkg,main:'unknown.cjs'})):read(f)),/content mismatch/);
  }
});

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
    if(name==='orca'){
      assert(!pkg.peerDependencies);
      assert.equal(pkg.repository.url,'git+https://github.com/HuaHua-Technophile/Cross-Agent.git');
      assert.equal(pkg.repository.directory,'integrations/orca');
      assert.deepEqual(pkg.publishConfig,{access:'public',registry:'https://registry.npmjs.org/'});
      assert(!pkg.private);
      if(process.platform==='win32'){
        const entry=path.join(tmp.path,'cli','index.cjs');
        assemble(path.join(__dirname,'..'),path.dirname(entry));
        const plugin=run(['plugin','--cli',entry]);
        assert.equal(plugin.status,0,plugin.stderr);
        const manifest=JSON.parse(plugin.stdout);
        assert.equal(manifest.version,pkg.version);
        assert.deepEqual(manifest.contributes.mcpServers[0].args,[fs.realpathSync.native(entry),'mcp']);
        const unbound=cp.spawnSync(process.execPath,[path.join(dest,'plugin.cjs'),entry,dest,'wrong'],{
          cwd:tmp.path,encoding:'utf8',windowsHide:true,timeout:10000,
          input:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/list'})+'\n'
        });
        assert.equal(unbound.status,0,unbound.stderr);
        const tools=JSON.parse(unbound.stdout).result.tools.map(x=>x.name).sort();
        assert.deepEqual(tools,['cross_agent_discover','cross_agent_doctor','cross_agent_models']);
      }
      assert.deepEqual(pkg.files,['index.cjs','README.md','LICENSE','plugin.cjs','dispatch.cjs']);
      assert.deepEqual(fs.readFileSync(path.join(dest,'dispatch.cjs')),fs.readFileSync(require.resolve('../packages/cli/dispatch.cjs')));
    }else{
      assert.throws(()=>require(cli).run('send',{agent:'raccoon'},false));
      assert(!pkg.files.includes('workspace.cjs'));
    }
  }
  assert.deepEqual(packages,['cli','workbuddy','raccoon',...names]);
  assert.throws(()=>standalone(__dirname,'../foreign',tmp.path));
});
test('both builds check all connectors and only four packages ship to npm, Orca last',()=>{
  const workflow=f=>fs.readFileSync(path.resolve(__dirname,'../.github/workflows/'+f+'.yml'),'utf8');
  for(const file of ['checks','preview']){
    const body=workflow(file);
    assert.match(body,/length\s*==\s*11/);
    for(const name of names)assert(body.includes(file==='checks'?'cross-agent-'+name+'-':"'"+name+"'"));
  }
  const job=workflow('checks').split('  npm:')[1];
  assert.match(job,/registry_packages=\(raccoon workbuddy cli orca\)/);
  assert.equal(job.split('for part in "${registry_packages[@]}"; do').length,3);
  assert.match(job,/id-token: write/);
  assert.match(job,/npm publish "\.\/\$file" --access public --provenance --ignore-scripts/);
});
test('MCP keeps CLI work behind its own explicit authorization and physical directory',()=>{
  let sequence=0;
  const call=(s,n,a)=>s({id:++sequence,jsonrpc:'2.0',method:'tools/call',params:{name:n,arguments:a}}).result;
  const tools=s=>s({id:++sequence,jsonrpc:'2.0',method:'tools/list'}).result.tools;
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
