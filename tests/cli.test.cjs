const test=require('node:test'),assert=require('node:assert/strict');
const {execute,server}=require('../packages/cli/index.cjs');
let nextId=0;
const rpc=(handle,method,params={})=>handle({id:++nextId,jsonrpc:'2.0',method,params});
test('MCP rejects invalid, mixed and reused envelopes before invoking a connector',t=>{
  const adapter=require('../packages/cli/doubao.cjs');
  const stub=t.mock.method(adapter,'run',()=>({fixture:true}));
  const handle=server({live:true,cwd:__dirname,cliOnly:true});
  const call=(id,extra={},changes={})=>handle({id,jsonrpc:'2.0',method:'tools/call',params:{
    name:'cross_agent_cli_send',arguments:{agent:'doubao',cliOnly:true,task:'fixture',model:'demo',
      requestId:require('node:crypto').randomUUID(),...changes}},...extra});
  for(const id of [null,{},[],true,1.2,Number.MAX_SAFE_INTEGER+1])assert.equal(call(id).error.code,-32600);
  for(const field of ['result','error'])assert.equal(call(field,{[field]:{}}).error.code,-32600);
  assert.equal(call(1,{}, {task:123}).result.isError,true);
  assert.equal(stub.mock.callCount(),0);
  assert(call('1').result.content);
  assert.equal(call('1').error.code,-32600);
  assert.equal(call(1).error.code,-32600);
  assert.equal(stub.mock.callCount(),1);
});
test('MCP defaults to read-only and refuses directory overrides',()=>{
  const doc=server();
  assert.equal(rpc(doc,'initialize').result.protocolVersion,'2025-06-18');
  assert.deepEqual(rpc(doc,'tools/list').result.tools.map(t=>t.name),['cross_agent_doctor','cross_agent_models','cross_agent_discover']);
  assert.ok(rpc(doc,'tools/call',{name:'cross_agent_send',arguments:{}}).result.isError);
  const live=server({live:true,cwd:__dirname});
  assert.equal(rpc(live,'tools/list').result.tools.length,7);
  assert.ok(rpc(live,'tools/call',{name:'cross_agent_send',arguments:{agent:'workbuddy',cwd:'other'}}).result.isError);
  assert.throws(()=>server({live:true}),/allow-dir/);
  assert.equal(doc({jsonrpc:'2.0',method:'notifications/initialized'}),undefined);
});
test('No implicit dispatch, unknown actions or arbitrary packages',()=>{
  for(const agent of ['workbuddy','raccoon']){
    assert.throws(()=>execute('send',agent,{task:'test'}),/live/);
    assert.throws(()=>execute('install',agent),/Unknown/);
    assert.throws(()=>execute('resolve',agent,{cwd:'relative'}));
    assert.throws(()=>execute('resolve',agent,{options:'unexpected'}));
  }
  assert.throws(()=>execute('doctor','../unknown'),/Choose/);
});
test('MCP rechecks the working directory after a desktop wake',t=>{
  const fs=require('node:fs'),cp=require('node:child_process'),path=require('node:path');
  const tmp=fs.mkdtempDisposableSync(path.join(require('node:os').tmpdir(),'ca-startup-'));
  t.after(()=>tmp.remove());
  const cwd=path.join(fs.realpathSync.native(tmp.path),'work');
  fs.mkdirSync(cwd);
  const handle=server({live:true,cwd});
  const send=t.mock.method(require('../packages/raccoon/index.cjs'),'run',()=>({fixture:true}));
  t.mock.method(cp,'spawnSync',()=>{
    fs.renameSync(cwd,path.join(tmp.path,'previous'));fs.mkdirSync(cwd);
    return {status:0,stdout:'{}'};
  });
  const r=rpc(handle,'tools/call',{name:'cross_agent_send',arguments:{agent:'raccoon',title:'test',
    task:'fixture',requestId:require('node:crypto').randomUUID()}});
  assert.equal(r.result.isError,true);
  assert.equal(send.mock.callCount(),0);
});
test('Extension rejects foreign workspace, stale or invalid commands without invoking send',async()=>{
  const {perform}=require('../packages/workbuddy/workbuddy-extension/service.cjs');
  const crypto=require('node:crypto');
  const req={op:'send',nonce:crypto.randomUUID(),sid:crypto.randomUUID(),requestId:crypto.randomUUID().replaceAll('-',''),
    until:Date.now()+20000,cwd:'X:\\demo',spaceId:crypto.randomUUID(),model:'deepseek-v4.1-flash',task:'fixture'};
  let calls=0;
  const info={id:req.sid,kind:'task',conversationOrigin:'local',transport:'local',state:'idle',space:{cwd:req.cwd,spaceId:req.spaceId}};
  const mock={models:{list:async()=>({items:[{id:req.model}]})},conversations:{get:async()=>({info}),sendPrompt:async()=>{calls++}}};
  for(const change of [{until:0},{op:'delete'},{model:'auto'},{cwd:'X:\\other'},{spaceId:null}])
    await assert.rejects(perform(mock,{...req,...change}));
  assert.equal(calls,0);
  await perform(mock,req);assert.equal(calls,1);
});
test('MCP discovery accepts omitted arguments and refuses unknown fields',t=>{
  const mod=require('../packages/cli/discovery.cjs');
  t.mock.method(mod,'discover',()=>({products:[]}));
  const call=params=>rpc(server(),'tools/call',{name:'cross_agent_discover',...params}).result;
  assert.deepEqual(JSON.parse(call({}).content[0].text),{products:[]});
  assert.equal(call({arguments:{command:'foreign'}}).isError,true);
});
test('directory drift and invalid checkpoints stop before waking the client',t=>{
  const fs=require('node:fs'),cp=require('node:child_process');
  const handle=server({live:true,cwd:__dirname});
  const wake=t.mock.method(cp,'spawnSync',()=>{throw Error('Unexpected wake')});
  t.mock.method(fs.realpathSync,'native',()=>require('node:path').dirname(__dirname));
  const args={requestId:require('node:crypto').randomUUID(),task:'fixture',title:'test'};
  assert.equal(rpc(handle,'tools/call',{name:'cross_agent_send',arguments:{agent:'workbuddy',...args}}).result.isError,true);
  assert.throws(()=>execute('send','workbuddy',{...args,project:'--foreign'},true));
  assert.equal(wake.mock.callCount(),0);
});
test('child processes do not receive connector credentials',t=>{
  const k='CROSS_AGENT_OA_TOKEN',previous=process.env[k];
  process.env[k]='fixture';
  t.after(()=>{if(previous===undefined)delete process.env[k];else process.env[k]=previous});
  for(const env of [require('../packages/cli/desktop.cjs').environment,require('../packages/raccoon/environment.cjs'),require('../packages/workbuddy/environment.cjs')])
    assert.equal(env()[k],undefined);
});
test('the assembled agent CLI has no OpenAgents server or installer and needs no platform SDK',t=>{
  const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process');
  const tmp=fs.mkdtempDisposableSync(path.join(require('node:os').tmpdir(),'cross-standalone-'));
  t.after(()=>tmp.remove());
  require('../scripts/pack.cjs').assemble(path.join(__dirname,'..'),tmp.path);
  const files=fs.readdirSync(tmp.path,{recursive:true}).map(x=>x.replaceAll('\\','/'));
  assert.ok(!files.some(f=>/server\.py|chat-(setup|host)|\.cmd$|bootstrap|workspace-client\.js|\.exe$/.test(f)));
  for(const f of ['adapters/raccoon/index.cjs','adapters/workbuddy/index.cjs','openagents/connect.cjs','AGENTS.md'])
    assert.ok(files.includes(f));
  const cli=path.join(tmp.path,'index.cjs');
  const run=(args)=>cp.spawnSync(process.execPath,[cli,...args],{cwd:tmp.path,windowsHide:true,env:{...process.env,CROSS_AGENT_OA_TOKEN:'',CROSS_AGENT_OA_BEARER:''},encoding:'utf8'});
  assert.match(run(['guide']).stdout,/discover/);
  assert.notEqual(run(['openagents','check']).status,0);
  assert.notEqual(run(['send','doubao','--live']).status,0);
  assert.notEqual(run(['send','doubao','--cli-only']).status,0);
});
test('progress is read-only, bound to the expected turn and omits business data',t=>{
  const fs=require('node:fs'),cp=require('node:child_process');
  const moduleId=require.resolve('../packages/raccoon/index.cjs');
  delete require.cache[moduleId];t.after(()=>{delete require.cache[moduleId]});
  const cwd=fs.realpathSync.native(__dirname);
  const sessionId=require('node:crypto').randomUUID(),runId=require('node:crypto').randomUUID();
  const row={sessionId,runId,status:'running',partial:'private',workspace:cwd,model:'sample',tools:['private'],
    updated:{note:'private'},progress:{total:4,owner:'alive',lastTool:{path:'private',kind:'read'}},desktopReplayPaused:true,desktopWorkspaceEvidence:'selected-workspace'};
  t.mock.method(cp,'spawnSync',(_bin,args)=>{
    assert.ok(args.includes('--progress')&&args.includes('--cwd')&&args.includes(cwd));
    return {status:0,stdout:JSON.stringify(row)};
  });
  const check=()=>execute('progress','raccoon',{cwd,sessionId,after:runId});
  assert.equal(check().desktopReplayPaused,true);
  assert.doesNotMatch(JSON.stringify(check()),/private|workspace":/);
  const rpcResult=rpc(server({live:true,cwd}),'tools/call',{name:'cross_agent_progress',arguments:{agent:'raccoon',sessionId}});
  assert.equal(JSON.parse(rpcResult.result.content[0].text).progress.total,4);
  row.runId='another';assert.throws(check,/Unexpected session/);

});
test('a pending request resolves its own turn and cannot select a different one',t=>{
  const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),cp=require('node:child_process');
  const tmp=fs.mkdtempDisposableSync(path.join(os.tmpdir(),'progress-receipt-'));
  t.after(()=>tmp.remove());
  const id=require('node:crypto').randomUUID;
  const requestId=id(),sessionId=id(),runId=id();
  const root=fs.realpathSync.native(tmp.path);
  const folder=path.join(root,'AppData','Local','Cross-Agent','oss-raccoon','receipts');
  fs.mkdirSync(folder,{recursive:true});
  const file=path.join(folder,requestId+'.json');
  fs.writeFileSync(file,JSON.stringify({status:'reserved'}));
  t.mock.method(os,'homedir',()=>root);
  const key=require.resolve('../packages/raccoon/index.cjs');
  delete require.cache[key];t.after(()=>{delete require.cache[key]});
  t.mock.method(cp,'spawnSync',(_exe,args)=>{
    assert.equal(args[1],'--progress');
    assert.equal(args[2],sessionId);
    return {status:0,stdout:JSON.stringify({sessionId,runId,status:'running',progress:{total:3}})};
  });
  const query={cwd:root,requestId};
  assert.throws(()=>execute('progress','raccoon',query));
  fs.writeFileSync(file+'.turn',JSON.stringify({sessionId,runId}));
  assert.equal(execute('progress','raccoon',query).runId,runId);
  assert.throws(()=>execute('progress','raccoon',{...query,sessionId:id()}));
  fs.writeFileSync(file,JSON.stringify({sessionId,runId:id()}));
  assert.throws(()=>execute('progress','raccoon',query),/Unexpected session/);
});
