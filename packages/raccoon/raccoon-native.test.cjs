'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const { observe, verifyPair, send, history } = require('./raccoon-native.cjs');
const { idle } = require('./raccoon-idle.cjs');
const id = randomUUID(),
  run = randomUUID(),
  after = randomUUID(),
  workspaceId = randomUUID();
const q = {
  id,
  after,
  workspaceId,
  creationRequestId: randomUUID(),
  count: 2,
  model: 'fixture',
  thinking: 'level_5',
  contextWindow: 512000,
  cwd: 'project',
  text: 'hello',
};
const selected = {
  id,
  workspace_dir: q.cwd,
  desktopCreationRequestId: q.creationRequestId,
  initialThinkingLevel: q.thinking,
  clientWorkspaceGrant: { workspaceId, kind: 'selected-workspace' },
  clientBinding: { acpSessionId: id, modelBinding: { model: q.model, contextWindow: q.contextWindow } },
};
const r = {
  role: 'assistant',
  count: 4,
  running: true,
  busy: true,
  linked: true,
  run,
  turn: run,
  status: 'running',
  persisted: 'running',
  chars: 12,
};
const final = { ...r, running: false, busy: false, status: 'complete', persisted: 'complete', chars: 60 };
test('running samples require correlated runtime, selected turn and growing text', () => {
  const state = { samples: 0 };
  assert.equal(observe(state, { ...r, count: 2, run: after }, q), false);
  assert.equal(observe({}, { ...final, turn: after }, q), false);
  assert.equal(observe({}, { ...final, unverified: true }, q), false);
  assert.throws(() => observe({ settling: Date.now() - 12000 }, { ...final, unverified: true }, q));
  assert.throws(() => observe({}, { ...r, status: 'failed' }, q));
  assert.equal(observe(state, { ...r, linked: false }, q), false);
  assert.equal(state.samples, 0);
  assert.equal(observe(state, r, q), false);
  assert.equal(observe(state, { ...r, chars: 24 }, q), false);
  assert.equal(state.samples, 2);
  assert.equal(state.incremental, true);
  assert.equal(observe(state, final, q), true);
  for (const changes of [
    { recover: true },
    { turn: id },
    { run: after },
    { status: 'interrupted' },
    { persisted: 'failed' },
    { linked: false },
    { count: 2 },
  ]) {
    assert.throws(() => observe(state, { ...final, ...changes }, q));
  }
});
test('only one selected safe session is sent through the existing controller', async () => {
  let calls = 0;
  const app = {
    selected,
    taskRecoveries: new Map(),
    recoveringTaskIds: [],
    runningSessionIds: [],
    messages: [{}, { status: 'complete', runId: after }],
    send: (text, files, opts) => {
      calls++;
      assert.equal(text, q.text);
      assert.deepEqual(files, []);
      assert.equal(opts.session, selected);
      return true;
    },
  };
  for (const changes of [
    { busy: true },
    { runningSessionIds: [id] },
    { taskRecoveries: new Map([[id, {}]]) },
    { selected: { ...selected, clientSelectedConnectorIds: ['a'] } },
    { selected: { ...selected, waitingForInput: true } },
    { loading: true },
  ]) {
    await assert.rejects(send.call({ ...app, ...changes }, q));
  }
  for (const changes of [
    { contextWindow: 1000000 },
    { id: after },
    { after: run },
    { cwd: 'other' },
    { creationRequestId: id },
  ])
    await assert.rejects(send.call(app, { ...q, ...changes }));
  assert.equal(await send.call(app, q), true);
  assert.equal(calls, 1);
});
test('history verifies actual binding, role, input, prompt and completion', () => {
  const content = {
    promptId: randomUUID(),
    status: 'complete',
    stages: [
      { type: 'think', content: 'hidden' },
      { type: 'generate', content: 'ok' },
    ],
  };
  const messages = [
    { role: 'user', turn_id: run, contents: [{ content: q.text }] },
    { role: 'assistant', turn_id: run, contents: [{ content }] },
  ];
  const store = {
    checkHandoff() {},
    checkWorkspace() {},
    connect: () => ({
      db: { exec() {}, prepare: () => ({ all: () => [{ id }] }), close() {} },
      repo: { getSession: () => selected, getMessagePage: () => ({ messages, paging: { total: 2 } }) },
    }),
  };
  assert.equal(verifyPair(history(store, q), run, q.text), 'ok');
  assert.throws(() => history(store, { ...q, workspaceId: id }));
  assert.throws(() => verifyPair(messages, run, 'different'));
  content.completionUnverified = true;
  assert.throws(() => verifyPair(messages, run, q.text));
});
test('pending messages and checkpoints block window shutdown', () => {
  const db = new DatabaseSync(':memory:');
  db.exec(`create table sessions(id,available,payload_json);
    create table messages(session_id,active,seq,role,payload_json);
    create table assistant_stage_checkpoints(id);
    insert into sessions values(1,1,'{}');
    insert into messages values(1,1,1,'user','{}');`);
  assert.equal(idle(db), false);
  db.exec(`insert into messages values(1,1,2,'assistant','{"content":{"status":"running"}}')`);
  assert.equal(idle(db), false);
  db.exec(`update messages set payload_json='{"content":{"status":"complete"}}' where seq=2`);
  assert.equal(idle(db), true);
  db.exec('insert into assistant_stage_checkpoints values(1)');
  assert.equal(idle(db), false);
  db.close();
});
test('a selected code project must retain all native workspace fields', () => {
  const {workspaceReady}=require('./raccoon-handoff.cjs');
  const dir=require('node:fs').realpathSync.native(__dirname);
  const session={...selected,workspace_dir:dir,
    clientWorkspaceGrant:{...selected.clientWorkspaceGrant,path:dir,version:1},
    clientBinding:{...selected.clientBinding,workspaceInputKind:'project_workspace',
      workspaceDir:dir,selectedWorkspaceDir:dir}};
  const entries=[{origin:'desktop',path:dir,workspace:{id:workspaceId,explicitlySelected:true}}];
  assert.equal(workspaceReady(session,entries),true);
  session.clientBinding.selectedWorkspaceDir='other';
  assert.equal(workspaceReady(session,entries),false);
});
test('a stored assistant reply cannot replace the sampled prompt', () => {
  const state={samples:0};
  observe(state,{...r,prompt:id},q);
  assert.throws(()=>observe(state,{...final,prompt:after},q));
  assert.throws(()=>verifyPair([
    {role:'user',turn_id:run,contents:[{content:q.text}]},
    {role:'assistant',turn_id:run,contents:[{content:{status:'complete',promptId:after,
      stages:[{type:'generate',content:'different'}]}}]}
  ],run,q.text,id));
});
