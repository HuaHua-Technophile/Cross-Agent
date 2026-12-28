'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const cp=require('node:child_process');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {discover}=require('../packages/cli/discovery.cjs');

const ids=['workbuddy','raccoon','doubao','codex','trae-cn','codearts','qwenwork','astudio'];
test('bundle discovery rejects a stale manifest, a missing bundled adapter and unrelated names',t=>{
  const dir=fs.mkdtempDisposableSync(path.join(os.tmpdir(),'ca-component-'));
  t.after(()=>dir.remove());
  const root=fs.realpathSync.native(dir.path);
  const adapter=path.join(root,'adapters','raccoon');
  fs.mkdirSync(adapter,{recursive:true});
  const copy=path.join(root,'discovery.cjs');
  fs.copyFileSync(require.resolve('../packages/cli/discovery.cjs'),copy);
  fs.writeFileSync(path.join(root,'package.json'),JSON.stringify({name:'@cross-agent/cli',version:'0.1.0'}));
  const entry=path.join(adapter,'index.cjs');
  fs.writeFileSync(entry,"throw Error('Discovery must not execute adapters')");
  const {componentPath}=require(copy);
  assert.throws(()=>componentPath('workbuddy'));
  assert.throws(()=>componentPath('../raccoon'));
  const write=(name,version)=>fs.writeFileSync(path.join(adapter,'package.json'),JSON.stringify({name,version}));
  write('@cross-agent/raccoon','0.2.0');
  assert.throws(()=>componentPath('raccoon'));
  write('@cross-agent/workbuddy','0.1.0');
  assert.throws(()=>componentPath('raccoon'));
  write('@cross-agent/raccoon','0.1.0');
  assert.equal(componentPath('raccoon'),entry);
  // Retain an alias in __dirname, as on a Windows runner using short TEMP paths.
  const alias=path.join(root,'alias');
  const real=path.join(root,'app');
  fs.mkdirSync(real);
  for(const name of ['discovery.cjs','package.json','adapters'])fs.renameSync(path.join(root,name),path.join(real,name));
  fs.symlinkSync(real,alias,'junction');
  const check=()=>cp.spawnSync(process.execPath,['--preserve-symlinks','-e',
    "require(process.argv[1]).componentPath('raccoon')",path.join(alias,'discovery.cjs')],
    {windowsHide:true,encoding:'utf8',timeout:10000});
  assert.equal(check().status,0);
  const child=path.join(real,'adapters','raccoon');
  const foreign=path.join(root,'foreign');
  fs.renameSync(child,foreign);
  fs.symlinkSync(foreign,child,'junction');
  assert.notEqual(check().status,0);
});
function fixture(t,platform='win32') {
  const previous=Object.getOwnPropertyDescriptor(process,'platform');
  Object.defineProperty(process,'platform',{...previous,value:platform});
  t.after(()=>Object.defineProperty(process,'platform',previous));
  const env={SystemRoot:'X:\\Windows',LOCALAPPDATA:'X:\\sample',ProgramFiles:'X:\\programs',CROSS_AGENT_HOST_TOKEN:'secret'};
  for (const [k,v] of Object.entries(env)) {
    const old=process.env[k];
    t.after(()=>{ if(old===undefined) delete process.env[k];else process.env[k]=old; });
    process.env[k]=v;
  }
  const data={doubaoCli:true};
  for (const id of ids)data[id]={installed:true,running:false};
  const f={calls:[],result:()=>({status:0,stdout:JSON.stringify(data)}),data};
  t.mock.method(cp,'spawnSync',(...args)=>{f.calls.push(args);return f.result()});
  return f;
}
test('read-only probe separates direct support from installed, running and CLI-only signals',t=>{
  const f=fixture(t);
  f.data.doubao.installed=false;
  f.data.workbuddy.running=true;
  const r=discover();
  assert.equal(f.calls.length,1);
  assert.equal(f.calls[0][2].timeout,15000);
  const [exe,args,opts]=f.calls[0];
  assert.ok(exe.endsWith('WindowsPowerShell\\v1.0\\powershell.exe'));
  assert.deepEqual(args.slice(0,3),['-NoProfile','-NonInteractive','-Command']);
  assert.doesNotMatch(args[3],/Start-Process|Invoke-Expression|Get-Credential|Invoke-WebRequest|\.CommandLine/i);
  assert.equal(opts.env.CROSS_AGENT_HOST_TOKEN,undefined);
  assert.equal(opts.shell,false);
  assert.equal(opts.windowsHide,true);
  assert.equal(r.probe,'ok');
  assert.deepEqual(r.products.map(x=>x.id),ids);
  assert.deepEqual(r.products.filter(x=>x.dispatchSupported).map(x=>x.id),['workbuddy','raccoon']);
  const [wb,rc,db]=r.products;
  assert.ok(wb.running&&!rc.running);
  for (const item of [wb,rc]) {
    assert.equal(item.nextAction,'doctor');
    assert.equal(item.readiness,'unverified');
    assert.equal(item.adapterAvailable,true);
  }
  assert.equal(db.route,'cli-only');
  assert.equal(db.installed,false);
  assert.equal(db.cliInstalled,true);
  assert.equal(db.requiresCliConsent,true);
  assert.equal(db.dispatchSupported,false);
  assert.deepEqual(JSON.parse(JSON.stringify(r)),r);
});

