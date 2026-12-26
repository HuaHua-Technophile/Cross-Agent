'use strict';
// Desktop handoff only. Use the registered client link for the CLI's own reply.
// No account access, desktop database changes, simulated input or debug listener.
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),cp=require('node:child_process');
const {setTimeout:delay}=require('node:timers/promises');
const numeric=x=>typeof x==='string'&&/^[1-9][0-9]{0,31}$/.test(x);
function link(sid,mid){
  if(!numeric(sid)||!numeric(mid))throw Error('Invalid message identity');
  return 'doubao://chat/'+sid+'/'+mid;
}
function router(env){
  const base=path.join(os.homedir(),'AppData','Local');
  const exe=path.join(base,'DoubaoLinkRouter','bin','2.41.16','DoubaoLinkRouter.exe');
  const app=path.join(base,'Doubao','Application','app','Doubao.exe');
  for(const file of [exe,app])if(path.relative(file,fs.realpathSync.native(file)))throw Error('Redirected client');
  const ps=path.join(env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
  const code=`
$ErrorActionPreference='Stop'
if((Get-Item 'HKCU:/Software/Classes/doubao/shell/open/command').GetValue('') -ne ('"'+$env:CA_LINK+'" --single-argument %1')){exit 1}
foreach($exe in @($env:CA_LINK,$env:CA_APP)){
  $sig=Get-AuthenticodeSignature -LiteralPath $exe
  if($sig.Status -ne 'Valid' -or $sig.SignerCertificate.GetNameInfo('SimpleName',$false) -ne '北京春田知韵科技有限公司'){exit 1}
}
if((Get-Item -LiteralPath $env:CA_APP).VersionInfo.ProductVersion -ne '147.0.7727.149'){exit 1}
`;
  const r=cp.spawnSync(ps,['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(code,'utf16le').toString('base64')],
    {env:{...env,CA_LINK:exe,CA_APP:app},cwd:path.dirname(ps),shell:false,windowsHide:true,timeout:20000,stdio:'ignore'});
  if(r.status!==0||r.error)throw Error('Desktop publisher or link handler unconfirmed');
  const origin=fs.statSync(exe,{bigint:true});
  return (sid,mid)=>{
    const current=fs.statSync(exe,{bigint:true});
    if(origin.dev!==current.dev||origin.ino!==current.ino||origin.mtimeNs!==current.mtimeNs||path.relative(exe,fs.realpathSync.native(exe)))throw Error('Router changed');
    const launch=cp.spawnSync(exe,['--single-argument',link(sid,mid)],
      {env,cwd:path.dirname(exe),windowsHide:true,shell:false,timeout:10000,stdio:'ignore'});
    return launch.status===0&&!launch.error;
  };
}
function failed(row){
  return row.error||row.is_error||row.isError||row.cancelled||row.canceled||
    (row.success!==undefined&&row.success!==1&&row.success!==true)||
    [row.exit_code,row.exitCode].some(x=>x!=null&&x!==0)||
    [row.permission_denials,row.permissionDenials].some(x=>x!==undefined&&(!Array.isArray(x)||x.length))||
    [row.status,row.stop_reason,row.stopReason,row.finish_reason,row.finishReason].some(x=>
      /^(failed|failure|error|cancelled|canceled|aborted|denied|interrupted|timed?[_ -]?out|expired)$/i.test(String(x??'').trim()));
}
function observe(state,line,sid,mid){
  if(!numeric(sid)||!numeric(mid)||!line.includes(sid)||!line.includes('[doubao-chat]'))return;
  const marker='[flow-web][logifier-report]: ';
  const index=line.indexOf(marker);
  if(index<0||!line.includes(':INFO:FRONTEND('))return;
  let e;
  const body=line.slice(index+marker.length).trim().replace(/", source: .*$/,'');
  try{e=JSON.parse(body)}catch{return}
  const m=e?.meta;
  if(e?.version!==1||e.type!=='event'||m?.conversation_id!==sid)return;
  const trace=/\[doubao-chat\]\[traceId-([a-zA-Z0-9_-]+)\]/.exec(line.slice(0,index))?.[1];
  if(!trace)return;
  if(e.eventName==='message_list_render'){
    state.length=undefined;state.listed=false;state.trace=undefined;
  }
  if(e.eventName==='message_render_end'&&state.trace===trace&&state.mid===mid&&m.message_id===mid)
    state.length=undefined;
  if(failed(e)||failed(m))return;
  if(e.eventName==='message_list_render'){
    if(m.success===1&&m.target_exists===1&&m.render_phase==='success'&&Number.isSafeInteger(m.message_count)&&m.message_count>0){
      state.trace=trace;state.sid=sid;state.mid=mid;state.listed=true;
      state.listGeneration=(state.listGeneration??0)+1;
    }
  }else if(state.trace===trace&&state.sid===sid&&state.mid===mid&&e.eventName==='message_render_end'&&m.message_id===mid&&m.type==='receive'&&
    Number.isSafeInteger(m.timestamp)&&m.timestamp>=(state.started??0)&&m.timestamp<=Date.now()+2000&&
    m.is_finish===true&&m.render_status==='1'&&Number.isSafeInteger(m.block_count)&&m.block_count>0&&Number.isSafeInteger(m.text_block_char_length)&&m.text_block_char_length>0){
    state.length=m.text_block_char_length;
  }
}
function follow(sid,mid){
  const dir=path.join(os.homedir(),'AppData','Local','Doubao','User Data','sdk_storage','log');
  const pattern=/^saman_frontend_\d{4}\.\d{4}\.\d+\.log$/;
  if(path.relative(dir,fs.realpathSync.native(dir)))throw Error('Unexpected desktop log path');
  const files=()=>fs.readdirSync(dir).filter(n=>pattern.test(n)).map(n=>path.join(dir,n));
  const cursors=new Map(),state={started:Date.now()};let remaining=16*1024*1024;
  function scan(initial){
    for(const file of files()){
      if(!fs.lstatSync(file).isFile())continue;
      const fd=fs.openSync(file,'r');
      try{
        const s=fs.fstatSync(fd,{bigint:true});
        if(!s.isFile()||s.nlink!==1n)continue;
        const key=s.dev+'-'+s.ino;
        const prev=cursors.get(key)||{offset:initial?Number(s.size):0,tail:''};
        const n=Number(s.size)-prev.offset;
        if(n<0||n>remaining)throw Error('Desktop log changed');
        if(n){
          remaining-=n;
          const buf=Buffer.alloc(n);
          const count=fs.readSync(fd,buf,0,n,prev.offset);
          prev.offset+=count;
          const lines=(prev.tail+buf.toString('utf8',0,count)).split('\n');
          prev.tail=lines.pop().slice(-65536);
          for(const line of lines)observe(state,line,sid,mid);
        }
        cursors.set(key,prev);
      }finally{fs.closeSync(fd)}
    }
  }
  scan(true);
  return ()=>{scan(false);return state};
}
async function send(exe,args,env,task,verify,confirm){
  const launch=router(env);
  verify();
  const proc=cp.spawn(exe,[...args,'--output-format','stream-json','-p','-'],
    {env,cwd:path.dirname(exe),windowsHide:true,shell:false,stdio:['pipe','pipe','ignore'],timeout:600000});
  let bad=false,init,mid,terminal,opened=false,scan,observing,mixed=false,listedBeforeResult,attempted=false;
  function open(id){
    if(attempted)return;
    attempted=true;mid=id;
    try{scan=follow(init,mid)}catch{}
    try{opened=launch(init,mid)}catch{}
    if(opened&&scan&&!terminal)observing=setInterval(()=>{
      try{const current=scan();if(current.listed)listedBeforeResult=current.listGeneration}
      catch{clearInterval(observing);scan=null}
    },400).unref();
  }
  const exit=new Promise(resolve=>{proc.once('error',()=>resolve(null));proc.once('close',resolve)});
  proc.stdin.on('error',()=>{bad=true});
  proc.stdin.end(task);
  const reader=require('node:readline').createInterface({input:proc.stdout,crlfDelay:Infinity});
  for await(const line of reader){
    if(bad)continue;
    try{
      const r=JSON.parse(line);
      if(terminal||!numeric(r.session_id)||failed(r))throw Error();
      if(!init){
        if(r.type!=='system'||r.subtype!=='init')throw Error();
        init=r.session_id;
      }else if(r.session_id!==init)throw Error();
      if(r.type==='stream_event'&&numeric(r.message_id)){
        if(!attempted)open(r.message_id);
        else if(mid!==r.message_id)mixed=true;
      }
      if(r.type==='result'){
        terminal=r;clearInterval(observing);
      }
    }catch{bad=true}
  }
  clearInterval(observing);
  if(await exit!==0||bad||!terminal||!numeric(terminal.message_id))throw Error('Stream not confirmed');
  const receipt=confirm(JSON.stringify(terminal));
  if(receipt.sessionId!==init)throw Error('Unconfirmed stream identity');
  if(!attempted)open(terminal.message_id);
  let state={};
  if(opened&&scan&&!mixed&&terminal.message_id===mid){
    const deadline=Date.now()+20000;
    try{
      do{
        state=scan();
        if(state.length)break;
        await delay(500);
      }while(Date.now()<deadline);
    }catch{state={}}
  }
  const verified=state.listed===true&&state.length===receipt.answer.length;
  return {...receipt,nativeDesktopOwned:false,desktopView:{linkAccepted:opened,conversationRendered:state.listed===true,
    listObservedBeforeResult:state.listed===true&&listedBeforeResult===state.listGeneration,
    finalMessageMatched:verified,match:verified?'session-message-and-length':'unconfirmed'}};
}
module.exports={send,link,observe,follow};
