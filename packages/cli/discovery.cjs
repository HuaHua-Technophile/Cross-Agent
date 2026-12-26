'use strict';

const cp = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const products = [
  ['workbuddy', 'WorkBuddy', 'native-desktop'],
  ['raccoon', '商汤小浣熊', 'native-desktop'],
  ['doubao', '豆包', 'cli-only'],
  ['codex', 'Codex', 'discovery-only'],
  ['trae-cn', 'TRAE CN', 'cli-only'],
  ['codearts', 'CodeArts Agent', 'cli-only'],
  ['qwenwork', '千问办公', 'diagnostics-only'],
  ['astudio', 'AStudio', 'diagnostics-only']
];

// Inspect only known installation locations and the current Windows session.
// No user-supplied command text, registry dump, process command line or app launch.
// Windows PowerShell provides the inbox Appx module even without pwsh installed.
const probeScript = String.raw`
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
$session=[Diagnostics.Process]::GetCurrentProcess().SessionId
$local=$env:LOCALAPPDATA
$programs=$env:ProgramFiles
$result=@{}
function Find-VersionedDesktop($base,$exe) {
  if (Test-Path -LiteralPath $base -PathType Container) {
    Get-ChildItem -LiteralPath $base -Directory | ForEach-Object { Join-Path $_.FullName $exe }
  }
}
foreach ($id in 'workbuddy','raccoon','doubao','codex','trae-cn','codearts','qwenwork','astudio') {
  try {
    $launcher=$null
    $paths=@(switch ($id) {
      'workbuddy' {
        $launcher="$local\Programs\WorkBuddy\WorkBuddy.exe"
        Find-VersionedDesktop "$local\Programs\WorkBuddy\versions" 'WorkBuddy-app.exe'
      }
      'raccoon' { "$programs\@raccoonoffice-desktop\商汤小浣熊.exe" }
      'doubao' {
        "$local\Doubao\Application\Doubao.exe"
        "$local\Doubao\Application\app\Doubao.exe"
      }
      'codex' {
        Get-AppxPackage -Name OpenAI.Codex | ForEach-Object {
          Join-Path $_.InstallLocation 'app\Codex.exe'
          Join-Path $_.InstallLocation 'app\ChatGPT.exe'
        }
      }
      'trae-cn' { "$local\Programs\Trae CN\Trae CN.exe" }
      'codearts' { "$programs\CodeArts Agent\codearts-agent.exe" }
      'qwenwork' {
        $launcher="$local\Programs\QwenWorkCN\Launcher.exe"
        Find-VersionedDesktop "$local\Programs\QwenWorkCN" 'QwenWorkCN.exe'
      }
      'astudio' { "$local\Programs\AStudio\AStudio.exe" }
    })
    $files=@($paths | Where-Object { Test-Path -LiteralPath $_ -PathType Leaf })
    $installed=$files.Count -gt 0 -or ($launcher -and (Test-Path -LiteralPath $launcher -PathType Leaf))
    $running=$false
    if ($files.Count -gt 0) {
      $names=@($files | ForEach-Object { [IO.Path]::GetFileNameWithoutExtension($_) } | Sort-Object -Unique)
      foreach ($item in (Get-Process -Name $names -ErrorAction Ignore)) {
        if ($item.SessionId -ne $session) { continue }
        if (!$item.Path) { $running=$null; continue }
        if ($item.Path -in $files) { $running=$true; break }
      }
    }
    $result[$id]=@{installed=$installed;running=$running}
  } catch { $result[$id]=$null }
}
try { $result.doubaoCli=Test-Path -LiteralPath "$local\doubao_cli\app\current\doubao.exe" -PathType Leaf }
catch { $result.doubaoCli=$null }
$result | ConvertTo-Json -Compress -Depth 3
`;

function probe() {
  const env = {};
  for (const key of ['SystemRoot','WINDIR','LOCALAPPDATA','ProgramFiles','ProgramData','USERPROFILE','TEMP','TMP']) {
    if (process.env[key]) env[key] = process.env[key];
  }
  if (![env.SystemRoot,env.ProgramFiles,env.LOCALAPPDATA].every(x => /^[a-z]:[\\/]/i.test(x))) return null;
  const shell = path.win32.join(env.SystemRoot,'System32','WindowsPowerShell','v1.0');
  env.PSModulePath = path.win32.join(shell,'Modules');
  env.PATH = [path.win32.join(env.SystemRoot,'System32'),shell].join(';');
  try {
    const result = cp.spawnSync(path.win32.join(shell,'powershell.exe'),
      ['-NoProfile','-NonInteractive','-Command',probeScript], {
        shell:false,windowsHide:true,encoding:'utf8',timeout:15000,maxBuffer:32768,
        cwd:shell,env,stdio:['ignore','pipe','ignore']
      });
    if (result.status!==0 || result.error) return null;
    const rows = JSON.parse(result.stdout);
    return rows && typeof rows==='object' && !Array.isArray(rows) ? rows : null;
  } catch { return null; }
}

