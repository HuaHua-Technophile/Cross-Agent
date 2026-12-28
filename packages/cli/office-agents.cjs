'use strict';
// Read-only capability readers. CLI login checks never grant desktop dispatch.
const cp = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const readline = require('node:readline');

// The bundled Astron Code binary is unsigned. Limit execution to the reviewed build.
const astronDigest = '54e033ba2acc587361f4ddb51a3dc4cc927a434a2b2eb3b719787a1a2c64c8a8';
const astron = 'acode-windows-x64.exe';
const tools = ['codex', 'codex-reply'];
const protocol = '2025-06-18';
const operationMs=8000, handshakeMs=5500;
// AStudio doctor runs version, MCP handshake, default CLI status,
// registration check and registered CLI status, sequentially. Leave time
// for process startup, hashing and teardown below the 65s MCP host deadline.
const probeMs=4*operationMs+handshakeMs+10000;

function isolated(dir) {
  const env = { TEMP:dir, TMP:dir, HOME:dir, USERPROFILE:dir, LOCALAPPDATA:dir, APPDATA:dir,
    ACODE_HOME:dir, CODEX_HOME:dir };
  for (const key of ['SystemRoot','WINDIR','ProgramFiles','ProgramFiles(x86)','ProgramData','SystemDrive']) {
    if (process.env[key]) env[key]=process.env[key];
  }
  env.PATH=path.join(env.SystemRoot,'System32');
  return env;
}

function locate(name) {
  const root=path.join(os.homedir(),'AppData','Local','Programs');
  const base=path.join(root,name==='astudio'?'AStudio':'QwenWorkCN');
  if (!fs.existsSync(base)) return null;
  if (path.relative(base,fs.realpathSync.native(base))) throw Error('Unexpected installation root');
  const files=name==='astudio' ? [path.join(base,'resources','bin',astron)] :
    fs.readdirSync(base,{withFileTypes:true}).filter(d=>d.isDirectory()&&/^\d+\.\d+\.\d+-\d+$/.test(d.name))
      .map(d=>path.join(base,d.name,'resources','bin','qwenwork.exe'));
  const present=files.filter(file=>fs.existsSync(file));
  if (!present.length) return null;
  if (present.length!==1 || path.relative(present[0],fs.realpathSync.native(present[0])) ||
      !fs.statSync(present[0]).isFile()) throw Error('Uncertain CLI location');
  return present[0];
}

function invoke(exe,args,dir,input='',extra={},timeout=operationMs) {
  const result=cp.spawnSync(exe,args,{input,cwd:dir,env:{...isolated(dir),...extra},
    timeout,maxBuffer:256*1024,encoding:'utf8',windowsHide:true,shell:false});
  if (result.status!==0 || result.error) throw Error('Unconfirmed capability');
  return result.stdout.trim();
}

function qwen(exe,dir) {
  const shell=path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
  const verify="$ErrorActionPreference='Stop';$s=Get-AuthenticodeSignature -LiteralPath $env:CA_FILE;"+
    "if($s.Status -ne 'Valid' -or $s.SignerCertificate.GetNameInfo('SimpleName',$false) -ne 'DingTalk Technology Co., Ltd.'){exit 1};'verified'";
  if (invoke(shell,['-NoProfile','-NonInteractive','-Command',verify],dir,'',{CA_FILE:exe})!=='verified')
    throw Error('Publisher mismatch');
  const version=/^qwenwork ([0-9]+\.[0-9]+\.[0-9]+-[0-9a-f]+-client) /.exec(invoke(exe,['--version'],dir))?.[1];
  if (!version) throw Error('Unrecognized CLI');
  const help=invoke(exe,['--help'],dir);
  const commands=['tools','user','version'].filter(k=>new RegExp('^  '+k+'\\s','m').test(help));
  if (!commands.includes('tools')||!commands.includes('user')) throw Error('Unrecognized capabilities');
  const cliLoginCommands=['login','auth'].filter(k=>new RegExp('^  '+k+'\\s','m').test(help));
  return {version,commands,transport:'bundled-cli',identityCheck:'signed-publisher',
    cliLoginCommands,desktopLoginReuse:'unverified',
    reason:'no-verified-desktop-submit',catalogSource:'unavailable'};
}

