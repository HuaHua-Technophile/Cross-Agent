'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {randomUUID} = require('node:crypto');
const {workspace} = require('./workspace.cjs');
const {check} = require('./workspace-live.cjs');

const workspaceId = randomUUID(), requestId = randomUUID(), thread = 'channel-ca-'+requestId;
const env = {CROSS_AGENT_OA_URL:'http://127.0.0.1:18000',CROSS_AGENT_OA_WORKSPACE:workspaceId,
  CROSS_AGENT_OA_BEARER:randomUUID()};
const first = {action:'post',title:'Review',text:'Approved message',requestId};
const reply = {action:'reply',thread,text:'Review complete',requestId:randomUUID()};
const read = {action:'history',thread};
const me = {authenticated:true,email:'member@example.invalid',effectiveRole:'member'};
const ch = {workspaceId,name:thread,status:'active'};
const event = {id:randomUUID(),type:'workspace.message.posted',source:'human:'+me.email,
  target:'channel/'+thread,timestamp:Date.now(),payload:{message_type:'chat',content:'hello'}};

function mock(t, handler) {
  const calls = [];
  t.mock.method(globalThis,'fetch',async (url,options)=>{
    const req = {url:new URL(url),options,body:options.body && JSON.parse(options.body)};
    calls.push(req);
    const data = handler(req);
    return data instanceof Response ? data : Response.json({code:0,data});
  });
  return calls;
}

test('only accept local policy, HTTPS or explicit loopback, exact actions and identifiers', async t=>{
  const calls = mock(t,()=>me);
  for (const url of ['http://example.com','http://127.0.0.1@example.com','https://example.com/?token=x',
    'https://user@example.com','file:///tmp','http://127.0.0.1:8000/v1']) {
    await assert.rejects(workspace(read,{...env,CROSS_AGENT_OA_URL:url}),/loopback/);
  }
  for (const change of [{thread:'../secret'},{after:'bad'},{token:'extra'},{action:'constructor'},{url:'remote'}])
    await assert.rejects(workspace({...read,...change},env),/Invalid/);
  await assert.rejects(workspace({...reply,text:' '.repeat(5)},env));
  await assert.rejects(workspace({...first,text:'x'.repeat(12001)},env));
  await assert.rejects(workspace(read,{...env,CROSS_AGENT_OA_TOKEN:randomUUID()}));
  await assert.rejects(workspace(read,{...env,CROSS_AGENT_OA_BEARER:''}));
  assert.equal(calls.length,0);
});

test('create a workspace-visible thread, send an inert artifact, expose only identifiers', async t=>{
  let created = false;
  const calls = mock(t,({body,url})=>{
    if (url.pathname.endsWith('/me')) return me;
    if (!body) return created ? ch : new Response(null,{status:404});
    if (body.type === 'network.channel.create') {
      created = true;
      return {source:event.source,metadata:{channel_name:thread,visibility:'public'}};
    }
    return {...body,id:event.id};
  });
  assert.deepEqual(await workspace(first,env),{workspaceId,thread,messageId:event.id});
  await assert.rejects(workspace(first,env),/already exists/);
  for (const {url,options} of calls) {
    assert.equal(url.origin,env.CROSS_AGENT_OA_URL);
    assert.equal(options.redirect,'error');
    assert.equal(options.headers.Authorization,'Bearer '+env.CROSS_AGENT_OA_BEARER);
  }
  const writes = calls.filter(r=>r.body);
  assert.equal(writes.length,2);
  assert.equal(writes[0].body.payload.name,thread);
  assert.deepEqual(writes[0].body.payload.participants,[]);
  assert.equal(writes[1].body.idempotency_key,requestId);
  assert.equal(writes[1].body.payload.message_type,'artifact');
  assert.deepEqual(writes[1].body.metadata.target_agents,['__no_response__']);
  assert.ok(!JSON.stringify(writes.map(r=>r.body)).includes(env.CROSS_AGENT_OA_BEARER));
});

test('require the right workspace, sender, type, text and no-response routing on reply', async t=>{
  let change = {};
  const calls = mock(t,({body,url})=>url.pathname.endsWith('/me') ? {tokenAccess:true,effectiveRole:'owner'} :
    body ? {...body,id:event.id,...change} : ch);
  const machine = {...env,CROSS_AGENT_OA_BEARER:undefined,CROSS_AGENT_OA_TOKEN:randomUUID()};
  assert.equal((await workspace(reply,machine)).messageId,event.id);
  assert.equal(calls[0].options.headers['X-Workspace-Token'],machine.CROSS_AGENT_OA_TOKEN);
  assert.equal(calls.at(-1).body.source,'openagents:cross-agent');
  for (change of [{source:event.source},{target:'other'},{metadata:{target_agents:['other']}},
    {payload:{message_type:'chat',content:reply.text}},{payload:{message_type:'artifact',content:'other'}}])
    await assert.rejects(workspace(reply,machine),/Unconfirmed/);
});

