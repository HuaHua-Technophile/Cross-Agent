'use strict';
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const {spawn,execFileSync}=require('node:child_process');
const {setTimeout:wait}=require('node:timers/promises');
const {exclusive,locations,envForChild,read,write,supported,validate}=require('./chat-host.cjs');
const repo=path.resolve(__dirname,'../..');
const marker='.chat-install.json';
const sources=['chat-host.cjs','desktop-host.cjs','codex-chat.cjs','listen.cjs','native-room.cjs','server.py'];
const hash=file=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

function plain(file) {
  const stat=fs.lstatSync(file,{throwIfNoEntry:false});
  if(stat?.isSymbolicLink())throw Error('Linked path refused.');
  return stat;
}
function inventory(dir){
  const entries=[];
  function visit(sub){
    for(const name of fs.readdirSync(path.join(dir,sub)).sort()){
      const key=path.join(sub,name),file=path.join(dir,key);
      if(key===marker)continue;
      const s=plain(file);
      if(s.isDirectory()){entries.push([key,null]);visit(key)}
      else if(s.isFile())entries.push([key,hash(file)]);
      else throw Error('Unknown file type in installation.');
    }
  }
  visit('');
  return entries;
}
function erase(app,list){
  // Only traverse actual, freshly checked files. Never delete paths read from metadata.
  for(const [name,digest] of list.reverse()){
    const file=path.join(app,name);
    if(digest===null)fs.rmdirSync(file);
    else fs.unlinkSync(file);
  }
  const meta=path.join(app,marker);
  if(plain(meta)?.isFile())fs.unlinkSync(meta);
  fs.rmdirSync(app);
}
function verify(app){
  if(!plain(app))return null;
  const file=path.join(app,marker);
  if(!plain(file)?.isFile())throw Error('Unmanaged chat installation. Nothing removed.');
  const info=read(file);
  const files=inventory(app);
  if(info.owner!=='cross-agent/chat/1'||typeof info.instance!=='string'||!info.instance||JSON.stringify(info.files)!==JSON.stringify(files)||
     !Array.isArray(info.added)||!Array.isArray(info.agents)||info.added.some(n=>!['raccoon','workbuddy'].includes(n))||
     info.agents.some(n=>!supported.includes(n))||info.added.some(n=>!info.agents.includes(n)))
    throw Error('Installation changed. Preserve it and check files before proceeding.');
  return {...info,files};
}
function layout(profile=os.homedir()){
  let root=profile;
  if(!path.isAbsolute(root)||!plain(root)?.isDirectory())throw Error('Invalid user profile.');
  for(const part of ['AppData','Local','Cross-Agent']){
    root=path.join(root,part);
    if(plain(root)&&!plain(root).isDirectory())throw Error('Invalid installation parent.');
  }
  const p=locations(path.join(root,'chat-app'));
  for(const file of [p.app,p.data,p.cwd,p.turns,p.settings,p.profile,p.state,p.failure,p.open,p.opened,p.stop])plain(file);
  return p;
}

function listAgents(value){
  const agents=value.split(',').map(x=>x.trim().toLowerCase());
  if(!agents.length||new Set(agents).size!==agents.length||agents.some(a=>!supported.includes(a)))
    throw Error('Select workbuddy, raccoon or codex.');
  return agents;
}
function build(dest){
  const env=envForChild();
  for(const key of ['HTTP_PROXY','HTTPS_PROXY','NO_PROXY'])
    if(process.env[key])env[key]=process.env[key];
  execFileSync('pwsh.exe',['-NoProfile','-NonInteractive','-File',path.join(__dirname,'bootstrap','build.ps1'),'-Destination',dest],
    {cwd:__dirname,stdio:'inherit',windowsHide:true,env});
}
function assertWorkBuddyClosed(){
  execFileSync('pwsh.exe',['-NoProfile','-NonInteractive','-Command',
    "if(Get-Process -Name WorkBuddy-app -ErrorAction Ignore){exit 7}"],{stdio:'ignore',windowsHide:true});
}
function checkClosed(){
  try{assertWorkBuddyClosed()}catch{throw Error('请先从托盘退出 WorkBuddy，再重试。')}
}

