'use strict';
// Separate, opt-in CLI history. This adapter never writes to desktop storage.
const fs = require('node:fs');
const cp = require('node:child_process');
const os = require('node:os');
const path = require('node:path');

const evidence = {route:'cli-only',desktopVerified:false};
const efforts = new Set(['none','minimal','low','medium','high','xhigh','max']);
const text = v => typeof v === 'string' && v.trim() && !v.includes('\0');
const exePath = () => path.join(os.homedir(),'AppData','Local','doubao_cli','app','current','doubao.exe');
const normalize = s => s.replace(/\r\n/g,'\n').trim();

function environment() {
  // Never pass the host's API keys, workspace tokens, or prompt via argv.
  const env={};
  for(const k of ['SystemRoot','WINDIR','SystemDrive','ProgramFiles','ProgramFiles(x86)','USERPROFILE',
    'LOCALAPPDATA','APPDATA','PROGRAMDATA','TEMP','TMP','USERNAME','USERDOMAIN','PATH','PATHEXT',
    'ComSpec','HOMEDRIVE','HOMEPATH','PROCESSOR_ARCHITECTURE','COMPUTERNAME','SESSIONNAME','PUBLIC']){
    if(process.env[k])env[k]=process.env[k];
  }
  return env;
}
function invoke(exe,args,input='',timeout=30000) {
  const r=cp.spawnSync(exe,args,{cwd:path.dirname(exe),input,env:environment(),encoding:'utf8',shell:false,
    windowsHide:true,timeout,maxBuffer:8*1024*1024});
  if(r.status!==0||r.error)throw Error('Doubao CLI unavailable or request unconfirmed.');
  return r.stdout.trim();
}

function check() {
  const exe=exePath();
  if(process.platform!=='win32'||!fs.existsSync(exe))return {...evidence,installed:false,compatible:false};
  try {
    const shell=path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
    const script=String.raw`
$ErrorActionPreference='Stop'
$file=Join-Path $env:USERPROFILE 'AppData\Local\doubao_cli\app\current\doubao.exe'
$sig=Get-AuthenticodeSignature -LiteralPath $file
if($sig.Status -ne 'Valid' -or $sig.SignerCertificate.GetNameInfo('SimpleName',$false) -ne 'Beijing Feishu Technology Co.,Ltd.'){exit 1}
`;
    if(path.relative(exe,fs.realpathSync.native(exe)) || path.relative(os.homedir(),process.env.USERPROFILE))throw Error();
    invoke(shell,['-NoProfile','-NonInteractive','-Command',script]);
    const version=/^doubao (\d+\.\d+\.\d+)$/.exec(invoke(exe,['--version']))?.[1];
    return {...evidence,installed:true,version,compatible:version==='2.41.1'};
  }catch{return {...evidence,installed:true,compatible:false}}
}

function result(raw,kind) {
  let row;
  try{row=JSON.parse(raw)}catch{throw Error('Unexpected Doubao response.')}
  if(row?.type!=='result'||row.subtype!=='success'||row.is_error!==false||row.result?.type!==kind||
    [row,row.result].some(contradictory))
    throw Error('Doubao did not confirm success.');
  return row;
}

function contradictory(part){
  return !part||typeof part!=='object'||Array.isArray(part)||part.error||part.is_error||part.isError||
    (part.success!==undefined&&part.success!==true)||part.cancelled||part.canceled||
    [part.exit_code,part.exitCode].some(x=>x!=null&&x!==0)||
    [part.status,part.stop_reason,part.stopReason,part.finish_reason,part.finishReason].some(
      x=>x!=null&&(typeof x!=='string'||!/^(success|succeeded|done|completed|finished|end_turn|stop)$/i.test(x)))||
    [part.permission_denials,part.permissionDenials].some(x=>x!==undefined&&(!Array.isArray(x)||x.length));
}

// Exports may contain only query/response. Any supplied identifiers must
// agree with the actual CLI result, even if the answer text happens to match.
function matches(part,sessionId,model){
  return [part.session_id,part.sessionId].every(x=>x===undefined||x===sessionId)&&
    [part.model_id,part.modelId].every(x=>x===undefined||x===model);
}

function guardDirectory(cwd){
  let before;
  try{
    before=fs.statSync(cwd,{bigint:true});
    if(!before.isDirectory()||path.relative(cwd,fs.realpathSync.native(cwd)))throw Error();
  }catch{throw Error('Require an existing physical working directory.')}
  return ()=>{
    try{
      const current=fs.statSync(cwd,{bigint:true});
      if(!current.isDirectory()||current.dev!==before.dev||current.ino!==before.ino||path.relative(cwd,fs.realpathSync.native(cwd)))throw Error();
    }catch{throw Error('Directory changed. No dispatch.')}
  };
}

