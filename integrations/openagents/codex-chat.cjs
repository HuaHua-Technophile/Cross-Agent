'use strict';
// Local discussion only. Work in an empty directory; never inherit the caller's
// configured MCP services, tool IPC, API keys, hooks or desktop thread.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const childProcess = require('node:child_process');
const {randomUUID} = require('node:crypto');
const features = [
  'shell_tool','unified_exec','shell_snapshot','apps','plugins','computer_use',
  'in_app_browser','browser_use','browser_use_external','hooks','image_generation',
  'memories','multi_agent_v2','mcp_connection_sharing','skill_mcp_dependency_install',
  'goals','view_image','sleep_tool','unbounded_connection_retries'
];

function environment(cwd) {
  const env = {};
  for (const name of ['SystemRoot','WINDIR','ProgramFiles','ProgramData','LOCALAPPDATA','APPDATA',
    'USERPROFILE','HOMEDRIVE','HOMEPATH','USERDOMAIN','USERNAME','SystemDrive','ComSpec','PATHEXT']) {
    if (process.env[name]) env[name] = process.env[name];
  }
  const system = path.join(env.SystemRoot,'System32');
  env.PATH=[system,env.SystemRoot,path.join(system,'WindowsPowerShell','v1.0'),
    path.join(env.ProgramFiles,'PowerShell','7')].join(';');
  env.TEMP=env.TMP=cwd;
  return env;
}
async function isolated(fn) {
  if (process.platform !== 'win32') throw Error('Windows Codex desktop required');
  const tmp=fs.mkdtempDisposableSync(path.join(os.tmpdir(),'oa-codex-'));
  try { return await fn(tmp.path); } finally { tmp.remove(); }
}
function invoke(exe,args,cwd,timeout,input='') {
  return new Promise((resolve,reject)=>{
    const child=childProcess.spawn(exe,args,{shell:false,windowsHide:true,stdio:'pipe',cwd,env:environment(cwd)});
    const timer=setTimeout(()=>fail('timeout'),timeout);
    let output='',errors='',done=false;
    function fail(reason) {
      if(done)return;
      done=true;
      clearTimeout(timer);
      child.kill();
      reject(Error('Codex '+reason+'. Do not automatically resubmit.'));
    }
    child.on('error',()=>fail('process unavailable'));
    child.stdin.on('error',()=>fail('input failed'));
    child.stdout.setEncoding('utf8').on('data',part=>{
      output+=part;
      if(output.length>1024*1024)fail('output limit');
    });
    child.stderr.setEncoding('utf8').on('data',part=>{
      if(errors.length<4096)errors+=part.slice(0,4096-errors.length);
    });
    child.on('close',code=>{
      clearTimeout(timer);
      if(done)return;
      if(code!==0)return fail('exit '+code);
      done=true;
      resolve({output,errors});
    });
    child.stdin.end(input,'utf8');
  });
}
async function executable(cwd) {
  const ps=path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
  const script=String.raw`
$ErrorActionPreference='Stop'
$packages=@(Get-AppxPackage -Name OpenAI.Codex)
if ($packages.Count -ne 1) { throw 'Expected one Codex package' }
$exe=Join-Path $packages[0].InstallLocation 'app\resources\codex.exe'
$sig=Get-AuthenticodeSignature -LiteralPath $exe
if ($sig.Status -ne 'Valid' -or $sig.SignerCertificate.GetNameInfo('SimpleName',$false) -ne 'OpenAI OpCo, LLC') { throw 'Invalid signer' }
[Console]::Write($exe)`;
  const exe=(await invoke(ps,['-NonInteractive','-NoProfile','-Command',script],cwd,20000)).output.trim();
  if(!path.isAbsolute(exe)||path.basename(exe)!=='codex.exe')throw Error('Unverified Codex binary');
  const auth=await invoke(exe,['login','status'],cwd,10000);
  if(!/^Logged in using ChatGPT\s*$/m.test(auth.output+'\n'+auth.errors))throw Error('Codex needs ChatGPT sign-in');
  return exe;
}
async function check(model,effort) {
  return isolated(async cwd=>{
    const exe=await executable(cwd);
    const {output}=await invoke(exe,['exec','--help'],cwd,10000);
    if(!['--ignore-user-config','--ephemeral','--no-subagents','--no-read-memories','--sandbox','--web-search','--json']
      .every(opt=>output.includes(opt)))throw Error('Unsupported Codex client');
    return {compatible:true,model,effort};
  });
}
function parse(output,model) {
  let events;
  try { events=output.split(/\r?\n/).filter(Boolean).map(line=>JSON.parse(line)); }
  catch { throw Error('Invalid Codex event stream'); }
  const first=events[0],end=events.at(-1);
  if(first?.type!=='thread.started'||typeof first.thread_id!=='string'||!first.thread_id||events[1]?.type!=='turn.started'||
      end?.type!=='turn.completed')throw Error('Codex incomplete turn');
  const nativeTurn = end.turn_id ?? events[1].turn_id;
  if (events.flatMap(e=>e?.item?[e,e.item]:[e]).some(e => !e ||
      (e.turn_id !== undefined && (typeof e.turn_id !== 'string' || !e.turn_id.trim() || e.turn_id !== nativeTurn)) ||
      (e.thread_id !== undefined && e.thread_id !== first.thread_id))) throw Error('Codex turn identity mismatch');
  let answer;
  for(const event of events.slice(2,-1)){
    if(!event||!['item.started','item.completed','item.updated'].includes(event.type)||
        !['reasoning','agent_message'].includes(event.item?.type))throw Error('Unexpected Codex tool or event');
    if(event.type==='item.completed'&&event.item.type==='agent_message')answer=event.item.text;
  }
  if(typeof answer!=='string'||!answer.trim())throw Error('Codex response unavailable');
  return {answer:answer.trim(),model,sessionId:first.thread_id,
    runId:nativeTurn||randomUUID(),modelEvidence:'requested',
    runIdSource:nativeTurn?'codex':'local'};
}
async function run(task,model,effort) {
  if(typeof task!=='string'||!task.trim()||task.length>16000||task.includes('\0'))throw Error('Invalid Codex message');
  // Deliberately ignore the shared project directory; conversation is carried in task.
  return isolated(async folder=>{
    const exe=await executable(folder);
    const args=['-a','never','exec','--json','--ignore-user-config','--ephemeral','--skip-git-repo-check',
      '--sandbox','read-only','--web-search','disabled','--no-read-memories','--no-subagents',
      '--model',model,'-c','model_reasoning_effort="'+effort+'"','-c','forced_login_method="chatgpt"',
      '-c','project_doc_max_bytes=0','-c','mcp_servers={}',
      ...features.flatMap(key=>['-c','features.'+key+'=false']),'-'];
    const {output}=await invoke(exe,args,folder,120000,task);
    return parse(output,model);
  });
}
// Options belong to the local operator. Never read executable paths, model,
// effort, CLI switches or working directories from workspace messages.
function createCodex(config) {
  const {model,effort}=config||{};
  if (typeof model!=='string'||!/^[a-z0-9][a-z0-9._-]{0,127}$/i.test(model)||
      !['none','minimal','low','medium','high','xhigh','max'].includes(effort)||
      Object.keys(config).some(key=>!['model','effort'].includes(key)))
    throw Error('Set an explicit Codex model and reasoning effort');
  return {
    check:()=>check(model,effort),
    run:task=>run(task,model,effort)
  };
}
async function catalog(){
  return isolated(async cwd=>{
    const exe=await executable(cwd);
    const {output}=await invoke(exe,['debug','models','--bundled'],cwd,30000);
    const rows=JSON.parse(output).models;
    return rows.filter(row=>row.visibility==='list').map(row=>({
      model:row.slug, contextWindow:row.context_window,
      efforts:(row.supported_reasoning_levels||[]).map(level=>level.effort)
        .filter(e=>['none','minimal','low','medium','high','xhigh','max'].includes(e))
    })).filter(row=>row.efforts.length);
  });
}
module.exports={createCodex,catalog};
