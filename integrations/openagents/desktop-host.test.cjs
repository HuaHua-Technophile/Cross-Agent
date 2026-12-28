'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const cp=require('node:child_process');
const path=require('node:path');
const fs=require('node:fs');
const os=require('node:os');
const {createHash,randomUUID}=require('node:crypto');
const {createDesktop,wake}=require('../../packages/cli/desktop.cjs');

// All child processes are doubles. Nothing communicates with desktop products.
function fixture(t,name) {
  const tmp=fs.mkdtempDisposableSync(path.join(os.tmpdir(),'ca-desktop-test-'));
  t.after(()=>tmp.remove());
  // Use the OS resolver like fs.promises.realpath in the host. A runner's TEMP may be an 8.3 alias.
  const cwd=fs.realpathSync.native(tmp.path);
  const cli=fs.realpathSync.native(require.resolve('../../packages/cli/index.cjs'));
  const wb=name==='workbuddy';
  const sid=randomUUID(), desktopId=wb?sid:randomUUID();
  const nextTurn=()=>wb?randomUUID().replaceAll('-',''):randomUUID();
  const previous={sessionId:sid,runId:nextTurn()};
  const text='discussion\r\n--option\r\n';
  const defaults={model:'configured-product-model',thinking:'careful',contextWindow:123456};
  const initial={...defaults,...previous,desktopId,modelCheck:'verified',status:'complete',workspace:cwd,
    origin:'workspace',answer:'prior',writerProbe:'readable',canSend:false,turns:1};
  const inputSha256=createHash('sha256').update('discussion\n--option').digest('hex');
  const f={records:[],previous,initial,defaults,cwd,cli,sends:0,
    send:prior=>f.provider.run(name,text,prior,randomUUID(),'Demo')};
  const originalRoot=process.env.SystemRoot;
  if (!originalRoot) {
    process.env.SystemRoot=cwd;
    t.after(()=>{delete process.env.SystemRoot;});
  }
  t.mock.method(cp,'execFile',(exe,args,options,callback)=>{
    const record={exe,args,options};
    f.records.push(record);
    const stdin={on(){},end(input){
      record.input=input;
      queueMicrotask(()=>{
        const ok=value=>callback(null,JSON.stringify(value));
        if (exe!==process.execPath) return ok({product:name,running:true,started:false});
        const [,action]=args;
        if(action==='doctor')return ok({compatible:!f.incompatible,extension:'installed'});
        if(action==='models'){
          f.onModels?.();
          return ok({configured:!f.missing,saved:f.defaults});
        }
        if(action==='last')return ok(f.latest?{...f.latest,...f.readback}:f.initial);
        if(action==='send'){
          f.sends++;
          const q=f.request=JSON.parse(input);
          if(f.fail)return callback(Error('private failure'),'sensitive','token');
          f.latest={...initial,...q,inputSha256,answer:'public reply',turns:q.after?2:1,runId:nextTurn(),
            restarted:false,clientMode:'extension',ordinaryDirect:true,closeAcknowledged:true};
          return ok({...f.latest,...f.reply});
        }
        return callback(Error('Unexpected CLI command'));
      });
    }};
    return {stdin};
  });
  f.provider=createDesktop({cwd,cli});
  return f;
}

