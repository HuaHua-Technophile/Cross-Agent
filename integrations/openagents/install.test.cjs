'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const cp=require('node:child_process');
const {manage,identity}=require('../../setup.cjs');
const provision=require('../../packages/workbuddy/provision.cjs');
const {exclusive}=require('./chat-host.cjs');

// Build a synthetic engine under a fresh profile. The real package manager
// exercises ownership checks and signs only the fixture's extension.
function fixture(t){
  const temp=fs.mkdtempDisposableSync(path.join(os.tmpdir(),'ca-chat-test-'));
  t.after(()=>temp.remove());
  const profile=path.join(temp.path,'test profile');
  fs.mkdirSync(profile);
  const file=require.resolve('./chat-setup.cjs');
  delete require.cache[file];
  t.after(()=>{delete require.cache[file]});
  let probes=0;
  t.mock.method(cp,'execFileSync',(bin,args,opts)=>{
    assert.equal(bin,p.python);
    assert.ok(args.includes('--check'));
    assert.equal(opts.cwd,p.data);
    assert.equal(opts.env.PATH.split(path.delimiter)[0],path.dirname(p.python));
    probes++;
    return Buffer.alloc(0);
  });
  const setup=require(file),p=setup.layout(profile);
  const options={profile,closed(){},builder(dir){
    assert.equal(dir,path.join(p.app,'engine'));
    fs.mkdirSync(path.dirname(p.python),{recursive:true});
    fs.writeFileSync(p.python,'fixture only');
  }};
  const install=(...agents)=>setup.install(agents,options);
  const uninstall=()=>setup.uninstall(options);
  return {profile,p,install,uninstall,options,probes:()=>probes};
}

test('chat reinstall is idempotent and preserves standalone adapters and user data',async t=>{
  const {profile,p,install,uninstall,probes}=fixture(t);
  manage('install','workbuddy',profile);
  const original=identity(profile,'workbuddy');
  const first=install('raccoon','workbuddy','codex');
  assert.deepEqual(first.added,['raccoon']);
  assert.equal(install('workbuddy','raccoon','codex').changed,false);
  assert.equal(probes(),1);
  assert.throws(()=>install('codex'));
  const userFiles=[p.settings,p.profile,path.join(p.cwd,'notes.txt'),path.join(p.data,'workspace.sqlite3')];
  for(const file of userFiles)fs.writeFileSync(file,'preserve');
  assert.equal((await uninstall()).changed,true);
  assert.equal((await uninstall()).changed,false);
  for(const file of userFiles)assert.equal(fs.readFileSync(file,'utf8'),'preserve');
  assert.equal(fs.existsSync(p.app),false);
  assert.equal(identity(profile,'workbuddy'),original);
  assert.equal(identity(profile,'raccoon'),null);
  assert.ok(fs.existsSync(p.cli));
});

test('Codex-only install never creates a desktop extension or installs a shared CLI',async t=>{
  const {profile,p,install,uninstall}=fixture(t);
  install('codex');
  assert.equal(fs.existsSync(p.cli),false);
  assert.equal(provision.inspect(profile).installed,false);
  await uninstall();
});

test('editing the chat manifest alone cannot transfer ownership of an independent adapter',async t=>{
  const {profile,p,install,uninstall}=fixture(t);
  manage('install','raccoon',profile);
  const original=identity(profile,'raccoon');
  install('workbuddy','raccoon');
  const marker=path.join(p.app,'.chat-install.json');
  const info=JSON.parse(fs.readFileSync(marker,'utf8'));
  info.added.push('raccoon');
  fs.writeFileSync(marker,JSON.stringify(info));
  await assert.rejects(uninstall());
  assert.equal(identity(profile,'raccoon'),original);
  assert.ok(identity(profile,'workbuddy'));
});

test('replaced adapters and signing instances fail closed before removing any product',async t=>{
  const {profile,p,install,uninstall}=fixture(t);
  install('raccoon','workbuddy');
  const rc=identity(profile,'raccoon');
  provision.uninstall(profile);
  assert.throws(()=>install('raccoon','workbuddy'));
  provision.install(profile);
  const replacement=identity(profile,'workbuddy');
  await assert.rejects(uninstall());
  assert.equal(identity(profile,'workbuddy'),replacement);
  assert.equal(identity(profile,'raccoon'),rc);
  assert.ok(fs.existsSync(p.app));
});

