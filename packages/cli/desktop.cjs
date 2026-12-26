'use strict';

// The host supplies a trusted installation path and one physical discussion
// directory. Neither the launcher nor the CLI path comes from a chat event.
const cp = require('node:child_process');
const fs = require('node:fs/promises');
const {statSync,realpathSync}=require('node:fs');
const path = require('node:path');
const {createHash} = require('node:crypto');

const text = x => typeof x === 'string' && x.trim().length > 0 && !x.includes('\0');
const uuid = x => text(x) && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(x);
const turn = (name,id) => name === 'workbuddy' ? text(id) && /^[a-f0-9]{32}$/.test(id) : uuid(id);
const supported = name => name === 'workbuddy' || name === 'raccoon';
const sameDirectory = (a,b) => text(a) && path.isAbsolute(a) && !path.relative(a,b);
function requireState(ok, message) {
  if (!ok) throw Error(message);
}

function environment() {
  const env = {PYTHONDONTWRITEBYTECODE:'1', PYTHONIOENCODING:'utf-8'};
  for (const k of ['SystemRoot','SystemDrive','WINDIR','COMSPEC','TEMP','TMP','PATH','PATHEXT',
    'USERPROFILE','HOMEDRIVE','HOMEPATH','USERDOMAIN','USERNAME','LOCALAPPDATA','APPDATA',
    'ProgramFiles','ProgramW6432','ProgramFiles(x86)','ProgramData','AllUsersProfile',
    'PROCESSOR_ARCHITECTURE','COMPUTERNAME','SESSIONNAME','PUBLIC']) {
    if (process.env[k]) env[k] = process.env[k];
  }
  // WorkBuddy's Python helper invokes Node by name. Prefer this same runtime
  // even when the operator launched it by an absolute path outside PATH.
  env.PATH=[path.dirname(process.execPath),env.PATH].filter(Boolean).join(path.delimiter);
  return env;
}

function json(exe, args, cwd, timeout, input='') {
  return new Promise((resolve,reject) => {
    // Never surface raw stdout, stderr, environment or command-line errors.
    const fail = () => reject(Error('Desktop request unconfirmed. Inspect local history before retrying.'));
    try {
      const proc = cp.execFile(exe,args,{cwd,env:environment(),encoding:'utf8',
        windowsHide:true,shell:false,timeout,maxBuffer:8*1024*1024},(error,out) => {
        if (error) return fail();
        try { resolve(JSON.parse(out)); } catch { fail(); }
      });
      proc.stdin.on('error',fail);
      proc.stdin.end(input);
    } catch { fail(); }
  });
}

const starting = new Map();
async function wake(name) {
  requireState(supported(name),'Unknown desktop product.');
  if (starting.has(name)) return starting.get(name);
  const shell = path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
  const script = String.raw`
$ErrorActionPreference='Stop'
$product='${name}'
if ($product -eq 'workbuddy') {
  $launcher=Join-Path $env:LOCALAPPDATA 'Programs\WorkBuddy\WorkBuddy.exe'
  $image=Join-Path $env:LOCALAPPDATA 'Programs\WorkBuddy\versions\5.13.2\WorkBuddy-app.exe'
  $publisher='Tencent Technology (Shenzhen) Company Limited'
} else {
  $launcher=Join-Path $env:ProgramFiles '@raccoonoffice-desktop\商汤小浣熊.exe'
  $image=$launcher
  $publisher='上海禹幻科技有限公司'
}
$session=[Diagnostics.Process]::GetCurrentProcess().SessionId
function Test-CrossAgentClient {
  $processName=[IO.Path]::GetFileNameWithoutExtension($image)
  return @(Get-Process -Name $processName -ErrorAction SilentlyContinue |
    Where-Object { $_.SessionId -eq $session -and $_.Path -eq $image }).Count -gt 0
}
$started=$false
if (!(Test-CrossAgentClient)) {
  $sig=Get-AuthenticodeSignature -LiteralPath $launcher
  if ($sig.Status -ne 'Valid' -or $sig.SignerCertificate.GetNameInfo('SimpleName',$false) -ne $publisher) {
    throw 'Check desktop publisher'
  }
  Start-Process -FilePath $launcher -WorkingDirectory (Split-Path -Parent $launcher) -WindowStyle Hidden
  $started=$true
  $watch=[Diagnostics.Stopwatch]::StartNew()
  do { Start-Sleep -Milliseconds 500 } until ((Test-CrossAgentClient) -or $watch.Elapsed.TotalSeconds -ge 30)
}
@{product=$product;running=(Test-CrossAgentClient);started=$started} | ConvertTo-Json -Compress
`;
  const pending = json(shell,['-NonInteractive','-NoProfile','-Command',script],path.dirname(shell),50000)
    .then(row => {
      requireState(row?.product===name && row.running===true && typeof row.started==='boolean','Desktop not running.');
      return {running:true,started:row.started};
    }).finally(()=>starting.delete(name));
  starting.set(name,pending);
  return pending;
}