test('history paginates, omits hidden fields, rejects mismatched events and non-advancing cursors', async t=>{
  const after = randomUUID();
  const page = {events:[{...event,id:randomUUID(),metadata:{recalled:true}},
    {...event,id:randomUUID(),payload:{message_type:'thinking',content:'not a message'}},event],
    has_more:true,newest_id:event.id};
  const calls = mock(t,({url})=>url.pathname.endsWith('/me') ? me :
    url.pathname.endsWith('/events') ? page : ch);
  assert.deepEqual(await workspace({...read,after},env),{workspaceId,thread,next:event.id,
    messages:[{id:event.id,sender:event.source,timestamp:event.timestamp,text:'hello'}]});
  assert.equal(calls.at(-1).url.searchParams.get('after'),after);
  await assert.rejects(workspace({...read,after:event.id},env),/cursor/);
  page.events = [{...event,target:'channel/other'}];
  await assert.rejects(workspace(read,env),/event/);
});

test('reject identity errors, viewer writes, inaccessible or inactive channels and raw server errors', async t=>{
  let identity = me, channel = ch;
  const calls = mock(t,({url})=>url.pathname.endsWith('/me') ? identity : channel);
  for (identity of [{...me,authenticated:false},{...me,effectiveRole:null},{...me,effectiveRole:'viewer'}])
    await assert.rejects(workspace(reply,env),/identity|access/);
  identity = me;
  for (channel of [{...ch,name:'wrong'},{...ch,workspaceId:randomUUID()},{...ch,status:'deleted'}])
    await assert.rejects(workspace(reply,env),/inactive/);
  channel = new Response(env.CROSS_AGENT_OA_BEARER,{status:403});
  await assert.rejects(workspace(read,env),{message:'OpenAgents HTTP 403'});
  assert.ok(calls.every(c=>!c.body));
});

test('live test rejects shared credentials before posting', async t=>{
  const calls = mock(t,()=>me);
  await assert.rejects(check({...env,CROSS_AGENT_OA_MEMBER_BEARER:randomUUID(),
    CROSS_AGENT_OA_OUTSIDER_BEARER:randomUUID()}),/distinct/);
  assert.ok(calls.every(c=>!c.body));
});
test('reject contradictory caller identities and explicit foreign workspace IDs',async t=>{
  const machine={...env,CROSS_AGENT_OA_TOKEN:randomUUID(),CROSS_AGENT_OA_BEARER:undefined};
  let identity=me,page={events:[event]};
  const calls=mock(t,({url})=>url.pathname.endsWith('/me')?identity:url.pathname.endsWith('/events')?page:ch);
  for(const change of [{role:'viewer'},{tokenAccess:true},{workspace_id:randomUUID()}]){
    identity={...me,...change};
    await assert.rejects(workspace(reply,env),/identity/);
  }
  for(const change of [{email:'other@example.invalid'},{role:'guest'},{authenticated:true},{networkId:randomUUID()}]){
    identity={tokenAccess:true,effectiveRole:'owner',...change};
    await assert.rejects(workspace(reply,machine),/identity/);
  }
  assert(calls.every(c=>!c.body));
  identity=me;
  for(page of [{events:[event,{...event,metadata:{recalled:true}}]}, {events:[event],has_more:'false'},
    {events:[{...event,payload:{...event.payload,sender_email:'other@example.invalid'}}]},
    {events:[{...event,network_id:randomUUID()}]},{events:[event],workspaceId:randomUUID()}]){
    await assert.rejects(workspace(read,env),/event/);
  }
});
test('explicit OpenAgents failures override success envelopes',async t=>{
  let change;
  mock(t,()=>Response.json({code:0,data:me,...change}));
  for(change of [{error:'failure'}, {success:false}, {data:{...me,error:'failure'}}]){
    await assert.rejects(workspace(read,env),/Invalid OpenAgents response/);
  }
});
test('retry a stale read socket once, never replay a write', async t=>{
  let reads=0, writes=0;
  const stale=()=>new Error('closed',{cause:{code:'UND_ERR_SOCKET'}});
  mock(t,({url,body})=>{
    if(body){writes++;throw stale()}
    if(url.pathname.endsWith('/me')){
      if(!reads++)throw stale();
      return me;
    }
    return ch;
  });
  await assert.rejects(workspace(reply,env),/connection failed/);
  assert.equal(reads,2);
  assert.equal(writes,1);
});