test('a missing adapter and undetected product require different next actions',t=>{
  const f=fixture(t);
  f.data.raccoon.installed=false;
  const stat=fs.statSync;
  t.mock.method(fs,'statSync',(file,...rest)=>{
    if(file===path.resolve(__dirname,'../packages/workbuddy/index.cjs'))throw Error('missing');
    return stat(file,...rest);
  });
  const [wb,rc]=discover().products;
  assert.equal(wb.readiness,'adapter-missing');
  assert.equal(wb.nextAction,'install-adapter');
  assert.equal(rc.readiness,'not-detected');
  assert.equal(rc.nextAction,'check-installation');
});

test('accept only expected flags; never forward paths, PIDs, identity, stderr or exceptions',t=>{
  const f=fixture(t);
  f.data.workbuddy={installed:'secret',running:null,path:'secret',pid:777};
  f.data.codex={installed:true,running:true,user:'secret'};
  f.data.doubaoCli={token:'secret'};
  const result=discover();
  assert.equal(result.probe,'partial');
  assert.equal(result.products[0].readiness,'unknown');
  assert.equal(result.products[2].cliInstalled,null);
  assert.doesNotMatch(JSON.stringify(result),/secret|777/);
  for(const failure of [{status:0,stdout:'secret'},{status:1,stderr:'secret'},{status:null,error:Error('secret')},null]){
    f.result=()=>{if(!failure)throw Error('secret');return failure};
    const r=discover();
    assert.equal(r.probe,'unavailable');
    assert.ok(r.products.every(x=>x.installed===null&&x.running===null));
    assert.doesNotMatch(JSON.stringify(r),/secret/);
  }
});

test('unsupported platforms have no side effects',t=>{
  const f=fixture(t,'linux');
  const result=discover();
  assert.equal(result.probe,'unsupported');
  assert.equal(f.calls.length,0);
  assert.ok(result.products.every(x=>!x.dispatchSupported&&x.running===null&&x.installed===null));
});

test('Windows checks real files with synthetic current-session process and Appx data',
  {skip:process.platform!=='win32'},t=>{
    const tmp=fs.mkdtempDisposableSync(path.join(os.tmpdir(),'ca-probe-'));
    t.after(()=>tmp.remove());
    const files=['Programs/WorkBuddy/WorkBuddy.exe','Programs/WorkBuddy/versions/5/WorkBuddy-app.exe',
      'Programs/QwenWorkCN/Launcher.exe','Programs/QwenWorkCN/6/QwenWorkCN.exe',
      'Doubao/Application/Doubao.exe','doubao_cli/app/current/doubao.exe','@raccoonoffice-desktop/商汤小浣熊.exe',
      'Programs/Trae CN/Trae CN.exe','app/ChatGPT.exe','app/resources/codex.exe'];
    for(const rel of files){
      const name=path.join(tmp.path,rel);
      fs.mkdirSync(path.dirname(name),{recursive:true});
      fs.writeFileSync(name,'fixture');
    }
    const spawn=cp.spawnSync;
    t.mock.method(cp,'spawnSync',(exe,args,opts)=>{
      const prefix=String.raw`
function Get-AppxPackage { param($Name) [pscustomobject]@{InstallLocation=$env:LOCALAPPDATA} }
function Get-Process {
  param($Name,$ErrorAction)
  $sid=[Diagnostics.Process]::GetCurrentProcess().SessionId
  foreach($rel in 'Programs\WorkBuddy\versions\5\WorkBuddy-app.exe','Programs\QwenWorkCN\Launcher.exe','doubao_cli\app\current\doubao.exe','app\resources\codex.exe','another\商汤小浣熊.exe'){
    [pscustomobject]@{SessionId=$sid;Path=(Join-Path $env:LOCALAPPDATA $rel)}
  }
  [pscustomobject]@{SessionId=$sid+1;Path=(Join-Path $env:LOCALAPPDATA 'Programs\Trae CN\Trae CN.exe')}
}
`;
      // Hosted runners may take longer to cold-start Windows PowerShell
      // under concurrent test load. Keep the production timeout under test separately.
      const root=fs.realpathSync.native(tmp.path);
      const result=spawn(exe,[...args.slice(0,-1),prefix+args.at(-1)],{
        ...opts,timeout:60000,env:{...opts.env,LOCALAPPDATA:root,ProgramFiles:root}
      });
      if(result.error)throw result.error;
      return result;
    });
    const r=discover();
    assert.equal(r.probe,'ok');
    assert.deepEqual(r.products.filter(x=>x.running).map(x=>x.id),['workbuddy']);
    assert.deepEqual(r.products.filter(x=>!x.installed).map(x=>x.id),['codearts','astudio']);
    assert.equal(r.products[2].cliInstalled,true);
  });
