'use strict';
// Separate opt-in, one-turn TUI route. Never changes trust or shell preferences.
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),cp=require('node:child_process');
const product=require('./coding-agents.cjs');
const pattern=/^huaweicloud-maas\/deepseek-v4\.1-flash-(1017|1214)$/;
const request=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const valid=v=>typeof v==='string'&&v.trim()&&!/[\x00-\x1f\x7f-\x9f\u2028\u2029]/.test(v);
const env=()=>{
  const result={};
  for(const k of ['SystemRoot','WINDIR','ProgramFiles','ProgramData','TEMP','TMP','LOCALAPPDATA','APPDATA',
    'HOMEDRIVE','HOMEPATH','USERPROFILE','COMPUTERNAME','USERDOMAIN','USERNAME','SystemDrive','ComSpec','PATHEXT'])
    if(process.env[k])result[k]=process.env[k];
  const system=path.join(result.SystemRoot,'System32');
  result.PATH=[system,path.join(system,'WindowsPowerShell','v1.0'),result.SystemRoot].join(';');
  return result;
};
function reserve(id){
  let base=os.homedir();
  for(const part of ['AppData','Local','Cross-Agent','oss-codearts','receipts']){
    base=path.join(base,part);
    if(!fs.existsSync(base))fs.mkdirSync(base,{mode:0o700});
    const st=fs.lstatSync(base);
    if(st.isSymbolicLink()||!st.isDirectory())throw Error('Unsafe receipt folder');
  }
  const file=path.join(base,id.toLowerCase()+'.json');
  try{fs.writeFileSync(file,JSON.stringify({status:'reserved'}),{flag:'wx',mode:0o600})}
  catch{throw Error('Request already reserved or unavailable. Do not resubmit.')}
  return file;
}
function run(action,q={},live=false){
  const send=action==='send',probe=action==='probe';
  const keys=send?['model','requestId','cwd','task']:probe?['model','cwd']:['cwd'];
  if(!['doctor','models','send','probe'].includes(action)||!q||typeof q!=='object'||Array.isArray(q)||
    Object.keys(q).some(k=>!keys.includes(k))||(send||probe)&&(!valid(q.model)||!pattern.test(q.model)||!q.cwd)||
    send&&(live!==true||!valid(q.requestId)||!request.test(q.requestId)||!valid(q.task)||q.task.length>11000))
    throw Error('Require explicit CLI TUI approval, exact model, request ID and plain single-line input.');
  let cwd,before;
  if(q.cwd!==undefined){
    if(!valid(q.cwd)||!/^[a-z]:[\\/]/i.test(q.cwd)||!path.isAbsolute(q.cwd))throw Error('Absolute local directory required.');
    cwd=fs.realpathSync.native(q.cwd);
    before=fs.statSync(cwd,{bigint:true});
    if(path.relative(cwd,q.cwd)||!before.isDirectory())throw Error('Physical directory required.');
  }
  const info=product.run('doctor','codearts');
  if(!info.compatible)throw Error('Require the verified CodeArts CLI.');
  const evidence={agent:'codearts',route:'cli-only',transport:'tui',desktopVerified:false,nativeDesktopOwned:false};
  const verify=()=>{
    if(cwd){
      const st=fs.statSync(cwd,{bigint:true});
      if(path.relative(cwd,fs.realpathSync.native(cwd))||!st.isDirectory()||st.dev!==before.dev||st.ino!==before.ino)
        throw Error('Workspace changed');
    }
  };
  const invoke=(body)=>{
    verify();
    const r=cp.spawnSync('python.exe',['-I','-B',path.join(__dirname,'codearts-tui.py')],{
      cwd:__dirname,windowsHide:true,shell:false,encoding:'utf8',input:JSON.stringify({...body,cwd}),
      timeout:action==='send'?190000:65000,maxBuffer:2*1024*1024,env:{...env(),PATH:process.env.PATH}
    });
    if(r.status!==0||r.error)throw Error('Check Python 3.11+ and pywinpty==3.1.2. Inspect any existing request before retrying.');
    let row;
    try{row=JSON.parse(r.stdout)}catch{throw Error('Unconfirmed CodeArts response. Do not retry.')}
    if(!row||typeof row!=='object'||Array.isArray(row)||row.error||row.isError||row.is_error||
       row.success!==undefined&&row.success!==true||row.cancelled||row.canceled||
       [row.exitCode,row.exit_code].some(x=>x!=null&&x!==0)||
       [row.permissionDenials,row.permission_denials].some(x=>x!==undefined&&(!Array.isArray(x)||x.length))||
       [row.status,row.finish,row.finish_reason,row.finishReason,row.stop_reason,row.stopReason].some(
         x=>x!==undefined&&!['completed','complete','success','end_turn','stop'].includes(x)))
      throw Error('Conflicting CodeArts receipt. Never replay automatically.');
    if(row.blocked)throw Error('CodeArts TUI '+(/^[a-z-]{1,42}$/.test(row.blocked)?row.blocked:'unconfirmed')+'. Never replay automatically.');
    verify();
    return row;
  };
  const data=invoke({action:'models'});
  if(!Array.isArray(data.items))throw Error('Missing CodeArts model catalog.');
  const items=data.items.filter(x=>valid(x?.id)&&pattern.test(x.id)).map(x=>({
    id:x.id,name:x.id.split('/')[1],available:false,contextWindow:Number.isSafeInteger(x.contextWindow)&&x.contextWindow>0?x.contextWindow:null,
    thinkingLevels:[],contextWindows:[]}));
  if(!send&&!probe)return {...evidence,items,catalogSource:'local-cache',ptyReady:data.ptyReady===true,
    workspaceTrusted:data.workspaceTrusted===true,version:info.version,compatible:info.compatible,
    dispatchSupported:data.ptyReady===true&&data.workspaceTrusted===true&&items.length>0};
  if(data.ptyReady!==true||data.workspaceTrusted!==true||items.filter(x=>x.id===q.model).length!==1)
    throw Error('Check pywinpty, trusted working directory and the cached model ID.');
  const file=send&&reserve(q.requestId);
  const row=invoke({action,model:q.model,task:q.task,requestId:q.requestId,live:send});
  if(!send){
    if(row.model!==q.model||row.selection!=='terminal-label'||row.promptSent!==false)throw Error('Unconfirmed CodeArts preflight.');
    return {...evidence,model:row.model,selection:row.selection,promptSent:false};
  }
  if(!row||row.model!==q.model||typeof row.answer!=='string'||!row.answer.trim()||
    typeof row.sessionId!=='string'||typeof row.runId!=='string'||
    [row.modelID,row.model_id,row.modelId].some(x=>x!==undefined&&x!==q.model)||
    row.requestId!==undefined&&row.requestId!==q.requestId||row.session_id!==undefined&&row.session_id!==row.sessionId||
    row.run_id!==undefined&&row.run_id!==row.runId||row.workspace!==undefined&&row.workspace!==cwd||
    row.route!==undefined&&row.route!=='cli-only'||row.nativeDesktopOwned||row.desktopVerified||
    row.modelCheck!==undefined&&row.modelCheck!=='verified'||
    !/^ses_[a-zA-Z0-9_-]+$/.test(row.sessionId)||!/^msg_[a-zA-Z0-9_-]+$/.test(row.runId))
    throw Error('Unconfirmed CodeArts result. Inspect history without retrying.');
  fs.writeFileSync(file,JSON.stringify({status:'confirmed',sessionId:row.sessionId,runId:row.runId}));
  return {...evidence,sessionId:row.sessionId,runId:row.runId,model:q.model,answer:row.answer,
    workspace:cwd,requestId:q.requestId,sessionEvidence:'tui-history',
    modelEvidence:'cli-history',modelCheck:'verified'};
}
module.exports={run};
