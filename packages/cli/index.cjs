#!/usr/bin/env node
'use strict';
const fs=require('node:fs'),path=require('node:path');
const {createInterface}=require('node:readline');
const version=require('./package.json').version;
const products=['workbuddy','raccoon'];
const other=['doubao','codearts','trae-cn','qwenwork','astudio'];
function connector(action,name,q={},live=false){
  if(!other.includes(name))throw Error('Unknown connector');
  if(action==='send'&&(!live||!['doubao','trae-cn'].includes(name)))throw Error('CLI dispatch unavailable');
  if(name==='doubao')return require('./doubao.cjs').run(action,q,live);
  const adapter=['codearts','trae-cn'].includes(name)?require('./coding-agents.cjs'):require('./office-agents.cjs');
  return adapter.run(action,name,q,live);
}
const fields=['task','title','project','cwd','sessionId','after','requestId','model','thinking','contextWindow','remember','confirmed'];
function load(name){
  if(!products.includes(name))throw Error('Choose workbuddy or raccoon');
  return require(discovery.componentPath(name));
}
const discovery=require('./discovery.cjs');
const {uuid,text,turn}=require('./dispatch.cjs');
function wake(agent){
  if(!products.includes(agent))throw Error('Unsupported wake target');
  const r=require('node:child_process').spawnSync(process.execPath,[path.join(__dirname,'desktop.cjs'),agent],
    {env:require('./desktop.cjs').environment(),encoding:'utf8',windowsHide:true,timeout:55000});
  if(r.status!==0)throw Error('Wake unconfirmed. Check the installation and publisher.');
  return JSON.parse(r.stdout);
}
function extension(agent,action,flag){
  if(agent!=='workbuddy'||flag!=='--live'||!['install','uninstall'].includes(action))
    throw Error('Use extension workbuddy install|uninstall --live');
  if(process.platform!=='win32')throw Error('Requires Windows');
  const r=require('node:child_process').spawnSync('pwsh.exe',['-NoProfile','-NonInteractive','-Command',
    "if(Get-Process -Name WorkBuddy-app -ErrorAction Ignore){exit 1}"],{env:require('./desktop.cjs').environment(),windowsHide:true,timeout:15000});
  if(r.status!==0)throw Error('WorkBuddy must be closed before changing the extension.');
  return load(agent).run(action);
}
function execute(action,name,q={},live=false,events){
  if(other.includes(name)&&['doctor','models'].includes(action))return connector(action,name,q);
  if(!['doctor','models','configure','forget','resolve','send','last','progress'].includes(action))throw Error('Unknown action');
  if(!q||typeof q!=='object'||Array.isArray(q)||Object.entries(q).some(([k,v])=>!fields.includes(k)||(['remember','confirmed'].includes(k)?typeof v!=='boolean':k==='contextWindow'?(!Number.isSafeInteger(v)||v<1):!text(v))))
    throw Error('Invalid task fields');
  if(action!=='configure'&&Object.hasOwn(q,'confirmed'))throw Error('Use a separate configure action');
  if(action==='send'&&(!live||!q.task||q.task.length>12000||!q.requestId||!!q.after!==!!q.sessionId||
      (q.sessionId?!!q.title:!q.title||q.title.length>64)))throw Error('Require --live, requestId, task and either title or sessionId + after');
  if(action==='progress'&&(!products.includes(name)||Object.keys(q).some(k=>!['sessionId','requestId','after','cwd','project'].includes(k))))
    throw Error('Progress accepts a request or session, optional current run ID and directory.');
  const adapter=load(name);
  if(action==='send'){
    if(!uuid(q.requestId)||
       (q.cwd!==undefined)===(q.project!==undefined)||q.cwd!==undefined&&(!path.isAbsolute(q.cwd)||!fs.statSync(q.cwd).isDirectory()))
      throw Error('Require a UUID requestId and one absolute directory or project.');
    if(q.project?.startsWith('-')||q.sessionId&&(!uuid(q.sessionId)||!turn(name,q.after)))throw Error('Invalid project or native turn.');
    // A cold launch can take tens of seconds. Pin the directory through wake
    // rather than trusting that its spelling still designates the same project.
    const before=q.cwd&&fs.statSync(q.cwd,{bigint:true});
    wake(name);
    if(before){
      const current=fs.statSync(q.cwd,{bigint:true});
      if(!current.isDirectory()||current.dev!==before.dev||current.ino!==before.ino)
        throw Error('Authorized directory changed during startup');
    }
  }
  return adapter.run(action,q,live,events);
}
function server({live=false,cwd,identity,cliOnly=false}={},schedule){
  if(typeof live!=='boolean'||typeof cliOnly!=='boolean')throw Error('Invalid MCP authorization');
  const ids=new Set();
  const root=cwd&&fs.realpathSync.native(cwd);
  if(live&&(!cwd||!path.isAbsolute(cwd)||!fs.statSync(root).isDirectory()))throw Error('Live MCP requires one absolute --allow-dir');
  const allowed=live?fs.statSync(root,{bigint:true}):null;
  if(identity&&(root!==cwd||allowed.dev!==identity.dev||allowed.ino!==identity.ino))throw Error('Directory changed');
  const properties={agent:{type:'string',enum:[...products,...other]}};
  const tools=[{name:'cross_agent_doctor',description:'Check desktop compatibility. No dispatch.',inputSchema:{type:'object',properties,required:['agent'],additionalProperties:false}}];
  tools.push({...tools[0],name:'cross_agent_models',description:'List native model options, thinking levels, context windows in tokens and saved preferences. May wake the extension, never sends a prompt.'});
  tools.push({name:'cross_agent_discover',description:'Probe known local harnesses without launching apps or sending tasks.',
    inputSchema:{type:'object',properties:{},additionalProperties:false}});
  if(live){
    const properties={agent:{type:'string',enum:products}};
    if(cliOnly)tools.push({name:'cross_agent_cli_send',description:'Separate CLI session. Requires explicit CLI consent, a fixed local directory and exact model. No desktop visibility guarantee.',
      inputSchema:{type:'object',additionalProperties:false,required:['agent','requestId','task','model','cliOnly'],
        properties:{agent:{type:'string',enum:['doubao','trae-cn']},requestId:{type:'string'},task:{type:'string'},
          model:{type:'string'},thinking:{type:'string'},cliOnly:{type:'boolean',const:true}}}});
    tools.push({...tools[0],name:'cross_agent_wake',inputSchema:{...tools[0].inputSchema,properties},description:'Wake one authorized native desktop product. Never sends a task.'});
    tools.push({name:'cross_agent_progress',description:'Read current desktop turn metadata without restarting or resending. Use the send requestId. Optional after pins the current run.',
      inputSchema:{type:'object',properties:{...properties,sessionId:{type:'string'},requestId:{type:'string'},after:{type:'string'}},required:['agent'],anyOf:[{required:['sessionId']},{required:['requestId']}],additionalProperties:false}});
    tools.push({name:'cross_agent_configure',description:'Save defaults only after user confirms model, thinking level and context length. Read cross_agent_models first. Never sends a prompt.',
      inputSchema:{type:'object',additionalProperties:false,properties:{...properties,model:{type:'string'},thinking:{type:'string'},contextWindow:{type:'integer',minimum:1},confirmed:{type:'boolean',const:true}},required:['agent','model','confirmed']}});
    const extra=Object.fromEntries(['task','title','sessionId','after','requestId','model'].map(k=>[k,{type:'string'}]));
    Object.assign(extra,{thinking:{type:'string'},contextWindow:{type:'integer',minimum:1},remember:{type:'boolean',description:'Only true if user explicitly wants to remember these settings for this product.'}});
    tools.push({name:'cross_agent_send',description:'Run one authorized desktop adapter task in the configured directory. May spend credits. Query cross_agent_models first. Use a title for new sessions or sessionId and after to reuse the exact prior settings. Never retry with a new requestId automatically.',
      inputSchema:{type:'object',properties:{...properties,...extra},required:['agent','requestId','task'],additionalProperties:false}});
  }
  return function handle(msg){
    const invalid=()=>({jsonrpc:'2.0',id:null,error:{code:-32600,message:'Invalid request'}});
    if(!msg||msg.jsonrpc!=='2.0'||typeof msg.method!=='string'||Array.isArray(msg))return invalid();
    if(!Object.hasOwn(msg,'id'))return;
    // The reader owns the entire session, including requests executed in a worker.
    if(!(typeof msg.id==='string'||Number.isSafeInteger(msg.id))||ids.has(msg.id)||
       Object.hasOwn(msg,'result')||Object.hasOwn(msg,'error')||
       (msg.params!==undefined&&(!msg.params||typeof msg.params!=='object'||Array.isArray(msg.params))))return invalid();
    ids.add(msg.id);
    const response={jsonrpc:'2.0',id:msg.id};
    if(msg.method==='initialize')response.result={protocolVersion:'2025-06-18',capabilities:{tools:{}},serverInfo:{name:'cross-agent',version}};
    else if(msg.method==='ping')response.result={};
    else if(msg.method==='tools/list')response.result={tools:structuredClone(tools)};
    else if(msg.method==='tools/call'){
      try{
        const tool=tools.find(t=>t.name===msg.params?.name);
        const args=msg.params?.arguments===undefined?{}:msg.params.arguments;
        if(!tool||!args||typeof args!=='object'||Array.isArray(args)||Object.keys(args).some(k=>!Object.hasOwn(tool.inputSchema.properties,k)))throw Error('Unsupported tool or parameters');
        if(tool.inputSchema.required?.some(k=>!Object.hasOwn(args,k)))throw Error('Missing required field');
        for(const [key,value] of Object.entries(args)){
          const rule=tool.inputSchema.properties[key];
          if((rule.type==='integer'? !Number.isSafeInteger(value):typeof value!==rule.type)||
            (rule.minimum!==undefined&&value<rule.minimum)||(rule.enum&&!rule.enum.includes(value))||
            (Object.hasOwn(rule,'const')&&rule.const!==value))throw Error('Invalid tool parameter');
        }
        if(['cross_agent_send','cross_agent_progress','cross_agent_cli_send'].includes(tool.name)){
          const current=fs.statSync(root,{bigint:true});
          if(path.relative(root,fs.realpathSync.native(root))||!current.isDirectory()||
             current.dev!==allowed.dev||current.ino!==allowed.ino)throw Error('Authorized directory changed');
        }
        const {agent,...params}=args;
        if(schedule&&schedule(msg,tool.name,agent))return;
        let result;
        switch(tool.name){
          case 'cross_agent_discover': result=discovery.discover(); break;
          case 'cross_agent_wake': result=wake(agent); break;
          case 'cross_agent_doctor': result=execute('doctor',agent); break;
          case 'cross_agent_models': result=execute('models',agent); break;
          case 'cross_agent_configure': result=execute('configure',agent,params); break;
          case 'cross_agent_progress': result=execute('progress',agent,{...params,cwd:root}); break;
          case 'cross_agent_cli_send': {
            const {cliOnly:consent,...task}=params;
            if(consent!==true||!cliOnly||!live)throw Error('Explicit CLI consent required');
            const row=connector('send',agent,{...task,cwd:root},true);
            result={...row,workspace:root,nativeDesktopOwned:false,
              inputSha256:require('node:crypto').createHash('sha256').update(task.task).digest('hex')};
            break;
          }
          case 'cross_agent_send': result=execute('send',agent,{...params,cwd:root},live); break;
          default: throw Error('Unsupported tool');
        }
        response.result={content:[{type:'text',text:JSON.stringify(result)}]};
      }catch(error){
        if(msg.params?.name==='cross_agent_cli_send'&&/^TRAE ACP (sandbox-unavailable|workspace-not-trusted|authentication-required|timeout|model-unconfirmed|unconfirmed)\. No prompt sent\.$/.test(error.message))
          return {...response,result:{isError:true,content:[{type:'text',text:error.message}]}};
        response.result={isError:true,content:[{type:'text',text:error.message?.startsWith('SETUP_REQUIRED')?'SETUP_REQUIRED: call cross_agent_models, confirm the three choices with the user, then call cross_agent_configure. No task sent.':'Unconfirmed. Check local adapter and native history. Do not resubmit.'}]};
      }
    }else response.error={code:-32601,message:'Method not found'};
    return response;
  };
}
async function wizard(agent){
  const list=execute('models',agent).items.filter(x=>x.available);
  if(!list.length)throw Error('No available models');
  const rl=require('node:readline/promises').createInterface({input:process.stdin,output:process.stderr});
  async function pick(label,items,format=String){
    if(!items.length){console.error(label+': managed by the desktop');return undefined}
    console.error(label+'\n'+items.map((x,i)=>'  '+(i+1)+'. '+format(x)).join('\n'));
    const n=Number(await rl.question('Select a number: '));
    if(!Number.isInteger(n)||n<1||n>items.length)throw Error('Invalid selection. No changes saved.');
    return items[n-1];
  }
  try{
    const m=await pick('Model',list,x=>x.id);
    const thinking=await pick('Thinking',m.thinkingLevels,x=>m.thinkingLabels?.[x]||x);
    const contextWindow=await pick('Context window (tokens)',m.contextWindows);
    const choice={model:m.id,...(thinking?{thinking}:{}),...(contextWindow?{contextWindow}:{})};
    console.error(JSON.stringify(choice));
    if(!/^y(es)?$/i.test((await rl.question('Save these defaults for '+agent+'? [y/N] ')).trim()))return;
    console.log(JSON.stringify(execute('configure',agent,{...choice,confirmed:true})));
  }finally{rl.close()}
}
async function main(argv,workspaceIdentity){
  const [action,agent,flag]=argv;
  if(!action||action==='--help')return console.log('cross-agent run raccoon --live (--project NAME | --cwd DIR) [--stream-text | --approved-auto-restart [--monitor-seconds N] [--batch | --session]] (UTF-8 stdin)\ncross-agent discover | guide | progress workbuddy|raccoon | doctor|models|wake|configure|forget|resolve|send|last workbuddy|raccoon [--live] (JSON stdin)\ncross-agent extension workbuddy install|uninstall --live\ncross-agent doctor|models doubao|trae-cn|codearts|qwenwork|astudio\ncross-agent send doubao --cli-only --live [--desktop-view]\ncross-agent send trae-cn --cli-only --live\ncross-agent doctor|models|probe codearts --tui (JSON stdin)\ncross-agent send codearts --tui --cli-only --live (JSON stdin)\ncross-agent mcp [--live --allow-dir ABSOLUTE_PATH [--allow-cli-only]]');
  const print=value=>console.log(JSON.stringify(value));
  if(action==='run'&&agent==='raccoon'){
    const pc=require('./raccoon-run.cjs');
    const args=argv.slice(2);
    const opts=pc.parse(args);
    if(process.stdin.isTTY)throw Error('Pipe the task as UTF-8 text to stdin');
    if(opts.session)return load('raccoon').runSession(opts,process.stdin,row=>print({event:'result',...row}))
      .then(print);
    const text=fs.readFileSync(0,'utf8');
    const emit=event=>console.error(JSON.stringify(event));
    return (opts['approved-auto-restart']?pc.runNative(args,text,load('raccoon').runNative,emit):pc.run(args,text,execute,emit))
      .then(print);
  }
  if(action==='--version'&&argv.length===1)return console.log(version);
  if(action==='guide'&&argv.length===1)return console.log(fs.readFileSync(path.join(__dirname,'AGENTS.md'),'utf8'));
  if(action==='discover'&&argv.length===1)return print(discovery.discover());
  if(action==='wake'&&argv.length===3&&flag==='--live')return print(wake(agent));
  if(action==='extension'&&argv.length===4)return print(extension(agent,flag,argv[3]));
  const input=()=>{
    try{return JSON.parse(fs.readFileSync(0,'utf8').replace(/^\uFEFF/,''))}
    catch{throw Error('Expected one JSON request on stdin.')}
  };
  if(other.includes(agent)){
    if(agent==='doubao'&&action==='send'&&argv.length===5&&['--cli-only','--live','--desktop-view'].every(k=>argv.includes(k)))
      return require('./doubao.cjs').run('send',input(),true,true).then(print);
    if(agent==='codearts'&&flag==='--tui'&&((['doctor','models','probe'].includes(action)&&argv.length===3)||
       (action==='send'&&argv.length===5&&argv.includes('--live')&&argv.includes('--cli-only'))))
      return print(require('./codearts-tui.cjs').run(action,input(),action==='send'));
    if(['doctor','models'].includes(action)&&argv.length===2)return print(connector(action,agent));
    if(action==='models'&&agent==='codearts'&&argv.length===4&&flag==='--cwd')
      return print(connector(action,agent,{cwd:argv[3]}));
    if(action==='send'&&['doubao','trae-cn'].includes(agent)&&argv.length===4&&argv.includes('--live')&&argv.includes('--cli-only'))
      return print(connector(action,agent,input(),true));
    throw Error('Unsupported route or missing --cli-only --live');
  }
  if(action==='mcp'){
    const cliOnly=argv.length===5&&argv[4]==='--allow-cli-only';
    if(argv.length!==1&&!((argv.length===4||cliOnly)&&agent==='--live'&&flag==='--allow-dir'))throw Error('Invalid MCP arguments');
    const live=agent==='--live';
    if(live&&!path.isAbsolute(argv[3]))throw Error('Expected absolute directory');
    const cwd=live?fs.realpathSync.native(argv[3]):undefined;
    const allowed=live?fs.statSync(cwd,{bigint:true}):null;
    if(workspaceIdentity&&(!allowed||allowed.dev!==workspaceIdentity.dev||allowed.ino!==workspaceIdentity.ino))
      throw Error('Authorized workspace changed');
    let busy=false;
    const handle=server({live,cwd,identity:allowed,cliOnly},(msg,tool,target)=>{
          const write=['cross_agent_send','cross_agent_cli_send','cross_agent_configure','cross_agent_wake'].includes(tool);
          if(write&&busy){
            print({jsonrpc:'2.0',id:msg.id,error:{code:-32000,message:'Dispatch in progress'}});
            return true;
          }
          // New reads need a current grant. Notifications belong to the already admitted request.
          if(workspaceIdentity&&(write||tool==='cross_agent_progress')&&
             workspaceIdentity.recheck?.()!==true)throw Error('Workspace authorization changed');
          // Keep the MCP reader available for progress and ping while the adapter blocks.
          if(tool==='cross_agent_send'&&products.includes(target)){
            const {Worker}=require('node:worker_threads');
            // Windows workers use case-sensitive environment keys even when the host does not.
            const launch=request=>new Worker(__filename,{env:require('./desktop.cjs').environment(),
              workerData:{msg:request,cwd,dev:allowed.dev,ino:allowed.ino}});
            const worker=launch(msg);
            busy=true;
            const token=msg.params._meta?.progressToken;
            let timer,sampling=false,last,count=0;
            if(typeof token==='string'||Number.isSafeInteger(token)){
              timer=setInterval(()=>{
                if(sampling)return;
                const query={jsonrpc:'2.0',id:msg.id,method:'tools/call',params:{name:'cross_agent_progress',
                  arguments:{agent:target,requestId:msg.params.arguments.requestId}}};
                let probe;
                try{probe=launch(query)}catch{return}
                sampling=true;
                probe.once('error',()=>{});
                probe.once('exit',()=>{sampling=false});
                probe.once('message',response=>{
                  if(!timer||response.result?.isError)return;
                  try{
                    const {status,progress:p}=JSON.parse(response.result.content[0].text);
                    const message=target+' '+status+' | tool calls '+p.total+
                      (target==='workbuddy'?' | results '+p.results+' | messages '+p.messages:
                        ' | completed '+p.completed+' | failed '+p.failed+' | running '+p.running+
                        ' | cancelled '+p.cancelled+' | unknown '+p.unknown);
                    if(message===last)return;
                    last=message;
                    print({jsonrpc:'2.0',method:'notifications/progress',params:{progressToken:token,progress:++count,message}});
                  }catch{}
                });
              },5000);
            }
            const finish=result=>{
              if(!busy)return;
              clearInterval(timer);
              timer=null;
              busy=false;
              console.log(JSON.stringify(result||{jsonrpc:'2.0',id:msg.id,error:{code:-32603,message:'Dispatch unconfirmed. Inspect the original request.'}}));
            };
            let response;
            worker.once('message',value=>{response=value});
            worker.once('error',()=>{response=undefined});
            worker.once('exit',code=>finish(code===0?response:undefined));
            return true;
          }
    });
    createInterface({input:process.stdin}).on('line',line=>{
      try{
        const result=handle(JSON.parse(line));if(result)print(result);
      }
      catch{console.log(JSON.stringify({jsonrpc:'2.0',id:null,error:{code:-32700,message:'Invalid JSON'}}))}
    });
    return;
  }
  if(argv.length>3||flag&&flag!=='--live')throw Error('Unexpected arguments');
  if(action==='configure'&&process.stdin.isTTY)return wizard(agent);
  const data=['configure','resolve','send','last','progress'].includes(action)?input():{};
  print(execute(action,agent,data,flag==='--live'));
}
function fail(e){console.error(e.message);process.exitCode=1}
if(require.main===module)try{
  const {isMainThread,parentPort,workerData}=require('node:worker_threads');
  if(isMainThread)main(process.argv.slice(2)).catch(fail);
  else{
    const {msg,cwd,dev,ino}=workerData;
    const handle=server({live:true,cwd,identity:{dev,ino}});
    parentPort.postMessage(handle(msg));
  }
}catch(e){fail(e)}
module.exports={execute,server,main};
