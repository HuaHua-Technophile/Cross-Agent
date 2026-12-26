'use strict';
// Use signed, version-checked local CLIs only. No desktop history writes or account setup.
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),cp=require('node:child_process');
function environment(){
  const env={};
  for(const key of ['SystemRoot','WINDIR','ProgramFiles','ProgramData','USERPROFILE','TEMP','TMP','HOMEDRIVE',
    'HOMEPATH','USERNAME','USERDOMAIN','LOCALAPPDATA','APPDATA','PATHEXT','ComSpec','PROCESSOR_ARCHITECTURE',
    'COMPUTERNAME','SESSIONNAME','PUBLIC','SystemDrive'])if(process.env[key])env[key]=process.env[key];
  const system=path.join(env.SystemRoot,'System32');
  env.PATH=[system,path.join(system,'WindowsPowerShell','v1.0'),env.SystemRoot,path.dirname(process.execPath)].join(';');
  env.PSModulePath=path.join(system,'WindowsPowerShell','v1.0','Modules');
  return env;
}
const products={
  'trae-cn':{parts:['AppData','Local','Programs','TraeCLI','bin','traex.exe'],
    publisher:'北京春田知韵科技有限公司',version:'0.225.0',versionLine:/^traecli (\d+\.\d+\.\d+)\r?$/m},
  codearts:{parts:['.codeartsdoer','installers','bin','codearts.exe'],
    publisher:'Huawei Technologies Co., Ltd.',version:'26.12.7',versionLine:/^(\d+\.\d+\.\d+)$/}
};
const uid=x=>typeof x==='string'&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(x);
const token=x=>typeof x==='string'&&/^[a-z0-9][a-z0-9._-]{0,127}$/i.test(x)&&!/^auto$/i.test(x);
const valid=x=>typeof x==='string'&&x.trim()&&!x.includes('\0');
const evidence=(agent)=>({agent,route:'cli-only',source:'official-cli',desktopVerified:false,nativeDesktopOwned:false});
function invoke(exe,args,cwd,input='',timeout=30000){
  return cp.spawnSync(exe,args,{cwd,input,encoding:'utf8',windowsHide:true,shell:false,env:environment(),
    maxBuffer:8*1024*1024,timeout});
}
function status(name,exe){
  const product=products[name],s={...evidence(name),installed:false,compatible:false,dispatchSupported:false};
  if(process.platform!=='win32'||!fs.existsSync(exe))return {...s,reason:'not-installed'};
  s.installed=true;
  try{
    const actual=fs.realpathSync.native(exe);
    const release=path.join(os.homedir(),'AppData','Local','TraeCLI','releases',product.version+'-x86_64-pc-windows-msvc','traex.exe');
    if(path.relative(os.homedir(),process.env.USERPROFILE)||
      path.relative(exe,actual)&&(name!=='trae-cn'||path.relative(release,actual)))throw Error();
    const shell=path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
    const script=[
      "$ErrorActionPreference='Stop'",
      "$file=Join-Path $env:USERPROFILE '"+product.parts.join('\\')+"'",
      '$s=Get-AuthenticodeSignature -LiteralPath $file',
      "if($s.Status -ne 'Valid' -or $s.SignerCertificate.GetNameInfo('SimpleName',$false) -ne '"+product.publisher+"'){exit 1}"
    ].join('\n');
    const sig=invoke(shell,['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],path.dirname(shell));
    if(sig.status!==0||sig.error)throw Error();
    const ver=invoke(exe,['--version'],os.tmpdir());
    if(ver.status!==0||ver.error)throw Error();
    s.version=product.versionLine.exec(ver.stdout.trim())?.[1];
    if(s.version!==product.version)return {...s,reason:'unsupported-version'};
    return {...s,compatible:true,dispatchSupported:name==='trae-cn',sessionReady:null,
      ...(name==='codearts'?{reason:'catalog-only'}:{sandbox:'read-only'})};
  }catch{return {...s,reason:'identity-unverified'}}
}
function directory(cwd){
  if(!valid(cwd)||!/^[a-z]:[\\/]/i.test(cwd)||!path.isAbsolute(cwd))throw Error('Require an absolute local directory.');
  try{
    const actual=fs.realpathSync.native(cwd);
    if(path.relative(cwd,actual)||!fs.statSync(actual).isDirectory())throw Error();
    return actual;
  }catch{throw Error('Require an existing physical directory.')}
}
function guardDirectory(cwd){
  let before;
  try{before=fs.statSync(cwd,{bigint:true})}catch{throw Error('Cannot verify working directory.')}
  return ()=>{
    try{
      const current=fs.statSync(cwd,{bigint:true});
      if(directory(cwd)!==cwd||before.dev!==current.dev||before.ino!==current.ino)throw Error();
    }catch{throw Error('Directory changed. No dispatch.')}
  };
}
function reason(r){
  const raw=String(r.stderr||'')+'\n'+String(r.stdout||'');
  if(/filesystem sandbox cannot be enforced|cannot enforce.*read restriction|sandbox.*not supported|requires the elevated Windows sandbox backend/i.test(raw))return 'sandbox-unavailable';
  if(/未被信任|未信任|untrusted (?:directory|folder|workspace)|not trusted/i.test(raw))return 'workspace-not-trusted';
  if(/AK\s*\/\s*SK|authentication required|unauthorized|not logged in|登录|认证失败|access key/i.test(raw))return 'authentication-required';
  if(r.error?.code==='ETIMEDOUT')return 'timeout';
  return 'unconfirmed';
}

// The Windows setup state is diagnostic only. A ready host still has to pass
// the model-specific read-only ACP probe before receiving a prompt.
function readiness(row){
  const allowed=['ready','notConfigured','updateRequired'];
  if(failedPart(row)||!allowed.includes(row.status)||
     (row.success!==undefined&&row.success!==true)||
     ['setupComplete','supportsPermissionProfile'].some(k=>row[k]!=null&&typeof row[k]!=='boolean'))return null;
  return {status:row.status,setupComplete:row.setupComplete??null,supportsPermissionProfile:row.supportsPermissionProfile??null};
}
function queryReadiness(child){
  return new Promise((resolve,reject)=>{
    let expected=1,reply,failed=false;
    const fail=()=>{if(failed)return;failed=true;child.kill()};
    const timer=setTimeout(fail,12000);
    child.once('error',fail);
    child.stdin.on('error',fail);
    child.once('close',code=>{
      clearTimeout(timer);
      if(code===0&&!failed&&reply)resolve(reply);
      else reject(Error('Windows sandbox readiness unconfirmed.'));
    });
    const send=message=>child.stdin.write(JSON.stringify(message)+'\n');
    require('node:readline').createInterface({input:child.stdout}).on('line',line=>{
      try{
        const m=JSON.parse(line);
        if(failed||!m||typeof m!=='object'||Array.isArray(m))return fail();
        if(typeof m.method==='string'&&m.id===undefined)return;
        if(m.method!==undefined||m.id!==expected++||Object.hasOwn(m,'error')||failedPart(m)||
           (m.success!==undefined&&m.success!==true)||failedPart(m.result))return fail();
        if(m.id===1){
          if(m.result.platformFamily!=='windows'||m.result.platformOs!=='windows'||
             (m.result.success!==undefined&&m.result.success!==true))return fail();
          send({method:'initialized'});
          send({id:2,method:'windowsSandbox/readiness',params:null});
        }else if(m.id===2&&(reply=readiness(m.result))){
          child.stdin.end();
        }else fail();
      }catch{fail()}
    });
    send({id:1,method:'initialize',params:{clientInfo:{name:'cross-agent',version:'1.0.0'},capabilities:{experimentalApi:true}}});
  });
}
async function readinessWorker(){
  const exe=path.join(os.homedir(),...products['trae-cn'].parts);
  if(!status('trae-cn',exe).compatible)throw Error();
  return queryReadiness(cp.spawn(exe,['app-server','--stdio'],{cwd:process.cwd(),windowsHide:true,
    shell:false,env:environment(),stdio:['pipe','pipe','ignore']}));
}
function diagnoseWindows(){
  const unknown={status:'unverified',setupComplete:null,supportsPermissionProfile:null};
  const temp=fs.mkdtempDisposableSync(path.join(fs.realpathSync.native(os.tmpdir()),'ca-trae-readiness-'));
  try{
    const r=invoke(process.execPath,[__filename,'--trae-readiness'],temp.path,'',25000);
    return r.status===0&&!r.error?readiness(JSON.parse(r.stdout))??unknown:unknown;
  }catch{return unknown}
  finally{temp.remove()}
}
function catalog(name,exe,cwd){
  const trae=name==='trae-cn';
  const res=invoke(exe,trae?['models','--json']:['models','--pure'],cwd);
  const base={...evidence(name),items:[],catalogVerified:false};
  if(res.status!==0||res.error)return {...base,reason:reason(res)};
  if(!trae){
    // CodeArts 26.12.7 sometimes reports a blocked catalog as successful
    // exit plus a diagnostic. Match the diagnostic, never a provider/model id.
    const log=require('node:util').stripVTControlCharacters(res.stdout+'\n'+res.stderr);
    if(/认证失败[，,。:]?\s*没有设置环境变量\s*CODEARTS_CLI_AK\s*\/\s*CODEARTS_CLI_SK\b/i.test(log))
      return {...base,reason:'authentication-required'};
    if(/(?:文件夹|工作区|目录)\s*(?:未被信任|未信任)|(?:未被信任|未信任)的(?:文件夹|工作区|目录)|\b(?:untrusted (?:directory|folder|workspace)|(?:directory|folder|workspace) is not trusted)\b/i.test(log))
      return {...base,reason:'workspace-not-trusted'};
  }
  try{
    const raw=res.stdout.trim();
    let items;
    if(trae){
      const rows=JSON.parse(raw);
      if(!Array.isArray(rows))throw Error();
      items=rows.filter(x=>token(x?.config_name)&&token(x.name)&&x.provider==='trae'&&
        x._meta?.trae?.isUserCustomModel!==true&&x._meta?.trae?.isEnterpriseCustomModel!==true&&
        rows.filter(y=>y?.config_name===x.config_name).length===1).map(x=>{
          const meta=x._meta?.trae;
          return {id:x.config_name,name:x.name,available:meta?.access?.assessment?.type==='allowed',
            contextWindow:Number.isSafeInteger(x.context_window)&&x.context_window>0?x.context_window:null,
            maxContextWindow:meta?.supportsMaxMode===true&&Number.isSafeInteger(meta.maxContextWindow)&&meta.maxContextWindow>0?meta.maxContextWindow:null,
            thinkingLevels:[],contextWindows:[]};
        });
    }else{
      const ids=raw.split(/\r?\n/);
      if(!ids.every(id=>id.split('/').length===2&&id.split('/').every(token)))throw Error();
      items=[...new Set(ids)].map(id=>({id,name:id,available:true,thinkingLevels:[],contextWindows:[]}));
    }
    if(!items.length)throw Error();
    return {...base,items,catalogVerified:true};
  }catch{return {...base,reason:'unrecognized-catalog'}}
}
function reserve(requestId){
  let folder=os.homedir();
  try{
    for(const part of ['AppData','Local','Cross-Agent','oss-trae-cn','receipts']){
      folder=path.join(folder,part);
      if(!fs.existsSync(folder))fs.mkdirSync(folder,{mode:0o700});
      const stat=fs.lstatSync(folder);
      if(!stat.isDirectory()||stat.isSymbolicLink())throw Error();
    }
    fs.writeFileSync(path.join(folder,requestId.toLowerCase()+'.json'),JSON.stringify({status:'reserved'}),{mode:0o600,flag:'wx'});
  }catch{throw Error('Cannot reserve request ID. Inspect the original task before retrying.')}
}

// Only a signed CLI that can create and close an isolated ACP session may receive a task.
// This subprocess has no prompt. It denies reverse requests and never changes trust.
async function probeAcp(model){
  const exe=path.join(os.homedir(),...products['trae-cn'].parts);
  if(!token(model)||!status('trae-cn',exe).compatible)throw Error();
  const child=cp.spawn(exe,['--sandbox','read-only','-a','never','-m',model,'acp','serve'],{
    cwd:process.cwd(),windowsHide:true,shell:false,env:environment(),stdio:['pipe','pipe','pipe']
  });
  return checkTransport(child,model);
}
function failedPart(part){
  return !part||typeof part!=='object'||Array.isArray(part)||part.error||part.is_error||
    part.isError||(part.success!==undefined&&part.success!==true)||part.cancelled||part.canceled||
    [part.exit_code,part.exitCode].some(x=>x!=null&&x!==0)||
    [part.permission_denials,part.permissionDenials].some(x=>x!==undefined&&(!Array.isArray(x)||x.length))||
    [part.stop_reason,part.stopReason,part.finish_reason,part.finishReason].some(
      x=>x!==undefined&&!['end_turn','stop','completed'].includes(x));
}
function failedAcp(part,model,phase,session){
  const final=phase===3;
  const states=final?['closed','completed','success','succeeded','done','ok']:
    ['ready','initialized','created','active','completed','success','succeeded','ok'];
  return failedPart(part)||(part.status!==undefined&&!states.includes(part.status))||
    (part.closed!==undefined&&part.closed!==final)||
    [part.model,part.modelId,part.model_id].some(x=>x!==undefined&&x!==model)||
    (session&&[part.sessionId,part.session_id].some(x=>x!==undefined&&x!==session));
}
function checkTransport(child,model){
  return new Promise(resolve=>{
    let stderr='',expected=1,closed=false,failed=false,matching=false,initialized=false,session;
    const stop=()=>{failed=true;child.kill()};
    const timer=setTimeout(stop,25000);
    child.on('error',stop);
    child.stdin.on('error',stop);
    child.stderr.on('data',chunk=>{stderr=(stderr+chunk.toString()).slice(-8192)});
    child.on('close',code=>{
      clearTimeout(timer);
      const ready=code===0&&!failed&&closed&&matching;
      resolve({sessionReady:ready,initialized,reason:ready?null:closed?'model-unconfirmed':reason({stderr})});
    });
    const send=obj=>child.stdin.write(JSON.stringify({jsonrpc:'2.0',...obj})+'\n');
    const rpc=(id,method,params)=>send({id,method,params});
    require('node:readline').createInterface({input:child.stdout}).on('line',line=>{
      try{
        const m=JSON.parse(line);
        if(m.jsonrpc!=='2.0'||failed)return stop();
        if(m.method){
          if(m.id!==undefined)send({id:m.id,error:{code:-32601,message:'No host callbacks'}});
          return;
        }
        const invalid=part=>failedAcp(part,model,m.id,m.id===2?m.result?.sessionId:session);
        if(m.id!==expected++||m.error!=null||invalid(m)||invalid(m.result)||
           (m.result._meta!==undefined&&invalid(m.result._meta))){
          failed=true;
          stderr=(stderr+String(m.error?.message||'')).slice(-8192);
          return child.stdin.end();
        }
        if(m.id===1){
          if(m.result.protocolVersion!==1||m.result.agentInfo?.name!=='traecli-acp'||m.result.agentInfo.version!==products['trae-cn'].version)return stop();
          initialized=true;
          rpc(2,'session/new',{cwd:process.cwd(),mcpServers:[]});
        }else if(m.id===2){
          const {sessionId,configOptions}=m.result;
          if(!uid(sessionId))return stop();
          session=sessionId;
          const options=Array.isArray(configOptions)?configOptions.filter(x=>x?.id==='model'):[];
          matching=options.length===1&&options[0].currentValue===model;
          rpc(3,'session/close',{sessionId});
        }else if(m.id===3){
          // The ACP close acknowledgement is an empty object with optional metadata.
          if(Object.keys(m.result).some(key=>key!=='_meta'))
            return stop();
          closed=true;child.stdin.end();
        }
        else stop();
      }catch{stop()}
    });
    rpc(1,'initialize',{protocolVersion:1,clientCapabilities:{},clientInfo:{name:'cross-agent',version:'1'}});
  });
}
function preflight(model,cwd){
  const p=invoke(process.execPath,[__filename,'--trae-acp-check'],cwd,model,60000);
  if(p.status===0&&!p.error){
    try{
      const data=JSON.parse(p.stdout);
      if(data.initialized===true&&data.sessionReady===true&&data.reason===null)return data;
      if(['sandbox-unavailable','authentication-required','workspace-not-trusted','model-unconfirmed','unconfirmed'].includes(data.reason))
        return {initialized:data.initialized===true,sessionReady:false,reason:data.reason};
    }catch{}
  }
  return {sessionReady:false,reason:'unconfirmed'};
}

function output(events,answer,model){
  const records=events.trim().split(/\r?\n/).map(s=>JSON.parse(s));
  const first=records[0];
  if(first.type!=='thread.started'||!uid(first.thread_id)||records[1]?.type!=='turn.started'||
    records.at(-1)?.type!=='turn.completed')throw Error();
  let last,turnId;
  const done=new Set(),active=new Map();
  for(const [i,r] of records.entries()){
    if(!r||typeof r!=='object'||
       (r.status!==undefined&&!(i===records.length-1?['completed','success']:['completed','started','in_progress','success']).includes(r.status)))throw Error();
    for(const part of r.item===undefined?[r]:[r,r.item]){
      if(failedPart(part)||
        [part.thread_id,part.threadId].some(x=>x!==undefined&&x!==first.thread_id)||
        [part.model,part.model_id,part.modelId].some(x=>x!==undefined&&x!==model))throw Error();
      for(const key of [part.turn_id,part.turnId]){
        if(key===undefined)continue;
        if(!valid(key)||(turnId&&turnId!==key))throw Error();
        turnId=key;
      }
    }
    if(i<2||i===records.length-1){
      if(Object.hasOwn(r,'item'))throw Error();
      continue;
    }
    const it=r.item;
    if(!it||!token(it.id)||!token(it.type)||done.has(it.id)||it.error||
       ['error','failed','cancelled','denied','interrupted'].includes(it.type)||
       (active.has(it.id)&&active.get(it.id)!==it.type)||
       (it.status!==undefined&&!(r.type==='item.completed'?['completed','success']:['started','in_progress','pending']).includes(it.status)))throw Error();
    if(r.type==='item.started'){
      if(active.has(it.id))throw Error();
      active.set(it.id,it.type);
    }else if(r.type==='item.updated'){
      if(!active.has(it.id))throw Error();
    }else if(r.type==='item.completed'){
      active.delete(it.id);done.add(it.id);
      if(it.type==='agent_message')last=it.text;
    }else throw Error();
  }
  if(active.size||!valid(last)||!valid(answer)||last.replace(/\r\n/g,'\n').trim()!==answer.replace(/\r\n/g,'\n').trim())throw Error();
  return {sessionId:first.thread_id,answer:last};
}

function run(action,name,q={},live=false){
  const send=action==='send';
  const keys=send?['requestId','task','cwd','model']:action==='models'?['cwd']:[];
  if(!Object.hasOwn(products,name)||!['doctor','models','send'].includes(action)||
    !q||typeof q!=='object'||Array.isArray(q)||Object.keys(q).some(k=>!keys.includes(k)))
    throw Error('Unsupported coding CLI action or fields.');
  if(send&&(name!=='trae-cn'||live!==true||!uid(q.requestId)||!token(q.model)||
    !valid(q.task)||q.task.length>12000||q.task.trimStart().startsWith('/')||!q.cwd))
    throw Error('TRAE requires --cli-only --live, an absolute directory, UUID requestId, exact model and plain task.');
  const cwd=q.cwd===undefined?os.tmpdir():directory(q.cwd);
  const verify=send?guardDirectory(cwd):null;
  const exe=path.join(os.homedir(),...products[name].parts);
  const info=status(name,exe);
  if(action==='doctor'){
    if(name!=='trae-cn'||!info.compatible)return info;
    const windowsSandbox=diagnoseWindows();
    const blocked=windowsSandbox.status==='notConfigured'||windowsSandbox.status==='updateRequired'||windowsSandbox.setupComplete===false;
    return {...info,windowsSandbox,...(blocked?{sessionReady:false,dispatchSupported:false,reason:'sandbox-unavailable'}:{})};
  }
  if(!info.compatible)throw Error('Require an installed, signed, tested coding CLI version.');
  verify?.();
  const result=catalog(name,exe,cwd);
  if(!send)return result;

  if(!result.items.find(m=>m.id===q.model&&m.available))throw Error('Requested model unavailable or unverified. No fallback.');
  verify();
  const guard=preflight(q.model,cwd);
  if(!guard.sessionReady)throw Error('TRAE ACP '+guard.reason+'. No prompt sent.');
  verify();
  reserve(q.requestId);
  let failure='unconfirmed';
  try{
    // Windows TEMP may use an 8.3 alias. Resolve the trusted parent before
    // comparing the child path, while still rejecting a swapped output path.
    const temp=fs.mkdtempDisposableSync(path.join(fs.realpathSync.native(os.tmpdir()),'ca-trae-'));
    try{
      const outputDir=fs.realpathSync.native(temp.path);
      const checkOutput=guardDirectory(outputDir);
      const file=path.join(outputDir,'final.txt');
      verify();
      const r=invoke(exe,['-a','never','exec','-C',cwd,'-m',q.model,'--sandbox','read-only',
        '--ephemeral','--json','--output-last-message',file,'-'],cwd,q.task,600000);
      verify();
      if(r.status!==0||r.error){failure=reason(r);throw Error()}
      checkOutput();
      const stat=fs.lstatSync(file);
      if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1||stat.size>8*1024*1024||path.relative(fs.realpathSync.native(file),file))throw Error();
      const row=output(r.stdout,fs.readFileSync(file,'utf8'),q.model);
      return {...evidence(name),...row,requestId:q.requestId,model:q.model,workspace:cwd,
        modelEvidence:'requested',modelCheck:'unverified',sessionEvidence:'cli-final',sandbox:'read-only',ephemeral:true};
    }finally{temp.remove()}
  }catch{throw Error('TRAE '+failure+' for '+q.requestId+'. Inspect the original request. Do not resubmit.')}
}
module.exports={run,checkTransport,queryReadiness};
if(require.main===module){
  if(process.argv[2]==='--trae-readiness')
    readinessWorker().then(value=>console.log(JSON.stringify(value))).catch(()=>{process.exitCode=1});
  else if(process.argv[2]!=='--trae-acp-check')process.exitCode=1;
  else probeAcp(fs.readFileSync(0,'utf8')).then(result=>console.log(JSON.stringify(result)))
    .catch(()=>{process.exitCode=1});
}
