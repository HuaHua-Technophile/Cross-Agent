const test=require('node:test'),assert=require('node:assert/strict');
const {execute,server}=require('../packages/cli/index.cjs');
const rpc=(handle,method,params={})=>handle({id:1,jsonrpc:'2.0',method,params});
test('MCP defaults to read-only and refuses directory overrides',()=>{
  const doc=server();
  assert.equal(rpc(doc,'initialize').result.protocolVersion,'2025-06-18');
  assert.deepEqual(rpc(doc,'tools/list').result.tools.map(t=>t.name),['cross_agent_doctor','cross_agent_models']);
  assert.ok(rpc(doc,'tools/call',{name:'cross_agent_send',arguments:{}}).result.isError);
  const live=server({live:true,cwd:__dirname});
  assert.equal(rpc(live,'tools/list').result.tools.length,4);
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