// Resolve only the shipped bundle, the matching source checkout or a matching
// package beside a separately installed CLI. Never substitute a global module.
function componentPath(id) {
  if(!['raccoon','workbuddy','openagents'].includes(id))throw Error('Unknown component');
  const cli=require('./package.json');
  const oa=id==='openagents';
  const base=fs.realpathSync.native(__dirname);
  const bundled=fs.existsSync(path.join(base,'adapters'));
  let dir;
  if(bundled)dir=oa?path.join(base,id):path.join(base,'adapters',id);
  else{
    const parent=path.dirname(base);
    if(path.basename(parent)==='packages'&&path.basename(base)==='cli'){
      const root=path.dirname(parent);
      const pkg=JSON.parse(fs.readFileSync(path.join(root,'package.json'),'utf8'));
      if(pkg.name!=='cross-agent-workspace'||pkg.version!==cli.version)throw Error('Workspace mismatch');
      dir=path.join(root,oa?'integrations':'packages',id);
    }else if(path.basename(parent)==='@cross-agent'&&path.basename(path.dirname(parent))==='node_modules'){
      dir=path.join(parent,id);
    }else throw Error('Unknown installation layout');
  }
  if(!oa||path.basename(path.dirname(dir))==='@cross-agent'){
    const file=path.join(dir,'package.json');
    if(!fs.lstatSync(file).isFile())throw Error('Unexpected package manifest');
    const pkg=JSON.parse(fs.readFileSync(file,'utf8'));
    if(pkg.name!=='@cross-agent/'+id||pkg.version!==cli.version)throw Error('Package mismatch');
  }
  const entry=path.join(dir,'index.cjs');
  if(!fs.statSync(entry).isFile()||path.relative(entry,fs.realpathSync.native(entry)))
    throw Error('Unexpected component path');
  return entry;
}
function hasAdapter(id) {
  try { return !!componentPath(id); } catch { return false; }
}

const flag = value => typeof value==='boolean' ? value : null;
function discover() {
  const platform = process.platform;
  const rows = platform==='win32' ? probe() : null;
  const items = products.map(([id,name,route]) => {
    const installed = flag(rows?.[id]?.installed);
    const running = installed===false && rows?.[id]?.running===true ? null : flag(rows?.[id]?.running);
    const dispatchSupported = route==='native-desktop' && platform==='win32';
    const driver={doubao:'doubao','trae-cn':'coding-agents',codearts:'coding-agents',qwenwork:'office-agents',astudio:'office-agents'}[id];
    const adapterAvailable = driver ? fs.existsSync(path.join(__dirname,driver+'.cjs')) : dispatchSupported && hasAdapter(id);
    const readiness = driver&&platform==='win32'?(adapterAvailable?'unverified':'adapter-missing'):!dispatchSupported ? 'unsupported' : installed===null ? 'unknown' :
      !installed ? 'not-detected' : !adapterAvailable ? 'adapter-missing' : 'unverified';
    const nextAction = driver&&platform==='win32'?(adapterAvailable?'doctor':'install-adapter'):dispatchSupported ? (installed!==true ? 'check-installation' :
      !adapterAvailable ? 'install-adapter' : 'doctor') : null;
    return {id,name,route,installed,running,dispatchSupported,adapterAvailable,readiness,nextAction,
      ...(driver?{connector:'@cross-agent/'+id,cliOnlyRoute:route==='cli-only',requiresCliConsent:route==='cli-only'}:{}),
      ...(id==='codearts'?{requiresTui:true}:{}),
      ...(id==='doubao' ? {cliInstalled:flag(rows?.doubaoCli)} : {})};
  });
  const partial = items.some(row=>row.installed===null || row.running===null || row.cliInstalled===null);
  return {platform,probe:platform!=='win32'?'unsupported':!rows?'unavailable':partial?'partial':'ok',products:items};
}

module.exports={discover,componentPath};