function catalog(exe) {
  const rows=result(invoke(exe,['model','list','--json']),'model_list').result.models;
  if(!Array.isArray(rows))throw Error('Invalid Doubao catalog.');
  const items=rows.filter(row=>text(row?.id)&&/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(row.id)&&
    text(row.name)&&!['auto','9'].includes(row.id.toLowerCase())&&!/^auto$/i.test(row.name.trim())&&
    Array.isArray(row.efforts)&&rows.filter(v=>v?.id===row.id).length===1).map(row=>({
    id:row.id,name:row.name,thinkingLevels:row.efforts.filter(x=>efforts.has(x)),contextWindows:[],available:true
  }));
  return {...evidence,items};
}

function reserve(id) {
  let dir=os.homedir();
  for(const name of ['AppData','Local','Cross-Agent','oss-doubao','receipts']){
    dir=path.join(dir,name);
    if(!fs.existsSync(dir))fs.mkdirSync(dir,{mode:0o700});
    const s=fs.lstatSync(dir);
    if(s.isSymbolicLink()||!s.isDirectory())throw Error('Unsafe receipts directory.');
  }
  const file=path.join(dir,id.toLowerCase()+'.json');
  try{fs.writeFileSync(file,JSON.stringify({status:'reserved'}),{flag:'wx',mode:0o600})}
  catch{throw Error('Cannot reserve request. Check existing CLI history before retrying.')}
  return file;
}

function run(action,q={},live=false,view=false){
  if(!['doctor','models','send'].includes(action)||!q||Array.isArray(q)||typeof q!=='object'||
      Object.keys(q).some(k=>action!=='send'||!['requestId','task','model','cwd','thinking'].includes(k)))
    throw Error('Unsupported Doubao CLI action or parameters.');
  if(action==='send'&&(live!==true||!text(q.task)||q.task.length>12000||!text(q.model)||
     !text(q.requestId)||!/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(q.requestId)||
     !text(q.cwd)||!path.isAbsolute(q.cwd)||!(/^[a-z]:[\\/]/i.test(q.cwd))))
    throw Error('Require --cli-only --live, absolute local cwd, task, exact model ID and UUID requestId.');
  const verify=action==='send'?guardDirectory(q.cwd):null;
  const info=check();
  if(action==='doctor')return info;
  if(!info.compatible)throw Error('Require the signed Doubao CLI 2.41.1 on Windows.');
  const exe=exePath();
  const list=catalog(exe);
  if(action==='models')return list;
  const item=list.items.find(x=>x.id===q.model);
  if(!item||(q.thinking!==undefined&&!item.thinkingLevels.includes(q.thinking)))
    throw Error('Unsupported Doubao model or effort. Check models and obtain approval.');
  verify();
  const cwd=fs.realpathSync.native(q.cwd);
  const file=reserve(q.requestId);
  const args=['-C',cwd,'--model',item.id,...(q.thinking?['--effort',q.thinking]:[]),
      '--permission-mode','ask_always'];
  function confirm(raw){
    verify();
    const row=result(raw,'text');
    verify();
    const sessionId=row.session_id,answer=row.result.content;
    if(!text(sessionId)||!/^\d{1,32}$/.test(sessionId)||!text(answer)||
       !matches(row,sessionId,item.id)||!matches(row.result,sessionId,item.id))throw Error();
    fs.writeFileSync(file,JSON.stringify({status:'review',sessionId}));
    const turns=JSON.parse(invoke(exe,['--export',sessionId]));
    if(!Array.isArray(turns)||turns.length!==1||contradictory(turns[0])||!matches(turns[0],sessionId,item.id)||
       normalize(turns[0].query)!==normalize(q.task)||
       normalize(turns[0].response)!==normalize(answer))throw Error();
    verify();
    fs.writeFileSync(file,JSON.stringify({status:'confirmed',sessionId}));
    return {...evidence,requestId:q.requestId,sessionId,sessionEvidence:'cli-export',answer,
      model:item.id,modelEvidence:'requested',modelCheck:'unverified',thinking:q.thinking??null};
  }
  function fail(){throw Error('Unconfirmed Doubao request '+q.requestId+'. Inspect the original CLI history. Do not resubmit.')}
  if(view===true)return require('./doubao-desktop.cjs').send(exe,args,environment(),q.task,verify,confirm).catch(fail);
  try{
    verify();
    return confirm(invoke(exe,[...args,'--json','-p','-'],q.task,600000));
  }catch{return fail()}
}
module.exports={run};
