#!/usr/bin/env node
'use strict';
const fs=require('node:fs'),path=require('node:path');
const {createInterface}=require('node:readline');
const version=require('./package.json').version;
const products=['workbuddy','raccoon'];
const fields=['task','title','project','cwd','sessionId','after','requestId','model','thinking','contextWindow','remember','confirmed'];
function load(name){
  if(!products.includes(name))throw Error('Choose workbuddy or raccoon');
  const folder=path.join(__dirname,'..',name);
  if(fs.existsSync(path.join(folder,'package.json'))&&require(path.join(folder,'package.json')).name==='@cross-agent/'+name)
    return require(path.join(folder,'index.cjs'));
  try{return require('@cross-agent/'+name)}catch{throw Error('Missing adapter: '+name)}
}
function execute(action,name,q={},live=false){
  if(!['doctor','models','configure','forget','resolve','send','last'].includes(action))throw Error('Unknown action');
  if(!q||typeof q!=='object'||Array.isArray(q)||Object.entries(q).some(([k,v])=>!fields.includes(k)||(['remember','confirmed'].includes(k)?typeof v!=='boolean':k==='contextWindow'?(!Number.isSafeInteger(v)||v<1):typeof v!=='string'||!v.trim()||v.includes('\0'))))
    throw Error('Invalid task fields');
  if(action!=='configure'&&Object.hasOwn(q,'confirmed'))throw Error('Use a separate configure action');
  if(action==='send'&&(!live||!q.task||q.task.length>12000||!q.requestId||!!q.after!==!!q.sessionId||
      (q.sessionId?!!q.title:!q.title||q.title.length>64)))throw Error('Require --live, requestId, task and either title or sessionId + after');
  return load(name).run(action,q,live);
}
function server({live=false,cwd}={}){
  const root=cwd&&fs.realpathSync.native(cwd);
  if(live&&(!cwd||!path.isAbsolute(cwd)||!fs.statSync(root).isDirectory()))throw Error('Live MCP requires one absolute --allow-dir');
  const properties={agent:{type:'string',enum:products}};
  const tools=[{name:'cross_agent_doctor',description:'Check desktop compatibility. No dispatch.',inputSchema:{type:'object',properties,required:['agent'],additionalProperties:false}}];
  tools.push({...tools[0],name:'cross_agent_models',description:'List native model options, thinking levels, context windows in tokens and saved preferences. May wake the extension, never sends a prompt.'});
  if(live){
    tools.push({name:'cross_agent_configure',description:'Save defaults only after user confirms model, thinking level and context length. Read cross_agent_models first. Never sends a prompt.',
      inputSchema:{type:'object',additionalProperties:false,properties:{...properties,model:{type:'string'},thinking:{type:'string'},contextWindow:{type:'integer',minimum:1},confirmed:{type:'boolean',const:true}},required:['agent','model','confirmed']}});
    const extra=Object.fromEntries(['task','title','sessionId','after','requestId','model'].map(k=>[k,{type:'string'}]));
    Object.assign(extra,{thinking:{type:'string'},contextWindow:{type:'integer',minimum:1},remember:{type:'boolean',description:'Only true if user explicitly wants to remember these settings for this product.'}});
    tools.push({name:'cross_agent_send',description:'Run one authorized native desktop task in the configured directory. May spend credits. Query cross_agent_models first. Use a title for new sessions or sessionId and after to reuse the exact prior settings. Never retry with a new requestId automatically.',
      inputSchema:{type:'object',properties:{...properties,...extra},required:['agent','requestId','task'],additionalProperties:false}});
  }
  return function handle(msg){
    if(!msg||msg.jsonrpc!=='2.0'||typeof msg.method!=='string')return {jsonrpc:'2.0',id:null,error:{code:-32600,message:'Invalid request'}};
    if(!Object.hasOwn(msg,'id'))return;
    const response={jsonrpc:'2.0',id:msg.id};
    if(msg.method==='initialize')response.result={protocolVersion:'2025-06-18',capabilities:{tools:{}},serverInfo:{name:'cross-agent',version}};
    else if(msg.method==='ping')response.result={};
    else if(msg.method==='tools/list')response.result={tools};
    else if(msg.method==='tools/call'){
      try{
        const tool=tools.find(t=>t.name===msg.params?.name);
        const args=msg.params?.arguments;
        if(!tool||!args||Object.keys(args).some(k=>!Object.hasOwn(tool.inputSchema.properties,k)))throw Error('Unsupported tool or parameters');
        const {agent,...params}=args;
        const result=tool.name==='cross_agent_doctor'?execute('doctor',agent):tool.name==='cross_agent_models'?execute('models',agent):tool.name==='cross_agent_configure'?execute('configure',agent,params):execute('send',agent,{...params,cwd:root},live);
        response.result={content:[{type:'text',text:JSON.stringify(result)}]};
      }catch(error){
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
function main(argv){
  const [action,agent,flag]=argv;
  if(!action||action==='--help')return console.log('cross-agent doctor|resolve|send|last workbuddy|raccoon [--live]   (JSON stdin)\ncross-agent models|configure|forget workbuddy|raccoon\ncross-agent mcp [--live --allow-dir ABSOLUTE_PATH]');
  if(action==='mcp'){
    if(argv.length!==1&&!(argv.length===4&&agent==='--live'&&flag==='--allow-dir'))throw Error('Invalid MCP arguments');
    const handle=server({live:agent==='--live',cwd:argv[3]});
    createInterface({input:process.stdin}).on('line',line=>{
      try{const result=handle(JSON.parse(line));if(result)console.log(JSON.stringify(result))}
      catch{console.log(JSON.stringify({jsonrpc:'2.0',id:null,error:{code:-32700,message:'Invalid JSON'}}))}
    });
    return;
  }
  if(argv.length>3||flag&&flag!=='--live')throw Error('Unexpected arguments');
  if(action==='configure'&&process.stdin.isTTY)return wizard(agent).catch(e=>{console.error(e.message);process.exitCode=1});
  const data=['configure','resolve','send','last'].includes(action)?JSON.parse(fs.readFileSync(0,'utf8').replace(/^\uFEFF/,'')):{};
  console.log(JSON.stringify(execute(action,agent,data,flag==='--live')));
}
if(require.main===module)try{main(process.argv.slice(2))}catch(e){console.error(e.message);process.exitCode=1}
module.exports={execute,server};