function verifyAdapters(info,profile,removing=false){
  const {identity}=require('../../setup.cjs');
  let targets=removing?info.added:info.agents.filter(a=>a!=='codex');
  if(removing){
    const existing=require('../../setup.cjs').manage('status','all',profile).existing;
    if(targets.includes('workbuddy')&&!existing.workbuddy&&require('../../packages/workbuddy/provision.cjs').inspect(profile).installed)
      throw Error('Preserve independent WorkBuddy extension.');
    targets=targets.filter(n=>existing[n]);
  }
  if(!targets.length)return [];
  for(const name of ['cli',...targets]){
    const value=identity(profile,name,info.added.includes(name)?info.instance:undefined);
    if(!value||value!==info.identities?.[name])throw Error('Adapter missing or replaced. Preserved: '+name);
  }
  return targets;
}
function install(agents,{profile=os.homedir(),builder=build,manage=require('../../setup.cjs').manage,closed=checkClosed}={}){
  const p=layout(profile);
  agents=listAgents(agents.join(','));
  const prior=verify(p.app);
  if(prior){
    if([...agents].sort().join()!==[...prior.agents].sort().join())throw Error('Use the original selection or uninstall chat first.');
    verifyAdapters(prior,profile);
    return {installed:true,changed:false,agents};
  }
  const selected=agents.filter(a=>a!=='codex');
  const existing=manage('status','all',profile).existing;
  const {identity}=require('../../setup.cjs');
  for(const name of selected)if(existing[name])identity(profile,name);
  if(selected.length&&existing.cli)identity(profile,'cli');
  if(selected.includes('workbuddy')&&!existing.workbuddy){
    closed();
    if(require('../../packages/workbuddy/provision.cjs').inspect(profile).installed)
      throw Error('Preserve the independently installed WorkBuddy extension.');
  }
  fs.mkdirSync(path.dirname(p.app),{recursive:true});
  fs.mkdirSync(p.app);
  const instance=crypto.randomUUID(),added=[];
  let owned;
  try{
    for(const f of sources)fs.copyFileSync(path.join(__dirname,f),path.join(p.app,f),fs.constants.COPYFILE_EXCL);
    fs.mkdirSync(path.join(p.app,'icons'));
    for(const name of ['workbuddy.svg','raccoon.svg'])
      fs.copyFileSync(path.join(repo,'docs',name),path.join(p.app,'icons',name),fs.constants.COPYFILE_EXCL);
    builder(path.join(p.app,'engine'));
    fs.mkdirSync(p.data,{recursive:true});
    fs.mkdirSync(p.cwd,{recursive:true});
    execFileSync(p.python,['-I','-B',path.join(p.app,'server.py'),'17842','--check'],
      {cwd:p.data,env:envForChild(p),windowsHide:true,timeout:90000,stdio:'ignore'});
    owned=inventory(p.app);
    for(const name of selected){
      const result=manage('install',name,profile,instance);
      if(result.changed.includes(name))added.push(name);
    }
    const files=owned;
    const identities=Object.fromEntries((selected.length?['cli',...selected]:[]).map(n=>[n,identity(profile,n)]));
    fs.writeFileSync(path.join(p.app,marker),JSON.stringify({owner:'cross-agent/chat/1',instance,agents,added,files,identities}),
      {flag:'wx',mode:0o600});
    return {installed:true,changed:true,agents,added};
  }catch(err){
    for(const name of added.reverse())manage('uninstall',name,profile);
    // This attempt created the empty app directory exclusively. Data lives outside it.
    // Preserve incomplete builds rather than delete an unknown directory.
    if(owned&&JSON.stringify(owned)===JSON.stringify(inventory(p.app)))erase(p.app,owned);
    else{
      const recovery=p.app+'-incomplete-'+crypto.randomBytes(6).toString('hex');
      fs.renameSync(p.app,recovery);
      console.error('Incomplete installation preserved for inspection:',recovery);
    }
    throw err;
  }
}

