const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
test('Registry metadata and package scopes agree across the workspace',()=>{
  assert.equal(require('../package.json').private,true);
  for(const name of ['cli','workbuddy','raccoon']){
    const pkg=require('../packages/'+name+'/package.json');
    assert.equal(pkg.name,'@cross-agent/'+name);
    assert.equal(pkg.repository.url,'git+https://github.com/HuaHua-Technophile/Cross-Agent.git');
    assert.equal(pkg.repository.directory,'packages/'+name);
    assert.equal(pkg.publishConfig.access,'public');
    assert.equal(pkg.publishConfig.registry,'https://registry.npmjs.org/');
    assert.equal(pkg.version,require('../package.json').version);
    assert.ok(!pkg.private);
    assert.ok(!pkg.scripts?.preinstall&&!pkg.scripts?.postinstall);
    for(const file of pkg.files)assert.ok(fs.statSync(path.join(__dirname,'..','packages',name,file)).isFile());
  }
});