// Allow a two-hour Raccoon turn plus process teardown, wake and five
// read-only subprocesses (catalog, last, resolve twice, final readback).
const raccoonSendTimeoutMs=(7200+1200)*1000;
function createDesktop({cwd,cli}) {
  requireState([cwd,cli].every(p=>text(p) && path.isAbsolute(p) &&
    (process.platform!=='win32'||/^[a-z]:[\\/]/i.test(p))),'Absolute local paths required.');
  const cliDir = path.dirname(cli), inFlight = new Set();
  const targets=[cwd,cli].map(file=>({file,identity:statSync(file,{bigint:true})}));
  function bound(){
    for(const {file,identity} of targets){
      const current=statSync(file,{bigint:true});
      requireState(sameDirectory(realpathSync.native(file),file)&&current.dev===identity.dev&&
        current.ino===identity.ino,'Desktop target changed.');
    }
  }
  const invoke = async (action,name,input) => {
    bound();
    const result=await json(process.execPath,
    [cli,action,name,...(action==='send'?['--live']:[])],cliDir,
    action==='send'?(name==='raccoon'?raccoonSendTimeoutMs:850000):100000,
    input ? JSON.stringify(input) : '');
    bound();
    return result;
  };
  async function ready(name) {
    requireState(supported(name),'Unknown desktop product.');
    requireState(sameDirectory(await fs.realpath(cwd),cwd) && (await fs.stat(cwd)).isDirectory() &&
      sameDirectory(await fs.realpath(cli),cli) && (await fs.stat(cli)).isFile(),'Check local paths.');
    const doctor = await invoke('doctor',name);
    requireState(doctor.compatible===true && (name!=='workbuddy'||doctor.extension==='installed'),
      'Check desktop installation and compatibility.');
    await wake(name);
    const catalog = await invoke('models',name);
    requireState(catalog.configured===true && text(catalog.saved?.model),'Configure product preferences first.');
    return catalog.saved;
  }
  async function check(name) {
    try { await ready(name); return true; } catch { return false; }
  }
  async function run(name,task,prior,requestId,title) {
    const wb = name==='workbuddy';
    requireState(supported(name) && uuid(requestId) && text(task) && task.length<=12000 &&
      !/<\/?user_query\b/i.test(task),'Invalid discussion request.');
    const prompt = task.replace(/^\uFEFF/,'').replace(/\r\n/g,'\n').replace(/\n+$/,'');
    requireState(text(prompt) && !prompt.includes('\r'),'Invalid prompt.');
    const prev = prior==null ? null : {sessionId:prior.sessionId,after:prior.runId};
    requireState(prev ? uuid(prev.sessionId) && turn(name,prev.after) :
      text(title) && title.length<=64 && !/[\x00-\x1f\x7f]/.test(title),'Invalid title or continuation.');
    requireState(!inFlight.has(name),'Desktop busy.');
    inFlight.add(name);
    try {
      const saved = await ready(name);
      const last = sessionId => invoke('last',name,{cwd,sessionId});
      function complete(row,sessionId) {
        return row?.sessionId===sessionId && uuid(row.desktopId) && turn(name,row.runId) &&
          sameDirectory(row.workspace,cwd) && row.status==='complete' && row.modelCheck==='verified' &&
          text(row.model) && text(row.answer) && (wb ?
            row.desktopId===sessionId && row.origin==='workspace' && row.canSend===false &&
              Number.isSafeInteger(row.turns) && row.turns>0 :
            row.writerProbe==='readable' && row.runtimeSettingsCheck!=='mismatch');
      }
      const before = prev && await last(prev.sessionId);
      if (prev) requireState(complete(before,prev.sessionId) && before.runId===prev.after,'Desktop turn changed or busy.');
      // An existing session retains its own confirmed settings even after a
      // preference change. Never spread a raw receipt into the next request.
      const choice = before || saved;
      const settings = Object.fromEntries(['model','thinking','contextWindow']
        .filter(k=>choice[k]!=null).map(k=>[k,choice[k]]));
      const row = await invoke('send',name,{cwd,requestId,task:prompt,...settings,...(prev||{title})});
      requireState(row?.requestId===requestId && uuid(row.sessionId) && uuid(row.desktopId) &&
        turn(name,row.runId) && text(row.answer) && row.modelCheck==='verified' && sameDirectory(row.workspace,cwd) &&
        (!prev || (row.sessionId===prev.sessionId && row.desktopId===before.desktopId && row.runId!==prev.after)) &&
        (wb ? row.ordinaryDirect===true && row.clientMode==='extension' && row.restarted===false &&
          row.origin==='workspace' && row.status==='complete' && row.turns===(before?.turns??0)+1 :
          row.closeAcknowledged===true && row.runtimeSettingsCheck!=='mismatch'),'Native receipt mismatch.');
      const result = await last(row.sessionId);
      requireState(complete(result,row.sessionId) && result.desktopId===row.desktopId && result.runId===row.runId &&
        result.answer===row.answer && Object.keys(settings).every(k=>row[k]===settings[k] && result[k]===settings[k]) &&
        (!wb || (row.turns===result.turns && row.spaceId===result.spaceId)) &&
        result.inputSha256===createHash('sha256').update(prompt).digest('hex'),'Native readback mismatch.');
      return {sessionId:result.sessionId,runId:result.runId,model:result.model,answer:result.answer};
    } finally { inFlight.delete(name); }
  }
  return {check,run};
}

module.exports = {createDesktop,wake,environment,raccoonSendTimeoutMs};

if(require.main===module){
  wake(process.argv[2]).then(value=>console.log(JSON.stringify(value))).catch(()=>{process.exitCode=1});
}
