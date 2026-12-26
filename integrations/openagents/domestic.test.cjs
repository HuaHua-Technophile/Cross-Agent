'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createHash,randomUUID}=require('node:crypto');
const fs=require('node:fs');
const path=require('node:path');
const {plan,verifyReceipt}=require('./consumer.cjs');
const {server}=require('../../packages/cli/index.cjs');
const agents=['doubao','trae-cn','codearts','qwenwork','astudio'];
const cwd=fs.realpathSync.native(__dirname);
const reviewed={workspaceId:randomUUID(),thread:'channel-fixture',eventId:randomUUID(),sender:'human:fixture'};
const input={...reviewed,text:'Check this isolated fixture.',confirmed:true};
const command=agent=>['send',agent,'--live','--allow-dir',cwd,'--cli-only','--model','test-model'];
let sequence=0;
const call=(handle,name,args)=>handle({id:++sequence,jsonrpc:'2.0',method:'tools/call',params:{name,arguments:args}}).result;
const list=handle=>handle({id:++sequence,jsonrpc:'2.0',method:'tools/list'}).result.tools.map(t=>t.name);
const adapters={
  doubao:require('../../packages/cli/doubao.cjs'),
  coding:require('../../packages/cli/coding-agents.cjs'),
  office:require('../../packages/cli/office-agents.cjs')
};

// Capture spawn when the module is loaded. A regression in authorization must
// never start a real desktop, CLI or network service during this test.
function withStubHost(t,spawn){
  const key=require.resolve('./consumer.cjs');
  const previous=require.cache[key];
  t.mock.method(require('node:child_process'),'spawn',spawn);
  delete require.cache[key];
  try{return require(key)}
  finally{require.cache[key]=previous}
}

test('reviewed send rejects a replaced directory before any MCP child starts', async t=>{
  const tmp=fs.mkdtempDisposableSync(path.join(require('node:os').tmpdir(),'ca-review-'));
  t.after(()=>tmp.remove());
  let calls=0;
  const {consumer}=withStubHost(t,()=>{calls++;throw Error('unexpected dispatch')});
  for(const agent of ['doubao','trae-cn','workbuddy','raccoon']){
    const dir=path.join(tmp.path,agent);
    fs.mkdirSync(dir);
    const desktop=['workbuddy','raccoon'].includes(agent);
    const args=desktop?command(agent).slice(0,5):command(agent);
    args[4]=dir;
    const local=desktop?{...input,title:'fixture'}:input;
    const fake=t.mock.method(require('./workspace.cjs'),'workspace',async()=>{
      fs.renameSync(dir,dir+'-old');
      fs.mkdirSync(dir);
      return {workspaceId:input.workspaceId,thread:input.thread,
        messages:[{id:input.eventId,sender:input.sender,text:input.text}]};
    });
    await assert.rejects(consumer(args,local,{CROSS_AGENT_OA_WORKSPACE:input.workspaceId}),/No dispatch/);
    fake.mock.restore();
  }
  assert.equal(calls,0);
});

test('OpenAgents child receives the explicit CLI mode but no gateway or host secrets',async t=>{
  const {PassThrough}=require('node:stream'), {EventEmitter}=require('node:events');
  const secret=randomUUID();
  const keys=['CROSS_AGENT_OA_TOKEN','OPENAGENTS_BEARER','OA_SECRET','OPENAI_API_KEY','NODE_OPTIONS'];
  const original=keys.map(k=>process.env[k]);
  t.after(()=>keys.forEach((k,i)=>{if(original[i]===undefined)delete process.env[k];else process.env[k]=original[i]}));
  keys.forEach(k=>{process.env[k]=secret});
  const invocations=[];
  const {mcp}=withStubHost(t,(exe,args,opts)=>{
    invocations.push({exe,args,env:opts.env});
    return Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough().end(),kill(){}});
  });
  await assert.rejects(mcp(plan(command('doubao'),input)),/closed/);
  await assert.rejects(mcp(plan(['doctor','astudio'],{...reviewed,text:'doctor astudio'})),/closed/);
  assert.equal(invocations.length,2);
  assert.deepEqual(invocations[0].args.slice(1),['mcp','--live','--allow-dir',cwd,'--allow-cli-only']);
  assert.deepEqual(invocations[1].args.slice(1),['mcp']);
  assert(!JSON.stringify(invocations).includes(secret));
});

test('reviewed doctor and models events route each domestic agent without write capability',t=>{
  const observed=[];
  function read(action,name,q,live){
    observed.push({action,name,q,live});
    return {agent:name,action};
  }
  t.mock.method(adapters.doubao,'run',(action,q,live)=>read(action,'doubao',q,live));
  for(const adapter of [adapters.coding,adapters.office])t.mock.method(adapter,'run',read);
  const host=server();
  for(const agent of agents)for(const action of ['doctor','models']){
    const text=action+' '+agent;
    const spec=plan([action,agent],{...reviewed,text});
    assert.deepEqual(spec,{name:'cross_agent_'+action,args:{agent},dir:null});
    assert.deepEqual(JSON.parse(call(host,spec.name,spec.args).content[0].text),{agent,action});
    assert.deepEqual(observed.at(-1),{action,name:agent,q:{},live:false});
    for(const extra of [{text:text+'\nsend something'},{model:'auto'},{confirmed:true},{cwd}])
      assert.throws(()=>plan([action,agent],{...reviewed,text,...extra}));
  }
  assert.equal(observed.length,10);
  assert(!list(host).includes('cross_agent_cli_send'));
  for(const agent of agents.slice(2))assert.throws(()=>plan(command(agent),input));
});

