'use strict';
// Installed next to engine/ and icons/. The launcher and the worker exchange only
// file signals. Python owns the loopback socket and exits when its stdin closes.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {spawn,execFileSync}=require('node:child_process');
const {setTimeout:delay}=require('node:timers/promises');
const {once}=require('node:events');
const supported=['workbuddy','raccoon','codex'];
const owner='operator@local.invalid';
const read=file=>JSON.parse(fs.readFileSync(file,'utf8'));
const write=(file,data)=>{
  const tmp=file+'.'+crypto.randomBytes(8).toString('hex');
  fs.writeFileSync(tmp,JSON.stringify(data),{flag:'wx',mode:0o600});
  fs.renameSync(tmp,file);
};

function locations(app) {
  const data=path.join(app,'..','chat-data');
  const file=name=>path.join(data,name);
  return {app,data,settings:file('settings.json'),profile:file('workspace.json'),
    cwd:file('discussion'),turns:file('turns'),stop:file('stop'),state:file('worker.json'),
    open:file('open'),opened:file('opened.json'),failure:file('failure.json'),cli:path.join(app,'..','oss','packages','cli','index.cjs'),
    python:path.join(app,'engine','venv','Scripts','python.exe')};
}
function validate(cfg,available=supported){
  if(!cfg||cfg.version!==1||cfg.live!==true||!Number.isSafeInteger(cfg.port)||cfg.port<1024||cfg.port>65535||
     !Array.isArray(cfg.agents)||!cfg.agents.length||cfg.agents.some(n=>!supported.includes(n)||!available.includes(n))||
     new Set(cfg.agents).size!==cfg.agents.length||!Number.isSafeInteger(cfg.limit)||cfg.limit<1||cfg.limit>6||
     Object.keys(cfg).some(k=>!['version','port','live','agents','codex','limit'].includes(k)))
    throw Error('Run Chat-Configure before starting.');
  if(cfg.agents.includes('codex'))require('./codex-chat.cjs').createCodex(cfg.codex);
  else if(cfg.codex!==undefined)throw Error('Unexpected Codex settings');
  return cfg;
}
function envForChild(paths){
  const env={};
  for(const key of ['SystemRoot','SystemDrive','WINDIR','ComSpec','ProgramFiles','ProgramFiles(x86)',
    'APPDATA','LOCALAPPDATA','PROGRAMDATA','USERPROFILE','HOMEDRIVE','HOMEPATH','USERNAME','USERDOMAIN',
    'TEMP','TMP','PATH','PATHEXT','PROCESSOR_ARCHITECTURE','COMPUTERNAME','PUBLIC','SESSIONNAME'])
    if(process.env[key])env[key]=process.env[key];
  if(paths)env.PATH=[path.dirname(paths.python),path.dirname(process.execPath),env.PATH].join(path.delimiter);
  return env;
}
function backend(paths,port,onExit){
  const child=spawn(paths.python,['-I','-B','-u',path.join(paths.app,'server.py'),String(port)],
    {cwd:paths.data,env:envForChild(),stdio:['pipe','pipe','ignore'],windowsHide:true});
  const closed=once(child,'close').catch(()=>{});
  child.stdin.on('error',()=>{});
  const ready=new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(Error('Backend timeout')),60000);
    closed.then(()=>{clearTimeout(timer);reject(Error('Backend stopped'));onExit()});
    let buf='';
    child.stdout.setEncoding('utf8').on('data',chunk=>{
      buf=(buf+chunk).slice(-4096);
      if(buf.includes('CROSS_AGENT_CHAT_READY')){clearTimeout(timer);resolve()}
    });
  });
  return {ready,closed,pid:child.pid,async stop(){child.stdin.end();await closed}};
}

