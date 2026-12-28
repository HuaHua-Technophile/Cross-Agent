const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const {stableVersion,materialize}=require('../scripts/version.cjs');
test('Only stable version tags select a release',()=>{
  for(const version of ['0.2.0','1.0.0','12.13.14'])assert.equal(stableVersion('refs/tags/v'+version),version);
  for(const ref of [undefined,'refs/heads/v1.0.0','refs/tags/v1.2','refs/tags/v1.2.3-rc.1','refs/tags/docs','refs/tags/v01.2.3','refs/tags/v1.2.3+build'])
    assert.equal(stableVersion(ref),null);
});
test('Tag-only version is applied to all packages without changing checkout',()=>{
  const before=fs.readFileSync('package.json','utf8');
  const version='99.22.33';
  materialize(version,(root,tree)=>{
    for(const pkg of ['','packages/cli','packages/raccoon','packages/workbuddy']){
      const name=path.join(root,pkg,'package.json');
      assert.equal(JSON.parse(fs.readFileSync(name,'utf8')).version,version);
      const stamped=require('node:child_process').execFileSync('git',['show',tree+':'+path.relative(root,name).replaceAll('\\','/')]);
      assert.equal(JSON.parse(stamped).version,version);
    }
  });
  assert.equal(fs.readFileSync('package.json','utf8'),before);
});
test('reject chat state, tickets and credentials even if accidentally staged',()=>{
  const {audit}=require('../scripts/privacy.cjs');
  for(const name of ['chat-data/settings.json','local/chat-state/notes.txt','workspace.json',
    'sub/.chat-install.json','chat-app/engine/web/index.html','launch-'+'1'.repeat(48)]){
    assert.throws(()=>audit(name,Buffer.from('{}')));
  }
  const sample='x'.repeat(24);
  for(const raw of [JSON.stringify({token:sample}),'?token='+sample,'X-Workspace-Token: '+sample])
    assert.throws(()=>audit('fixture.txt',Buffer.from(raw)));
});

test('stable releases automatically publish npm packages from the upstream repository',()=>{
  const job=fs.readFileSync('.github/workflows/checks.yml','utf8').split('  npm:')[1];
  assert.match(job,/needs: \[windows, release\]/);
  assert.match(job,/needs.windows.outputs.release == 'true' && github.repository == 'HuaHua-Technophile\/Cross-Agent'/);
  assert.doesNotMatch(job,/vars\./);
});

test('release notes use a version initialized inside the publish step',()=>{
  const workflow=fs.readFileSync('.github/workflows/checks.yml','utf8');
  const publish=workflow.split('Publish after verifying all connector uploads')[1].split('  npm:')[0];
  const version=publish.indexOf('v="${tag#v}"');
  assert.ok(version>publish.indexOf('tag="$GITHUB_REF_NAME"')&&version>=0);
  assert.ok(publish.indexOf('cross-agent-cli-$v.tgz')>version);
  assert.doesNotMatch(publish,/Windows\.zip/);
});