function cleanResponse(row){
  return !!row&&typeof row==='object'&&!Array.isArray(row)&&!row.error&&!row.isError&&!row.is_error&&
    (!Object.hasOwn(row,'success')||row.success===true)&&(row.code==null||[0,200,'0','200'].includes(row.code));
}

// Only accept explicit positive flags. A stale userId can accompany an
// authentication failure inside a nested object even on a zero exit.
function qwenIdentity(row){
  const user=Object.hasOwn(row,'data')?row.data:row;
  if(!cleanResponse(row)||!cleanResponse(user))return false;
  const pending=[row];
  while(pending.length){
    for(const [key,value] of Object.entries(pending.pop())){
      const name=key.replaceAll('_','').toLowerCase();
      if(['success','loggedin','isloggedin','authenticated','isauthenticated','login','islogin','ok'].includes(name)&&value!==true)return false;
      if(name==='status'&&![0,200,'0','200','ok','success','authenticated','logged_in','logged-in'].includes(
        typeof value==='string'?value.trim().toLowerCase():value))return false;
      if(name==='code'&&![0,200,'0','200'].includes(value))return false;
      if((name==='error'||name==='iserror')&&value!=null&&value!==false)return false;
      if(value&&typeof value==='object')pending.push(value);
    }
  }
  const id=user.userId??user.user_id??user.id;
  return typeof id==='string'?!!id.trim():Number.isSafeInteger(id)&&id>0;
}

function astronAuth(code,text){
  const line=text.trim();
  if(code===1&&/^not logged in\.?$/i.test(line))return 'not-logged-in';
  // Accept only a single known status line, rejecting mixed stdout/stderr.
  return code===0&&/^logged in (?:with|using) (?:ChatGPT|(?:an? )?API key)$/i.test(line)
    ?'logged-in':'unverified';
}

// Query only the vendor's CLI in the current Windows profile. Never read a
// credential file or pass caller tokens, URLs, proxy flags or key overrides.
// QwenWork's "user me" can contact its official service. Never query wallets.
function cliAuth(name,exe,dir,acodeHome) {
  const env={ TEMP:dir, TMP:dir, USERPROFILE:os.homedir(), HOME:os.homedir() };
  for (const key of ['SystemRoot','WINDIR','ProgramFiles','ProgramFiles(x86)','ProgramData','SystemDrive',
    'APPDATA','LOCALAPPDATA','HOMEDRIVE','HOMEPATH','USERNAME','USERDOMAIN']) {
    if (process.env[key]) env[key]=process.env[key];
  }
  env.PATH=path.join(env.SystemRoot,'System32');
  const astronCli=name==='astudio';
  if (astronCli&&acodeHome) env.ACODE_HOME=acodeHome;
  try {
    const result=cp.spawnSync(exe,astronCli?['login','status']:['user','me','--output','json','--timeout','5s'],{
      cwd:dir,env,timeout:operationMs,maxBuffer:65536,encoding:'utf8',windowsHide:true,shell:false,input:''
    });
    if(result.error||result.signal)return 'unverified';
    const status=(String(result.stdout||'')+'\n'+String(result.stderr||'')).trim();
    if(astronCli)return astronAuth(result.status,status);
    if(result.status===1&&/not logged in|authentication failed|please login first|please log in first/i.test(status))
      return 'not-logged-in';
    if(result.status!==0||result.stderr?.trim())return 'unverified';
    return qwenIdentity(JSON.parse(result.stdout))?'logged-in':'unverified';
  } catch {return 'unverified'}
}

