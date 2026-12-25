'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'), path=require('node:path'), os=require('node:os');
const cp=require('node:child_process');
const {randomUUID,createHash}=require('node:crypto');

// Execute the actual process-selection logic with fully synthetic process rows.
// No vendor executable, WMI query or visible desktop is needed.
test('WorkBuddy accepts the unique tray host, rejects ambiguous, debug and replaced processes',
  {skip:process.platform!=='win32'},()=>{
  const source=fs.readFileSync(require.resolve('../packages/workbuddy/workbuddy-direct.py'),'utf8');
  const script=source.match(/def ordinary_process\(\):\s+script=r"""([\s\S]*?)"""/)[1];
  const harness=`
$ErrorActionPreference='Stop'
$env:CA_WB_IMAGE='fixture.exe'
$stamp=[DateTime]::UtcNow
function New-FixtureProcess($id,$parent,$command) {
  [pscustomobject]@{SessionId=[Diagnostics.Process]::GetCurrentProcess().SessionId
    ProcessId=$id;ParentProcessId=$parent;ExecutablePath='fixture.exe';CreationDate=$stamp;CommandLine=$command}
}
function Get-CimInstance {
  param($ClassName,$Filter,$OperationTimeoutSec)
  New-FixtureProcess 1 0 $script:cmd
  New-FixtureProcess 2 1 'fixture.exe --stdio'
  New-FixtureProcess 3 1 'fixture.exe --type=renderer'
  if($script:extra){New-FixtureProcess 4 0 'fixture.exe'}
}
function Get-Process {
  param($Id,$ErrorAction)
  [pscustomobject]@{Id=$Id;Path='fixture.exe';Responding=$true;MainWindowHandle=0
    StartTime=$stamp.AddSeconds($script:drift)}
}
function Read-FixtureIdentity {
  try { ${script} } catch { return 'rejected' }
}
$script:cmd='fixture.exe';$script:extra=$false;$script:drift=0
(Read-FixtureIdentity | ConvertFrom-Json).pid
$script:extra=$true
Read-FixtureIdentity
$script:extra=$false;$script:cmd='fixture.exe --remote-debugging-port=12345'
Read-FixtureIdentity
$script:cmd='fixture.exe';$script:drift=1
Read-FixtureIdentity`;
  const out=cp.execFileSync('pwsh',['-NoProfile','-NonInteractive','-Command',harness],{encoding:'utf8',windowsHide:true});
  assert.deepEqual(out.trim().split(/\r?\n/),['1','rejected','rejected','rejected']);
});

function fixture(t,name){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'ca-receipt-'));
  const file=require.resolve('../packages/'+name+'/index.cjs');
  const wb=name==='workbuddy';
  t.after(()=>{delete require.cache[file];fs.rmSync(root,{recursive:true,force:true})});
  t.mock.method(os,'homedir',()=>root);
  if(wb)t.mock.method(require('../packages/workbuddy/provision.cjs'),'inspect',()=>({installed:true}));
  const selection={model:'test-model',thinking:'high',contextWindow:1000};
  const catalog={items:[{id:selection.model,available:true,thinkingLevels:['high'],contextWindows:[1000]}]};
  const sid=randomUUID(), desktopId=wb?sid:randomUUID(),spaceId=randomUUID();
  const turn=()=>wb?randomUUID().replaceAll('-',''):randomUUID();
  const prior={...selection,desktopId,spaceId,sessionId:sid,runId:turn(),workspace:root,
    modelCheck:'verified',writerProbe:'readable',status:'complete',origin:'workspace',turns:1};
  const q={requestId:randomUUID(),cwd:root,sessionId:sid,after:prior.runId,task:'a\r\nb\r\n'};
  const row={...prior,requestId:q.requestId.replaceAll('-',''),answer:'result',runId:turn(),turns:2,
    listed:true,clientPid:123,clientStarted:'start',windowId:randomUUID(),extensionPid:456,
    ordinaryDirect:true,clientMode:'extension',restarted:false,closeAcknowledged:true,
    inputSha256:createHash('sha256').update('a\nb').digest('hex')};
  const mock={q,prior,row,reply:{},saved:{},sent:0};
  const ok=value=>({status:0,stdout:JSON.stringify(value)});
  t.mock.method(cp,'spawnSync',(_binary,args,options)=>{
    if(args.includes('models'))return ok({ok:true,catalog});
    if(args.includes('--models'))return ok(catalog);
    if(args.includes('--resolve'))return ok({cwd:root,spaceId,...selection});
    if(args.includes('--last')||args.includes('--handoff'))return ok(mock.dispatched?{...row,...mock.saved}:prior);
    if(args.includes('--ask')||args.includes('--live')){
      mock.sent++;
      mock.dispatched=true;
      if(!wb)assert.ok(options.timeout>Number(args[args.indexOf('--timeout')+1])*1000);
      return ok({...row,...mock.reply});
    }
    assert.fail('Unexpected subprocess');
  });
  delete require.cache[file];
  const {run}=require(file);
  mock.send=()=>{mock.dispatched=false;return run('send',q,true)};
  return mock;
}

test('WorkBuddy verifies normalized prompt, native origin, model settings and response identity',t=>{
  const f=fixture(t,'workbuddy');
  assert.equal(f.send().answer,'result');
  for(const change of [{clientMode:'other'},{restarted:true},{origin:'scheduled'},{ordinaryDirect:false},
    {requestId:'wrong'},{inputSha256:'wrong'},{answer:' '},{runId:f.q.after},{thinking:'low'},{contextWindow:1},{runId:'bad'}]){
    f.reply=change;
    assert.throws(f.send,/receipt mismatch/i,JSON.stringify(change));
  }
});

test('WorkBuddy rejects noncanonical request IDs before handing off to Python',t=>{
  const f=fixture(t,'workbuddy');
  f.q.requestId='{'+f.q.requestId+'}';
  assert.throws(f.send);
  assert.equal(f.sent,0);
});

test('Raccoon preflight does not consume the request ID on a busy or stale turn',t=>{
  const f=fixture(t,'raccoon'),snapshot={...f.prior};
  for(const change of [{writerProbe:'busy'},{status:'running'},{sessionId:randomUUID()},
    {runId:randomUUID()},{modelCheck:'unverified'},{runtimeSettingsCheck:'mismatch'}]){
    Object.assign(f.prior,snapshot,change);
    assert.throws(f.send,/stale|busy|inconsistent/i);
  }
  assert.equal(f.sent,0);
  Object.assign(f.prior,snapshot,{runtimeSettingsCheck:'matched-local'});
  assert.equal(f.send().runId,f.row.runId);
  assert.throws(f.send,/EEXIST/);
  assert.equal(f.sent,1);
});

test('Raccoon verifies desktop identity across continuation and both receipts',t=>{
  const f=fixture(t,'raccoon');
  assert.equal(f.send().answer,'result');
  for(const change of [{saved:{status:'running'}},{saved:{answer:''}},{saved:{sessionId:randomUUID()}},
    {saved:{inputSha256:'wrong'}},{reply:{model:'wrong'}},{reply:{workspace:path.dirname(f.q.cwd)}},
    {row:{desktopId:randomUUID()}}]){
    f.q.requestId=randomUUID();
    f.saved=change.saved||{};
    f.reply=change.reply||{};
    Object.assign(f.row,change.row);
    assert.throws(f.send,/receipt mismatch/i,JSON.stringify(change));
  }
});
