#!/usr/bin/env node
'use strict';
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),cp=require('node:child_process');
const {createHash}=require('node:crypto');
const shared=fs.existsSync(path.join(__dirname,'package.json'))?'./dispatch.cjs':'../../packages/cli/dispatch.cjs';
const {cliEnvironment,uuid,text,directory,guardDirectory,reserve}=require(shared);
const clean=x=>x&&typeof x==='object'&&!Array.isArray(x)&&!x.error&&!x.isError&&!x.is_error&&
  !x.cancelled&&!x.canceled&&(x.success===undefined||x.success===true)&&
  [x.permission_denials,x.permissionDenials].every(v=>v===undefined||Array.isArray(v)&&v.length===0)&&
  [x.status,x.finishReason,x.finish_reason,x.stopReason,x.stop_reason].every(v=>v===undefined||
    ['accepted','done','timed_out','success','completed','stop','end_turn'].includes(v))&&
  [x.exitCode,x.exit_code].every(n=>n==null||n===0);
const id=x=>typeof x==='string'&&/^[a-z0-9][a-z0-9_.:-]{0,150}$/i.test(x);
const digest=s=>createHash('sha256').update(s).digest('hex');
const signature=`
$ErrorActionPreference='Stop'
$s=Get-AuthenticodeSignature -LiteralPath $env:CA_ORCA
$v=(Get-Item -LiteralPath $env:CA_ORCA).VersionInfo
if($s.Status -ne 'Valid' -or $s.SignerCertificate.GetNameInfo('SimpleName',$false) -ne 'SignPath Foundation' -or
   $v.CompanyName -ne 'Stably AI' -or $v.ProductName -ne 'Orca' -or $v.FileDescription -ne 'Orca CLI Launcher' -or
   $v.ProductVersion -notmatch '^1\\.4\\.[0-9]+$'){exit 1}
$v.ProductVersion
`;
function connect(){
  const exe=path.join(os.homedir(),'AppData','Local','Programs','Orca','resources','bin','orca.exe');
  const env=cliEnvironment();
  const opts={env,shell:false,windowsHide:true,timeout:20000,maxBuffer:8*1024*1024,
    cwd:path.dirname(exe),encoding:'utf8',stdio:['ignore','pipe','ignore']};
  const stat=()=>{
    if(path.relative(exe,fs.realpathSync.native(exe)))throw Error();
    return fs.statSync(exe,{bigint:true});
  };
  const before=stat();
  const ps=path.join(env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
  const sig=cp.spawnSync(ps,['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(signature,'utf16le').toString('base64')],
    {...opts,env:{...env,CA_ORCA:exe}});
  if(sig.status!==0||sig.error||!/^1\.4\.\d+$/.test(sig.stdout.trim()))throw Error();
  let runtime;
  function call(args,timeout=20000){
    const now=stat();
    if(before.dev!==now.dev||before.ino!==now.ino||before.mtimeNs!==now.mtimeNs)throw Error();
    const r=cp.spawnSync(exe,[...args,'--environment','local','--json'],{...opts,timeout});
    if(r.error||r.signal||!(r.status===0||r.status===2&&args[1]==='wait'))throw Error();
    const msg=JSON.parse(r.stdout);
    if(!clean(msg)||msg.ok!==true||!clean(msg.result)||!text(msg._meta?.runtimeId)||
        (runtime&&runtime!==msg._meta.runtimeId)||(r.status===2)!==(msg.result.status==='timed_out'))throw Error();
    runtime=msg._meta.runtimeId;
    return msg.result;
  }
  const s=call(['status']);
  if(s.target?.kind!=='local'||s.runtime?.reachable!==true||s.runtime.state!=='ready'||s.runtime.runtimeId!==runtime)throw Error();
  return {call,version:sig.stdout.trim()};
}

function workspaceId(cwd,call=connect().call){
  const w=call(['worktree','show','--worktree','path:'+cwd]).worktree;
  if(!clean(w)||!text(w.id)||w.hostId!=='local'||w.isArchived!==false||directory(w.path)!==cwd)
    throw Error('Select an active local Orca workspace.');
  return w.id;
}

function run(action,q={},live=false){
  const send=action==='send',read=action==='read',wait=action==='wait',doctor=action==='doctor';
  const fields=doctor?[]:action==='agents'?['cwd']:['cwd','sessionId','agent','requestId',send?'task':'orcaRequestId'];
  if(!(doctor||action==='agents'||send||wait||read)||!q||typeof q!=='object'||Array.isArray(q)||
     Object.keys(q).some(k=>!fields.includes(k)&&!(wait&&k==='timeoutSeconds'))||
     fields.some(k=>!text(q[k]))||send&&(live!==true||q.task.trim()!==q.task||q.task.length>10000||
       /[\x00-\x1f\x7f-\x9f\u2028\u2029]/.test(q.task)||!q.task.isWellFormed())||
     (wait||read)&&!id(q.orcaRequestId)||(send||read||wait)&&(!uuid(q.sessionId)||!id(q.agent)||!uuid(q.requestId)))
    throw Error('Invalid Orca request or missing --live.');
  const seconds=q.timeoutSeconds===undefined?60:q.timeoutSeconds;
  if(!Number.isInteger(seconds)||seconds<1||seconds>600)throw Error('Expected timeoutSeconds from 1 to 600.');
  const ready={connector:'orca',ready:false};
  const cwd=doctor?null:directory(q.cwd);
  const verify=doctor?null:guardDirectory(cwd);
  let submitted=false;
  try{
    const {call,version}=connect();
    if(doctor)return {...ready,ready:true,version};
    const worktreeId=workspaceId(cwd,call);
    const list=call(['agent','list','--worktree','path:'+cwd]);
    if(list.truncated!==false||!Array.isArray(list.agents))throw Error();
    const chats=list.agents.filter(row=>clean(row)&&row.kind==='chat'&&row.hostId==='local'&&row.worktreeId===worktreeId&&
      uuid(row.orcaSessionId)&&id(row.agent)&&['working','blocked','waiting','done'].includes(row.state));
    verify();
    if(action==='agents')return {agents:chats.map(x=>({agent:x.agent,state:x.state,sessionId:x.orcaSessionId}))};
    const {sessionId,agent,requestId}=q;
    const matches=chats.filter(x=>x.orcaSessionId===sessionId);
    if(matches.length!==1||matches[0].agent!==agent)throw Error();
    const ref='orca_session_id:'+sessionId;
    const target=digest(JSON.stringify([cwd,worktreeId,sessionId,agent]));
    if(send){
      if(matches[0].state!=='done')throw Error();
      const file=reserve('orca',requestId);
      const task='[Request '+requestId+'] '+q.task;
      verify();
      submitted=true;
      const row=call(['agent','send',ref,task]);
      const r=row.receipt;
      if(row.status!=='accepted'||!clean(r)||r.v!==1||r.orcaSessionId!==sessionId||r.kind!=='chat'||!id(r.requestId)||
        !['admitted_queued','admitted_submitted'].includes(r.delivery))throw Error();
      verify();
      const ticket={sessionId,agent,requestId,orcaRequestId:r.requestId};
      fs.writeFileSync(file,JSON.stringify({target,task:digest(task),...ticket}));
      return {...ticket,status:'accepted'};
    }
    const file=path.join(os.homedir(),'AppData','Local','Cross-Agent','oss-orca','receipts',requestId.toLowerCase()+'.json');
    if(path.relative(file,fs.realpathSync.native(file)))throw Error();
    const record=JSON.parse(fs.readFileSync(file,'utf8'));
    const {orcaRequestId}=q;
    if(record.target!==target||record.requestId!==requestId||record.sessionId!==sessionId||
       record.agent!==agent||record.orcaRequestId!==orcaRequestId)throw Error();
    const timeout=read?1:seconds;
    const turn=call(['agent','wait',orcaRequestId,'--timeout',String(timeout)],timeout*1000+15000);
    verify();
    if(turn.requestId!==orcaRequestId||turn.orcaSessionId!==sessionId)throw Error();
    const ticket={sessionId,agent,requestId,orcaRequestId};
    if(turn.status==='timed_out')return {...ticket,status:'timed_out'};
    if(turn.status!=='done'||turn.turn!=='own'||turn.outcome!=='success')throw Error();
    if(wait)return {...ticket,status:'done',outcome:'success'};
    const history=call(['agent','read',ref,'--limit','100']);
    verify();
    if(history.orcaSessionId!==sessionId||history.agent!==agent||history.kind!=='chat'||history.source!=='chat'||
        history.state!=='done'||!Array.isArray(history.entries))throw Error();
    const i=history.entries.findLastIndex(x=>x.kind==='message'&&x.role==='user');
    const last=history.entries.at(-1);
    if(i<0||digest(history.entries[i].text)!==record.task||last.kind!=='message'||last.role!=='assistant'||!text(last.text)||
        history.entries.slice(i).some(e=>!clean(e)||e.shortened||e.pending||e.kind==='error'||e.role==='system'||
          (e.kind==='tool'&&e.state!=='completed')))throw Error();
    return {...ticket,status:'done',answer:last.text};
  }catch{
    if(doctor)return ready;
    if(submitted)throw Error('Orca delivery uncertain. Inspect the original chat. Do not send again.');
    throw Error('Orca local chat or receipt unconfirmed. Check the workspace, agent and request. Do not replay.');
  }
}
function main(argv){
  const [action,...flags]=argv;
  if(!argv.length||action==='--help')return console.log('cross-agent-orca doctor | agents | send --live | wait | read (JSON stdin) | plugin --cli ABSOLUTE_ENTRY [--live --allow-dir ABSOLUTE_DIRECTORY] (prints manifest JSON)');
  if(action==='plugin')return require('./plugin.cjs').main(flags);
  if(action==='send'?flags.length!==1||flags[0]!=='--live':flags.length)throw Error('Invalid Orca options.');
  let q={};
  if(action!=='doctor')try{q=JSON.parse(fs.readFileSync(0,'utf8').replace(/^\uFEFF/,''))}catch{throw Error('Expected one JSON request on stdin.')}
  console.log(JSON.stringify(run(action,q,action==='send')));
}
module.exports={main,run,workspaceId};
if(require.main===module)try{main(process.argv.slice(2))}catch(e){console.error(e.message);process.exitCode=1}