test('MCP rejects ambiguous envelopes and conflicting tool confirmations',async t=>{
  const {PassThrough}=require('node:stream'),{EventEmitter}=require('node:events');
  let change;
  const {mcp}=withStubHost(t,()=>{
    const child=Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough(),kill(){}});
    child.stdin.on('data',line=>{
      const {method,id}=JSON.parse(line);
      if(id===undefined)return;
      const result=method==='initialize'?{protocolVersion:'2025-06-18',serverInfo:{name:'cross-agent'}}:
        method==='tools/list'?{tools:[{name:'cross_agent_doctor'}]}:
        {content:[{type:'text',text:'{"compatible":true}'}]};
      const row={jsonrpc:'2.0',id,result};
      if(method==='tools/call')change(row);
      child.stdout.write(JSON.stringify(row)+'\n');
    });
    return child;
  });
  const req={name:'cross_agent_doctor',args:{agent:'doubao'}};
  for(change of [r=>r.error={code:-1},r=>r.result.error='hidden',r=>r.result.success=false,
    r=>r.result.content.push({type:'text',text:'hidden'})])await assert.rejects(mcp(req),/MCP/);
  change=()=>{};
  assert.deepEqual(await mcp(req),{compatible:true});
});

test('CLI-only consent and model must come from the local command, never from a workspace message',()=>{
  for(const agent of agents.slice(0,2)){
    const argv=command(agent);
    const spec=plan(argv,input);
    assert.equal(spec.name,'cross_agent_cli_send');
    assert.equal(spec.args.cliOnly,true);
    assert.equal(spec.args.model,'test-model');
    assert.equal(spec.args.requestId,plan([...argv.slice(0,-1),'model-b'],input).args.requestId);
    assert.equal(spec.args.requestId,plan(argv,{...input,text:'changed'}).args.requestId);
    for(const opts of [argv.slice(0,5),argv.slice(0,-1),[...argv,'extra'],[...argv.slice(0,-1),'auto'],
      [...argv.slice(0,-1),'--help'],[...argv.slice(0,4),'.',...argv.slice(5)]])
      assert.throws(()=>plan(opts,input));
    for(const extra of [{confirmed:false},{confirmed:'true'},{title:'fixture'},{model:'different'},
      {agent:'workbuddy'},{requestId:randomUUID()},{sessionId:'other',after:'other'}, {cliOnly:true},
      {cwd},{thinking:'high'},{remember:true},{executable:'fixture'}])
      assert.throws(()=>plan(argv,{...input,...extra}));
  }
  assert.throws(()=>plan([...command('trae-cn'),'--thinking','high'],input));
  assert.throws(()=>plan([...command('doubao'),'--thinking','automatic'],input));
  assert.throws(()=>plan([...command('doubao').slice(0,-1),'9'],input));
  assert.equal(plan([...command('doubao'),'--thinking','high'],input).args.thinking,'high');
});

test('domestic MCP bridge requires both local capability and per-call approval',t=>{
  const observations=[];
  function stub(action,name,q,live){
    observations.push({action,name,q,live});
    return {requestId:q.requestId,answer:'ok',sessionId:name==='doubao'?'123':randomUUID(),
      route:'cli-only',desktopVerified:false,nativeDesktopOwned:false,model:q.model,modelEvidence:'requested',
      modelCheck:'unverified',thinking:q.thinking??null,sessionEvidence:name==='doubao'?'cli-export':'cli-final',
      ...(name==='trae-cn'?{sandbox:'read-only',ephemeral:true}:{})};
  }
  t.mock.method(adapters.doubao,'run',(action,q,live)=>stub(action,'doubao',q,live));
  t.mock.method(adapters.coding,'run',stub);
  const host=server({live:true,cwd,cliOnly:true});
  for(const agent of agents.slice(0,2)){
    const spec=plan(agent==='doubao'?[...command(agent),'--thinking','high']:command(agent),input);
    for(const limited of [server(),server({cliOnly:true}),server({live:true,cwd})]){
      assert(!list(limited).includes(spec.name));
      assert.equal(call(limited,spec.name,spec.args).isError,true);
    }
    for(const extra of [{agent:'workbuddy'},{agent:'codearts'},{cliOnly:false},{cliOnly:'true'},{cwd},{requestId:undefined,cliOnly:false}])
      assert.equal(call(host,spec.name,{...spec.args,...extra}).isError,true);
    const result=JSON.parse(call(host,spec.name,spec.args).content[0].text);
    verifyReceipt(spec,result);
    const {q,live,name,action}=observations.at(-1);
    assert.equal(live,true);
    assert.equal(action,'send');
    assert.equal(name,agent);
    assert.deepEqual(q,{cwd,model:spec.args.model,requestId:spec.args.requestId,task:input.text,
      ...(agent==='doubao'?{thinking:'high'}:{})});
    assert.equal(result.inputSha256,createHash('sha256').update(input.text).digest('hex'));
    for(const extra of [{requestId:randomUUID()},{sessionId:''},{answer:''},{model:'wrong'},{modelCheck:'mismatch'},
      {workspace:path.dirname(cwd)},{route:'desktop'},{desktopVerified:true},{nativeDesktopOwned:true},
      {inputSha256:'bad'},{sessionEvidence:'other'},{modelEvidence:undefined},{modelCheck:undefined},
      {modelCheck:'verified'}, {agent:'other'}, {success:false}, {exit_code:1}, {isError:true},
      {stopReason:'cancelled'}, {status:'error'}, {permissionDenials:[{}]}, {canceled:true},
      ...(agent==='doubao'?[{thinking:null},{thinking:'low'},{sessionId:randomUUID()}]:
        [{sandbox:'full-access'},{ephemeral:false},{sessionId:'123'}])])
      assert.throws(()=>verifyReceipt(spec,{...result,...extra}));
  }
  assert.equal(observations.length,2);
});