test('a missing or independently reinstalled package is never silently adopted',async t=>{
  const {profile,install,uninstall}=fixture(t);
  install('workbuddy','raccoon');
  const before=identity(profile,'raccoon');
  manage('uninstall','raccoon',profile);
  assert.throws(()=>install('workbuddy','raccoon'));
  manage('install','raccoon',profile);
  const replacement=identity(profile,'raccoon');
  assert.notEqual(replacement,before);
  await assert.rejects(uninstall());
  assert.equal(identity(profile,'raccoon'),replacement);
  assert.ok(identity(profile,'workbuddy'));
});

test('foreign files in app or extension prevent partial uninstall',async t=>{
  const {profile,p,install,uninstall}=fixture(t);
  install('raccoon','workbuddy');
  const {data}=provision.locations(profile);
  for(const file of [path.join(p.app,'foreign'),path.join(data,'inbox','pending')]){
    fs.writeFileSync(file,'untouched');
    await assert.rejects(uninstall());
    assert.equal(fs.readFileSync(file,'utf8'),'untouched');
    assert.ok(identity(profile,'workbuddy'));
    assert.ok(identity(profile,'raccoon'));
    fs.unlinkSync(file);
  }
  await uninstall();
  assert.equal(fs.existsSync(p.cli),false);
});

test('failed build preserves incomplete contents outside the next install path',async t=>{
  const {p,install,options}=fixture(t);
  t.mock.method(console,'error',()=>{});
  const saved=options.builder;
  options.builder=dir=>{
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir,'unrecognized'),'untouched');
    throw Error('fixture build failed');
  };
  assert.throws(()=>install('codex'),/fixture build failed/);
  assert.equal(fs.existsSync(p.app),false);
  const parent=path.dirname(p.app);
  const recovery=fs.readdirSync(parent).find(name=>name.startsWith('chat-app-incomplete-'));
  assert.equal(fs.readFileSync(path.join(parent,recovery,'engine','unrecognized'),'utf8'),'untouched');
  options.builder=saved;
  assert.equal(install('codex').changed,true);
});

test('rollback of a later adapter failure preserves pre-existing products',t=>{
  const {profile,p,install,options}=fixture(t);
  manage('install','raccoon',profile);
  const rc=identity(profile,'raccoon');
  options.manage=(action,name,...args)=>{
    if(action==='install'&&name==='raccoon')throw Error('fixture adapter failure');
    return manage(action,name,...args);
  };
  assert.throws(()=>install('workbuddy','raccoon'),/fixture adapter failure/);
  assert.equal(fs.existsSync(p.app),false);
  assert.equal(provision.inspect(profile).installed,false);
  assert.equal(identity(profile,'raccoon'),rc);
});

test('installation refuses an unmanaged folder and linked data root',t=>{
  const {profile,p,install,probes}=fixture(t);
  fs.mkdirSync(p.app,{recursive:true});
  assert.throws(()=>install('codex'),/Unmanaged/);
  fs.rmdirSync(p.app);
  const outside=path.join(profile,'untouched');
  fs.mkdirSync(outside);
  fs.symlinkSync(outside,p.data,process.platform==='win32'?'junction':'dir');
  assert.throws(()=>install('codex'),/Linked/);
  assert.equal(probes(),0);
  assert.deepEqual(fs.readdirSync(outside),[]);
});

test('exclusive guard rejects overlapping launches and releases after failure',async t=>{
  const {p}=fixture(t);
  await assert.rejects(exclusive(p,'control',async()=>{
    await assert.rejects(exclusive(p,'control',async()=>assert.fail()),/already running/);
    throw Error('operation failure');
  }),/operation failure/);
  assert.equal(await exclusive(p,'control',async()=>42),42);
});
test('removing a chat adapter separately does not strand the engine',async t=>{
  const {profile,p,install,uninstall}=fixture(t);
  install('raccoon');
  manage('uninstall','raccoon',profile);
  assert.equal((await uninstall()).changed,true);
  assert.equal(fs.existsSync(p.app),false);
});
test('a locked engine file leaves the normal path free for recovery',async t=>{
  const {p,install,uninstall}=fixture(t);
  install('codex');
  const unlink=fs.unlinkSync;
  const hook=t.mock.method(fs,'unlinkSync',file=>{
    if(file.endsWith('server.py'))throw Object.assign(Error('busy'),{code:'EBUSY'});
    unlink(file);
  });
  await assert.rejects(uninstall(),/still in use/);
  hook.mock.restore();
  assert.equal(fs.existsSync(p.app),false);
  assert.ok(install('codex').changed);
  await uninstall();
});