async function serve(paths,cfg,overrides={}){
  const {WorkspaceClient}=require(path.join(paths.app,'engine/connector/src/workspace-client.js'));
  const {listen}=require('./listen.cjs');
  const url='http://127.0.0.1:'+cfg.port;
  const client=name=>new WorkspaceClient(url,{agentName:name});
  const signal=new AbortController();
  const abort=()=>signal.abort();
  const child=backend(paths,cfg.port,abort);
  const worker={pid:process.pid,backend:child.pid,status:'starting',members:[],pending:0};
  const status=()=>write(paths.state,{...worker,at:Date.now()});
  let phase='backend',timer;
  try{
    status();
    await child.ready;
    if(signal.signal.aborted)throw Error('Backend closed');
    phase='workspace';
    if(!fs.existsSync(paths.profile)){
      const {workspaceId,token}=await client().createWorkspace({name:'Cross-Agent',agentName:cfg.agents[0],agentType:cfg.agents[0]});
      if(!workspaceId||!token)throw Error('No workspace');
      write(paths.profile,{workspaceId,token});
    }
    const {workspaceId,token}=read(paths.profile);
    if((await client().resolveToken(token)).workspace_id!==workspaceId)throw Error('Wrong workspace');
    async function api(route,patch){
      if(signal.signal.aborted)throw Error('Stopping');
      const response=await fetch(url+'/v1/'+route,{method:patch?'PATCH':'GET',redirect:'error',
        headers:{'X-Workspace-Token':token,'Content-Type':'application/json'},signal:AbortSignal.timeout(10000),
        body:patch?JSON.stringify(patch):undefined});
      if(!response.ok)throw Error('Workspace HTTP '+response.status);
      const r=await response.json();
      if(r.code!==0)throw Error('Unconfirmed workspace response');
      return r.data;
    }
    phase='preflight';
    const desktop=overrides.desktop||require('./desktop-host.cjs').createDesktop({cwd:paths.cwd,cli:paths.cli});
    const codex=cfg.codex&&(overrides.codex||require('./codex-chat.cjs').createCodex(cfg.codex));
    const preflight=async name=>cfg.agents.includes(name)&&
      (name==='codex'?(await codex.check()).compatible:await desktop.check(name));
    let opening;
    function tick(){
      if(opening){
        if(!fs.existsSync(opening.ticket)||Date.now()>opening.expires){
          const ok=!fs.existsSync(opening.ticket);
          if(!ok)fs.unlinkSync(opening.ticket);
          write(paths.opened,{id:opening.id,ok});
          opening=null;
        }
      }
      if(fs.existsSync(paths.stop)){worker.status='stopping';abort();return}
      if(!opening&&worker.status==='online'&&fs.existsSync(paths.open)){
        const id=fs.readFileSync(paths.open,'utf8');
        fs.unlinkSync(paths.open);
        const nonce=crypto.randomBytes(24).toString('hex');
        const ticket=path.join(paths.data,'launch-'+nonce);
        fs.writeFileSync(ticket,String(Math.floor(Date.now()/1000)+60),{flag:'wx',mode:0o600});
        try{
          execFileSync(paths.python,['-I','-B','-c','import os,sys;os.startfile(sys.stdin.read())'],
            {input:url+'/cross-agent/open/'+nonce,windowsHide:true,timeout:8000,stdio:['pipe','ignore','ignore'],env:envForChild()});
          opening={id,ticket,expires:Date.now()+20000};
        }catch{if(fs.existsSync(ticket))fs.unlinkSync(ticket);write(paths.opened,{id,ok:false})}
      }
    }
    timer=setInterval(()=>{try{tick()}catch{abort()}},500);
    await listen({workspaceId,token,owner,root:paths.turns,limit:cfg.limit,client,signal:signal.signal,
      get:api,readChannel:ch=>api('workspaces/'+workspaceId+'/channels/'+ch),check:preflight,
      async ready(members){
        phase='registration';
        const {agents}=await api('discover?network='+workspaceId);
        for(const name of members){
          const entry=agents.find(a=>a.address==='openagents:'+name);
          if(!entry?.can_start_thread||entry.owner_email&&entry.owner_email!==owner)throw Error('Unexpected ownership');
          if(!entry.owner_email)await api('workspaces/'+workspaceId+'/members/'+name,{owner_email:owner});
        }
        const check=await api('discover?network='+workspaceId);
        if(!members.every(n=>check.agents.some(a=>a.address==='openagents:'+n&&a.status==='online'&&a.owner_email===owner)))
          throw Error('Missing native registration');
        worker.members=members;worker.status='online';phase='routing';status();
      },
      progress(depth){worker.pending=depth;status()},
      run(n,task,prior,id,title){
        if(signal.signal.aborted||!cfg.agents.includes(n))throw Error('Stopped');
        return n==='codex'?codex.run(task):desktop.run(n,task,prior,id,title);
      }});

  }catch{
    if(!fs.existsSync(paths.stop))write(paths.failure,{phase,at:Date.now()});
    process.exitCode=1;
  }finally{
    clearInterval(timer);
    await child.stop();
    if(fs.existsSync(paths.state)&&read(paths.state).pid===process.pid)fs.unlinkSync(paths.state);
  }
}
async function exclusive(paths,kind,operation){
  const key=crypto.createHash('sha256').update(paths.app.toLowerCase()).digest('hex');
  const address=process.platform==='win32'?'\\\\.\\pipe\\ca-'+kind+'-'+key:
    path.join(require('node:os').tmpdir(),'ca-'+kind+'-'+key.slice(0,24)+'.sock');
  const guard=require('node:net').createServer(s=>s.destroy());
  await new Promise((resolve,reject)=>guard.once('error',()=>reject(Error('Chat operation already running.'))).listen(address,resolve));
  try{return await operation()}finally{guard.close()}
}
module.exports={exclusive,locations,serve,read,write,envForChild,validate,supported};
if(require.main===module){
  const paths=locations(__dirname);
  const cfg=validate(read(paths.settings));
  if(process.argv.slice(2).join(' ')!==['--live',...cfg.agents].join(' '))throw Error('Explicit agents required');
  exclusive(paths,'worker',()=>serve(paths,cfg)).catch(()=>{process.exitCode=1});
}