// The packaged Windows client can use a different Acode profile from the
// standalone CLI. Only check the vendor's fixed managed location when the
// production registration matches it. Never accept a path from a caller,
// attempt a login, or return account, registry or file contents.
function registeredCliAuth(exe,dir) {
  try {
    const home=path.join(os.homedir(),'AppData','Local','Programs','AStudio Data','runtime','acode-home');
    if(!fs.statSync(home).isDirectory()||path.relative(home,fs.realpathSync.native(home)))return 'unverified';
    const shell=path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
    const match="$ErrorActionPreference='Stop';"+
      "$homePath=Get-ItemPropertyValue -LiteralPath 'HKCU:\\Software\\AStudioStorage' -Name ProductionAcodeHome;"+
      "if($homePath -isnot [string] -or $homePath -ne $env:CA_EXPECTED_HOME){exit 1};'matched'";
    if(invoke(shell,['-NoProfile','-NonInteractive','-Command',match],dir,'',{CA_EXPECTED_HOME:home})!=='matched')
      return 'unverified';
    return cliAuth('astudio',exe,dir,home);
  }catch{return 'unverified'}
}

// An isolated helper keeps the public CLI synchronous while sequencing the vendor handshake.
function query(exe,dir,mcp) {
  return new Promise((resolve,reject)=>{
    const child=cp.spawn(exe,[mcp?'mcp-server':'app-server'],{
      cwd:dir,env:isolated(dir),windowsHide:true,shell:false,stdio:['pipe','pipe','ignore']});
    const fail=()=>{child.kill();reject(Error('Capability query failed'))};
    const timer=setTimeout(fail,handshakeMs);
    child.once('error',fail);
    child.stdin.on('error',fail);
    const send=(method,id,params)=>child.stdin.write(JSON.stringify({jsonrpc:'2.0',method,id,params})+'\n');
    let phase=1,reply,size=0;
    child.stdout.on('data',data=>{size+=data.length;if(size>1024*1024)fail()});
    readline.createInterface({input:child.stdout}).on('line',line=>{
      try {
        const msg=JSON.parse(line);
        if (msg.id===undefined) return;
        if (msg.id!==phase||!cleanResponse(msg)||!cleanResponse(msg.result)||msg.method) return fail();
        if (phase===1) {
          if (mcp && (msg.result.protocolVersion!==protocol||!msg.result.capabilities?.tools)) return fail();
          phase=2;
          send(mcp?'notifications/initialized':'initialized');
          send(mcp?'tools/list':'model/list',2,mcp?{}:{limit:100});
        } else if (phase===2) {
          reply=msg.result;
          phase=3;
          child.stdin.end();
        } else fail();
      } catch {fail()}
    });
    child.once('close',code=>{
      clearTimeout(timer);
      if (code===0&&phase===3) resolve(reply);
      else reject(Error('Unconfirmed capability'));
    });
    send('initialize',1,{...(mcp?{protocolVersion:protocol}:{}),capabilities:{},clientInfo:{name:'cross-agent',version:require('./package.json').version}});
  });
}

function completeResponse(response){
  return cleanResponse(response)&&!response.nextCursor&&!response.next_cursor;
}
function checkTools(response) {
  if (!completeResponse(response)||!Array.isArray(response.tools)) return false;
  const [start,reply]=tools.map(name=>{
    const entries=response.tools.filter(x=>x?.name===name);
    return entries.length===1 ? entries[0].inputSchema?.properties : null;
  });
  const schema=x=>!!x&&typeof x==='object'&&!Array.isArray(x);
  return [start?.prompt,start?.cwd,start?.model,reply?.prompt].every(schema)&&
    Array.isArray(start?.sandbox?.enum)&&start.sandbox.enum.includes('read-only')&&
    (schema(reply?.threadId)||schema(reply?.conversationId));
}

function modelItems(response) {
  if (!completeResponse(response)||!Array.isArray(response.data)||response.data.length>100) throw Error('Incomplete catalog');
  const seen=new Set();
  return response.data.map(row=>{
    const id=row?.id;
    if (typeof id!=='string'||!/^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/.test(id)||seen.has(id)||/^auto$/i.test(id))
      throw Error('Unexpected model');
    seen.add(id);
    return {id,name:id,available:false,thinkingLevels:[],contextWindows:[]};
  });
}

