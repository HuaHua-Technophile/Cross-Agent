'use strict';

const cp = require('node:child_process');
const path = require('node:path');
const supported = name => name === 'workbuddy' || name === 'raccoon';
function requireState(ok, message) {
  if (!ok) throw Error(message);
}

const environment=require('./environment.cjs');

function json(exe, args, cwd, timeout) {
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
      proc.stdin.end();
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

module.exports = {wake,environment};

if(require.main===module){
  wake(process.argv[2]).then(value=>console.log(JSON.stringify(value))).catch(()=>{process.exitCode=1});
}