function live(p){
  if(!plain(p.state))return null;
  const state=read(p.state);
  if(!Number.isSafeInteger(state.pid)||state.pid<1||!Number.isSafeInteger(state.at))throw Error('Invalid worker state.');
  try{process.kill(state.pid,0)}catch(err){if(err.code==='ESRCH')return null;throw err}
  if(process.platform==='win32' && (Date.now()-state.at>20000||state.at>Date.now()+5000)){
    const same=execFileSync('pwsh.exe',['-NoProfile','-NonInteractive','-Command',
      '$p=Get-CimInstance Win32_Process -Filter "ProcessId='+state.pid+'";if ($p.ExecutablePath -eq $env:CA_NODE -and $p.CommandLine.Contains($env:CA_HOST)){"worker"}'],
      {encoding:'utf8',timeout:8000,windowsHide:true,env:{...envForChild(),CA_NODE:process.execPath,CA_HOST:path.join(p.app,'chat-host.cjs')}});
    if(same.trim()!=='worker')return null;
  }
  return state;
}
async function stop(p){
  if(!live(p))return;
  fs.writeFileSync(p.stop,'stop',{mode:0o600});
  for(let i=0;i<80;i++){await wait(250);if(!live(p))return}
  throw Error('Still waiting for an active desktop turn or server shutdown. No files removed.');
}
async function uninstall({profile=os.homedir(),manage=require('../../setup.cjs').manage,closed=checkClosed}={}){
  const p=layout(profile);
  await stop(p);
  const info=verify(p.app);
  if(!info)return {installed:false,changed:false};
  const remaining=verifyAdapters(info,profile,true);
  if(remaining.includes('workbuddy')){
    closed();
    require('../../packages/workbuddy/provision.cjs').removalPlan(profile);
  }
  // Detach the validated directory first so an OS sharing violation cannot
  // strand a partially erased engine at the next installation's destination.
  const detached=p.app+'-removing-'+crypto.randomBytes(6).toString('hex');
  fs.renameSync(p.app,detached);
  try {
    for(const name of remaining)manage('uninstall',name,profile);
  } catch(error){
    fs.renameSync(detached,p.app);
    throw error;
  }
  try{erase(detached,info.files)}catch{
    throw Error('Chat detached. Some files are still in use. Preserved for review: '+detached);
  }
  return {installed:false,changed:true,retained:p.data};
}