async function worker(action) {
  if (!['doctor','models'].includes(action)||process.platform!=='win32') throw Error();
  const exe=locate('astudio');
  if (!exe||crypto.createHash('sha256').update(fs.readFileSync(exe)).digest('hex')!==astronDigest) throw Error();
  const scratch=fs.mkdtempDisposableSync(path.join(os.tmpdir(),'astron-'));
  try {
    const dir=scratch.path;
    if (invoke(exe,['--version'],dir)!=='astron-code 1.0.9-rc.3') throw Error();
    if (!checkTools(await query(exe,dir,true))) throw Error();
    const items=action==='models'?modelItems(await query(exe,dir,false)):undefined;
    const auth=action==='doctor'?cliAuth('astudio',exe,dir):undefined;
    const registeredAuth=action==='doctor'?registeredCliAuth(exe,dir):undefined;
    console.log(JSON.stringify({items,auth,registeredAuth}));
  } finally {scratch.remove()}
}

function run(action,name,q={},live=false) {
  if (!['astudio','qwenwork'].includes(name)||!['doctor','models'].includes(action)||live||
      !q||typeof q!=='object'||Array.isArray(q)||Object.keys(q).length)
    throw Error('Read-only office capability check. No dispatch or custom parameters.');
  const base={agent:name,installed:null,compatible:false,dispatchSupported:false,nativeDesktopOwned:false,
    ...(action==='doctor'?{cliAuth:'unverified'}:{}),
    desktopHistoryVerified:false,auth:'unverified',...(action==='models'?{items:[],configured:false,catalogSource:'unavailable'}:{})};
  if (process.platform!=='win32') return {...base,reason:'unsupported-platform'};
  let scratch;
  try {
    const exe=locate(name);
    if (!exe) return {...base,installed:false,reason:'bundled-cli-not-found'};
    base.installed=true;
    scratch=fs.mkdtempDisposableSync(path.join(os.tmpdir(),'cross-office-'));
    if (name==='qwenwork') {
      const info=qwen(exe,scratch.path);
      return {...base,...info,compatible:true,...(action==='doctor'?{cliAuth:cliAuth(name,exe,scratch.path)}:{})};
    }
    // Keep only the real home path for locating the bundled binary. The vendor runs with a fresh home.
    const out=JSON.parse(invoke(process.execPath,[__filename,'--probe-astron',action],scratch.path,'',
      {USERPROFILE:os.homedir(),HOME:os.homedir()},probeMs));
    if(!cleanResponse(out))throw Error('Unconfirmed capability');
    if (action==='models') out.items=modelItems({data:out.items});
    return {...base,compatible:true,version:'1.0.9-rc.3',transport:'mcp-stdio',tools:[...tools],
      identityCheck:'pinned-sha256',reason:'desktop-auth-and-history-unverified',
      ...(action==='doctor'?{
        cliAuth:['logged-in','not-logged-in'].includes(out.auth)?out.auth:'unverified',
        registeredCliAuth:['logged-in','not-logged-in'].includes(out.registeredAuth)?out.registeredAuth:'unverified',
        // The reviewed binary's generated LoginAccountParams schema declares
        // chatgptDeviceCode, not a verified AStudio account device flow.
        deviceLoginSchema:'chatgptDeviceCode',desktopLoginReuse:'unverified'
      }:{}),
      ...(action==='models'?{items:out.items,catalogSource:'isolated-app-server',catalogComplete:false}:{})};
  } catch {
    return {...base,reason:base.installed?'unverified-build-or-protocol':'ambiguous-installation'};
  } finally {scratch?.remove()}
}
module.exports={run,checkTools,modelItems,astronAuth};
if (require.main===module && process.argv[2]==='--probe-astron')
  worker(process.argv[3]).catch(()=>{process.exitCode=1});