for(const name of ['workbuddy','raccoon']) {
  test(name+' refuses same-path directory replacement during startup',async t=>{
    const f=fixture(t,name);
    // Simulate the target directory being replaced after model discovery.
    const old=path.join(f.cwd,'previous');
    const parent=path.join(f.cwd,'project');
    fs.mkdirSync(parent);
    f.provider=createDesktop({cwd:parent,cli:f.cli});
    f.onModels=()=>{fs.renameSync(parent,old);fs.mkdirSync(parent)};
    await assert.rejects(f.send(),/target changed/);
    assert.equal(f.sends,0);
  });
  test(name+' invokes the public CLI asynchronously and returns a minimal confirmed receipt',async t=>{
    const f=fixture(t,name);
    assert.equal(await f.provider.check(name),true);
    assert.equal(f.sends,0);
    const result=await f.send();
    assert.deepEqual(result,{...f.previous,runId:f.latest.runId,model:f.defaults.model,answer:'public reply'});
    assert.equal(f.request.title,'Demo');
    assert.equal(f.request.task,'discussion\n--option');
    for (const [field,value] of Object.entries(f.defaults))assert.equal(f.request[field],value);
    for (const {exe,args,options,input} of f.records){
      assert.equal(options.windowsHide,true);
      assert.equal(options.shell,false);
      assert.equal(Object.keys(options.env).some(k=>/CODEX|OA_|OPENAGENTS|TOKEN|KEY|NODE_OPTIONS|PASSWORD/i.test(k)),false);
      assert.doesNotMatch(args.join(' '),/discussion|--option/);
      if (exe===process.execPath) {
        assert.equal(args[0],f.cli);
        assert.equal(args[2],name);
        assert.equal(args.includes('--live'),args[1]==='send');
        assert.equal(options.cwd,path.dirname(f.cli));
      } else {
        assert.match(args.at(-1),/Get-AuthenticodeSignature/);
        assert.equal(input,'');
      }
    }
  });
  test(name+' preserves the prior binding, even if new defaults were saved',async t=>{
    const f=fixture(t,name);
    f.initial.model='previous-product-model';
    f.initial.contextWindow=4000;
    const row=await f.send(f.previous);
    assert.equal(f.request.after,f.previous.runId);
    assert.equal(f.request.sessionId,f.previous.sessionId);
    assert.equal(f.request.contextWindow,4000);
    assert.equal(f.request.title,undefined);
    assert.equal(row.model,'previous-product-model');
  });
  test(name+' refuses missing preferences or conflicting installations without sending',async t=>{
    const f=fixture(t,name);
    f.incompatible=true;
    assert.equal(await f.provider.check(name),false);
    assert.equal(f.records.length,1);
    f.incompatible=false;
    f.missing=true;
    await assert.rejects(f.send(),/preferences/);
    f.missing=false;
    f.initial.runId=randomUUID();
    await assert.rejects(f.send(f.previous),/changed or busy/);
    assert.equal(f.sends,0);
  });
  test(name+' rejects mismatched output and never resends after an uncertain turn',async t=>{
    const f=fixture(t,name);
    const changes=[{answer:'changed'},{inputSha256:'wrong'},{thinking:'wrong'},{contextWindow:1},
      {workspace:path.dirname(f.cwd)},{model:'other'},{desktopId:randomUUID()},
      name==='workbuddy'?{origin:'scheduled'}:{runtimeSettingsCheck:'mismatch'}];
    for (const change of changes){
      f.readback=change;
      await assert.rejects(f.send(),/readback/);
    }
    f.readback={};
    f.reply=name==='workbuddy'?{restarted:true}:{closeAcknowledged:false};
    await assert.rejects(f.send(),/receipt/);
    f.fail=true;
    await assert.rejects(f.send(),err=>/unconfirmed/.test(err.message)&&!/private|sensitive|token/.test(err.message));
    assert.equal(f.sends,changes.length+2);
  });
}
test('unknown products, invalid requests and overlapping sends fail closed',async t=>{
  const f=fixture(t,'workbuddy');
  await assert.rejects(wake('unknown'));
  assert.equal(await f.provider.check('unknown'),false);
  await assert.rejects(f.provider.run('workbuddy','test',null,'bad','Test'));
  await assert.rejects(f.send({sessionId:'bad',runId:'bad'}));
  assert.equal(f.records.length,0);
  const first=f.send();
  await assert.rejects(f.send(),/busy/);
  await first;
  assert.equal(f.sends,1);
});

test('Windows wake script reuses a running client and checks a missing client before launch',
  {skip:process.platform!=='win32'},async t=>{
    const f=fixture(t,'workbuddy');
    await Promise.all([wake('workbuddy'),wake('workbuddy')]);
    assert.equal(f.records.length,1);
    const {exe,args}=f.records[0];
    const script=args.at(-1);
    const stub=String.raw`
$script:active=$true
$script:starts=0
$script:signed=$false
function Get-Process {
  param($Name,$ErrorAction)
  if($script:active){[pscustomobject]@{SessionId=$session;Path=$image}}
}
function Start-Sleep {param($Milliseconds)}
function Start-Process {
  param($FilePath,$WorkingDirectory,$WindowStyle)
  if(!$script:signed){throw 'Skipped publisher check'}
  $script:starts++
  $script:active=$true
}
function Get-AuthenticodeSignature {
  param($LiteralPath)
  $cert=New-Object PSObject
  Add-Member -InputObject $cert -MemberType ScriptMethod -Name GetNameInfo -Value {return $publisher}
  $script:signed=$true
  [pscustomobject]@{Status='Valid';SignerCertificate=$cert}
}
function Invoke-Fixture {
${script}
}
Invoke-Fixture
if($script:starts -ne 0){throw 'Unexpected restart'}
$script:active=$false
Invoke-Fixture
if($script:starts -ne 1){throw 'Expected exactly one launch'}
`;
    const output=cp.execFileSync(exe,[...args.slice(0,-1),stub],{encoding:'utf8',windowsHide:true});
    const results=output.trim().split(/\r?\n/).map(line=>JSON.parse(line));
    assert.deepEqual(results.map(r=>[r.running,r.started]),[[true,false],[true,true]]);
  });
test('reject a redirected desktop work directory before launching a client',async t=>{
  const f=fixture(t,'workbuddy');
  const original=fs.promises.realpath;
  t.mock.method(fs.promises,'realpath',async file=>file===f.cwd?path.join(f.cwd,'other'):original(file));
  assert.equal(await f.provider.check('workbuddy'),false);
  assert.equal(f.records.length,0);
});
