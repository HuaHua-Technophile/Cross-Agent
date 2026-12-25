'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {consumer, plan, verify, verifyReceipt, mcp} = require('./consumer.cjs');
const reviewed = {workspaceId:'alpha', thread:'review', eventId:'first', sender:'alice', text:'doctor raccoon'};
const env = {CROSS_AGENT_OA_WORKSPACE:'alpha'};
const history = {workspaceId:'alpha', thread:'review',
  messages:[{id:'first', sender:'alice', text:reviewed.text}]};
const live = ['send', 'raccoon', '--live', '--allow-dir', __dirname];
const task = {...reviewed, text:'Example only', confirmed:true, title:'Test'};

test('public MCP process exposes only the read-only tools by default', async () => {
  assert.deepEqual(await mcp({}), ['cross_agent_doctor','cross_agent_models','cross_agent_discover']);
  await assert.rejects(mcp({name:'cross_agent_send', args:{}}), /Unavailable/);
});

test('a reviewed workspace event reaches the public doctor via real stdio MCP', async t => {
  const {randomUUID} = require('node:crypto');
  const workspaceId = randomUUID(), thread = 'channel-ca-' + randomUUID();
  const input = {...reviewed, workspaceId, thread, eventId:randomUUID()};
  const options = {CROSS_AGENT_OA_URL:'http://127.0.0.1', CROSS_AGENT_OA_WORKSPACE:workspaceId,
    CROSS_AGENT_OA_BEARER:randomUUID()};
  const event = {type:'workspace.message.posted', id:input.eventId, source:input.sender,
    target:'channel/' + thread, timestamp:Date.now(), payload:{content:input.text}};
  t.mock.method(globalThis,'fetch',async (url,opts) => {
    assert.equal(opts.method, 'GET');
    const data = url.endsWith('/me') ? {authenticated:true,email:'alice@example.invalid',effectiveRole:'member'} :
      url.endsWith('/channels/' + thread) ? {workspaceId,name:thread,status:'active'} : {events:[event]};
    return Response.json({code:0,data});
  });
  const receipt = await consumer(['doctor','raccoon'],input,options);
  assert.equal(receipt.eventId,input.eventId);
  assert.equal(receipt.tool,'cross_agent_doctor');
  assert.equal(typeof receipt.result.compatible,'boolean');
  assert.ok(!JSON.stringify(receipt).includes(options.CROSS_AGENT_OA_BEARER));
  await assert.rejects(consumer(['doctor','raccoon'],{...input,sender:'other'},options), /No dispatch/);
});

test('read-only events require the same local command and exact message', () => {
  const argv = ['doctor','raccoon'];
  assert.deepEqual(plan(argv, reviewed), {name:'cross_agent_doctor',args:{agent:'raccoon'},dir:null});
  assert.throws(() => plan(argv, {...reviewed,text:'doctor raccoon\nsend workbuddy'}));
  assert.throws(() => plan(['doctor','workbuddy'], reviewed));
  assert.throws(() => plan([...argv, '--live'], reviewed));
});

test('only local approval fields can shape the live call and retries retain the request ID', () => {
  const {args} = plan(live, task);
  assert.match(args.requestId, /^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.equal(args.requestId, plan(live, {...task, title:'Changed'}).args.requestId);
  assert.notEqual(args.requestId, plan(live, {...task,eventId:'second'}).args.requestId);
  assert.equal(args.task, task.text);
  for (const change of [{confirmed:'true'}, {title:''}, {sessionId:'x'}, {requestId:'override'},
    {model:'override'}, {cwd:__dirname}, {remember:true}]) {
    assert.throws(() => plan(live, {...task,...change}));
  }
  assert.throws(() => plan(['send','raccoon'], task));
  assert.throws(() => plan([...live.slice(0,-1), '.'], task));
  const continuation = {...task,sessionId:'session',after:'run'};
  assert.throws(() => plan(live, continuation));
  delete continuation.title;
  assert.equal(plan(live, continuation).args.after,'run');
});

test('match the exact workspace, thread, event, sender and text across pages', async () => {
  const read = async ({after}) => after === 'page2' ? history : {...history,messages:[],next:'page2'};
  await verify(reviewed, env, read);
  for (const key of Object.keys(reviewed)) {
    await assert.rejects(verify({...reviewed,[key]:'other'},env,read));
  }
  await assert.rejects(verify(reviewed,env,async () => ({...history,workspaceId:'other'})));
  await assert.rejects(verify(reviewed,env,async () => ({...history,messages:[],next:'same'})));
});

test('reject mismatched native receipts, workspaces and stale continuation turns', () => {
  for (const agent of ['workbuddy', 'raccoon']) {
    const call = plan(['send',agent,...live.slice(2)], {...reviewed,confirmed:true,sessionId:'session',after:'old'});
    const receipt = {requestId:call.args.requestId, sessionId:'session', runId:'new', modelCheck:'verified',
      model:'test', answer:'completed', workspace:call.dir};
    verifyReceipt(call,receipt);
    for (const change of [{requestId:'other'}, {runtimeSettingsCheck:'mismatch'}, {modelCheck:'unverified'},
      {workspace:'other'}, {answer:' '}, {sessionId:'other'}, {runId:'old'}]) {
      assert.throws(() => verifyReceipt(call,{...receipt,...change}));
    }
  }
});