async function ask(question){
  const rl=require('node:readline/promises').createInterface({input:process.stdin,output:process.stdout});
  try{return (await rl.question(question)).trim()}finally{rl.close()}
}
async function pick(label,items,display=String){
  if(!items.length)throw Error('No options for '+label);
  console.log(label+'\n'+items.map((x,i)=>(i+1)+'. '+display(x)).join('\n'));
  const n=Number(await ask('请选择编号 > '));
  if(!Number.isInteger(n)||n<1||n>items.length)throw Error('Invalid selection');
  return items[n-1];
}
async function configure(p,agents){
  if(live(p))throw Error('请先停止群聊，再修改配置。');
  const previous=plain(p.settings)?read(p.settings):{};
  const cfg={version:1,live:true,agents,port:Number(await ask('本机端口 ['+(previous.port||17842)+'] > ')||previous.port||17842),
    limit:Number(await ask('每个话题最多发言次数 1–6 ['+(previous.limit||6)+'] > ')||previous.limit||6)};
  const choices=[];
  for(const name of agents){
    if(name==='codex'){
      const catalog=await require('./codex-chat.cjs').catalog();
      const item=await pick('Codex · 客户端内置模型列表，额度与账号可用性需另行确认',catalog,
        row=>row.model+(row.contextWindow?' · '+row.contextWindow+' tokens':''));
      cfg.codex={model:item.model,effort:await pick('Codex 思考强度',item.efforts)};
    }else{
      await require('./desktop-host.cjs').wake(name);
      const models=JSON.parse(execFileSync(process.execPath,[p.cli,'models',name],{encoding:'utf8',env:envForChild(p)}));
      if(models.configured){
        console.log(name,models.saved);
        if(/^y(es)?$/i.test(await ask('沿用这组设置？[y/N] ')))continue;
      }
      const model=await pick(name+' 模型',models.items.filter(x=>x.available),x=>x.id);
      const settings={model:model.id};
      if(model.thinkingLevels.length)settings.thinking=await pick('思考强度',model.thinkingLevels,x=>model.thinkingLabels?.[x]||x);
      if(model.contextWindows.length)settings.contextWindow=await pick('上下文窗口（tokens）',model.contextWindows);
      choices.push({name,settings});
    }
  }
  validate(cfg,agents);
  console.log(cfg);
  for(const {name,settings} of choices)console.log(name,settings);
  console.log('仅在本人电脑使用。启动后，点名会调用真实客户端，可能消耗额度。群内成员会收到讨论内容，桌面工具权限由各产品控制。');
  if(!/^y(es)?$/i.test(await ask('保存配置并允许启动后自动应答？[y/N] ')))throw Error('Chat configuration cancelled.');
  for(const {name,settings} of choices){
    execFileSync(process.execPath,[p.cli,'configure',name],{input:JSON.stringify({...settings,confirmed:true}),env:envForChild(p),windowsHide:true});
    console.log('已保存桌面默认偏好',name);
  }
  write(p.settings,cfg);
}
async function start(p,info,open=true){
  if(!plain(p.settings))throw Error('请先运行 Chat-Configure.cmd。');
  const cfg=validate(read(p.settings),info.agents);
  let current=live(p);
  if(!current){
    for(const file of [p.stop,p.open,p.failure,p.state])if(plain(file))fs.unlinkSync(file);
    const child=spawn(process.execPath,[path.join(p.app,'chat-host.cjs'),'--live',...cfg.agents],
      {cwd:p.data,detached:true,windowsHide:true,stdio:'ignore',env:envForChild(p)});
    let failed=false;
    child.on('error',()=>{failed=true});
    child.unref();
    for(let i=0;i<360;i++){
      await wait(500);
      current=live(p);
      if(current?.status==='online')break;
      if(failed||child.exitCode!==null||plain(p.failure))break;
    }
  }
  if(current?.status!=='online'||Date.now()-current.at>30000){
    const phase=plain(p.failure)?read(p.failure).phase:'startup';
    throw Error('Chat unavailable at '+phase+'. Check port, signed-in clients and preferences.');
  }
  if(open){
    const id=crypto.randomUUID();
    fs.writeFileSync(p.open,id,{mode:0o600});
    let ack;
    for(let i=0;i<120;i++){
      await wait(250);
      if(plain(p.opened))ack=read(p.opened);
      if(ack?.id===id)break;
    }
    if(ack?.id!==id||!ack.ok||!live(p))throw Error('Browser launch unconfirmed.');
  }
  return {port:cfg.port,online:current.members,missing:cfg.agents.filter(n=>!current.members.includes(n))};
}
async function main(args){
  const [major,minor]=process.versions.node.split('.').map(Number);
  if(major<24||major===24&&minor<13)throw Error('Node 24.13+ required');
  return exclusive(layout(),'control',()=>command(args));
}
async function command(args){
  const [action,flag,value,...other]=args;
  if(process.platform!=='win32'||other.length||flag&&!(action==='install'&&flag==='--agents'&&value))
    throw Error('Windows only. Use chat launch | install [--agents workbuddy,raccoon,codex] | configure | start | stop | status | uninstall');
  const p=layout();
  if(action==='stop'){await stop(p);return {stopped:true}}
  if(action==='status'){
    const app=verify(p.app);
    if(app)verifyAdapters(app,os.homedir());
    return {installed:!!app,agents:app?.agents,configured:!!plain(p.settings),worker:live(p)};
  }
  let fresh=false;
  if(action==='install'||(action==='launch'&&!plain(p.app))){
    for(const name of ['build.ps1','overlay.ps1']){
      const stream=path.join(__dirname,'bootstrap',name)+':Zone.Identifier';
      if(fs.existsSync(stream)&&/ZoneId=[34]/.test(fs.readFileSync(stream,'utf8')))
        throw Error('请先核对下载来源和 ZIP 的 SHA256，在受信任的 ZIP 属性中解除锁定后重新解压。无需修改系统执行策略。');
    }
    const selected=value||await ask('选择产品，用英文逗号分隔 [workbuddy,raccoon,codex] > ')||supported.join();
    const installed=install(listAgents(selected));
    if(action==='install')return installed;
    fresh=installed.changed;
  }
  if(action==='uninstall')return uninstall();
  const info=verify(p.app);
  if(!info)throw Error('请先运行 Chat-Install.cmd。');
  verifyAdapters(info,os.homedir());
  if(action==='configure'){await configure(p,info.agents);return {configured:true}}
  if(action==='launch' && (fresh||!plain(p.settings)))await configure(p,info.agents);
  if(action==='start'||action==='launch')return start(p,info);
  throw Error('Unknown chat action');
}
module.exports={main,layout,verify,install,uninstall,configure,start,stop,live,listAgents};
