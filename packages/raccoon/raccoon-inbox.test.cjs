'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict');
const os = require('node:os'),
  fs = require('node:fs'),
  path = require('node:path');
const { spawnSync } = require('node:child_process');
const { offer, claim, handle } = require('./raccoon-inbox.cjs');
function sandbox(t) {
  const dir = fs.mkdtempDisposableSync(path.join(os.tmpdir(), 'ca-inbox-'));
  t.after(() => dir.remove());
  t.mock.method(os, 'tmpdir', () => dir.path);
  return dir.path;
}
function message(code) {
  return {
    jsonrpc: '2.0',
    id: 41,
    method: 'tools/call',
    params: { name: 'cross_agent_claim', arguments: { code } },
  };
}
test('MCP offers are one-use, encrypted at rest, and preserve exact input', (t) => {
  const root = sandbox(t);
  const text = '  demo content\nincluding new lines\n';
  const { code } = offer(text);
  const folder = path.join(root, 'cross-agent-raccoon-inbox');
  const [file] = fs.readdirSync(folder);
  assert(!fs.readFileSync(path.join(folder, file)).includes('demo content'));
  assert(!file.includes(code));
  const request = message(code);
  assert.equal(handle({ ...request, id: null }), undefined);
  assert.equal(handle({ ...request, method: 'tools/list' }).result.tools[0].name, 'cross_agent_claim');
  assert.equal(handle(message('../arbitrary')).result.isError, true);
  assert.equal(
    handle({ ...request, params: { ...request.params, arguments: { code, cmd: 'bad' } } }).result.isError,
    true,
  );
  assert.equal(handle(request).result.content[0].text, text);
  assert.equal(handle(request).result.isError, true);
  assert.deepEqual(fs.readdirSync(folder), []);
});
test('expired, tampered and revoked offers fail closed', (t) => {
  const root = sandbox(t),
    when = Date.now();
  const a = offer('first'),
    b = offer('second');
  claim(b.code, true);
  assert.throws(() => claim(b.code));
  t.mock.method(Date, 'now', () => when + 601000);
  assert.throws(() => claim(a.code));
  const c = offer('third'),
    folder = path.join(root, 'cross-agent-raccoon-inbox');
  fs.appendFileSync(path.join(folder, fs.readdirSync(folder)[0]), 'x');
  assert.throws(() => claim(c.code));
  assert.throws(() => offer(' '));
});
test('stdio uses tool calls only and never returns tasks during discovery', (t) => {
  const dir = sandbox(t);
  const server = require.resolve('./raccoon-inbox.cjs');
  const { code } = offer('hello fixture');
  const request = message(code);
  const frames = [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } },
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    { jsonrpc: '2.0', id: 2, method: 'tools/list' },
    request,
    { ...request, id: 42 },
  ];
  const r = spawnSync(process.execPath, [server, 'serve'], {
    env: { ...process.env, TEMP: dir, TMP: dir, TMPDIR: dir },
    windowsHide: true,
    encoding: 'utf8',
    timeout: 5000,
    input: frames.map((m) => JSON.stringify(m)).join('\n') + '\n',
  });
  assert.equal(r.status, 0);
  const replies = r.stdout
    .trim()
    .split('\n')
    .map((x) => JSON.parse(x));
  assert.equal(replies.length, 4);
  assert(!JSON.stringify(replies.slice(0, 2)).includes('hello fixture'));
  assert.equal(replies[2].result.content[0].text, 'hello fixture');
  assert.equal(replies[3].result.isError, true);
});
test('mobile run_id correlates different user and assistant turn IDs and ignores change sets', (t) => {
  const { DatabaseSync } = require('node:sqlite');
  const { mobileHistory } = require('./raccoon-inbox.cjs');
  const { idle } = require('./raccoon-idle.cjs');
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`create table sessions(id,available,payload_json,chat_type);
   create table messages(session_id,active,seq,role,payload_json,run_id,turn_id);
   create table assistant_stage_checkpoints(id);
   insert into sessions values(1,1,'{"source":"mobile","modelSelection":{"model":"test"}}','agent')`);
  const code = require('node:crypto').randomBytes(16).toString('base64url');
  const add = (seq, role, type, content, status = 'done', run = 'run') =>
    db
      .prepare('insert into messages values(1,1,?,?,?,?,?)')
      .run(
        seq,
        role,
        JSON.stringify({ source: 'mobile', type, content, status, runId: run }),
        run,
        role + seq,
      );
  add(1, 'user', 'text', 'claim ' + code);
  assert.equal(idle(db), false);
  add(2, 'assistant', 'generate', '', 'streaming');
  assert.equal(mobileHistory(db, code).historyStatus, 'streaming');
  add(3, 'assistant', 'change_set', {}, 'done', null);
  assert.equal(idle(db), false);
  db.exec(
    `update messages set payload_json=json_set(payload_json,'$.status','done','$.content','answer') where seq=2`,
  );
  assert.equal(idle(db), true);
  assert.deepEqual(mobileHistory(db, code), {
    source: 'mobile-history',
    desktopId: 1,
    runId: 'run',
    sessionModel: 'test',
    historyStatus: 'done',
    chars: 6,
  });
  for (const field of ['replyPending','persistencePending','completionUnverified']) {
    db.prepare("update messages set payload_json=json_set(payload_json,?,1) where seq=2").run('$.'+field);
    assert.equal(idle(db),false);
    db.prepare("update messages set payload_json=json_remove(payload_json,?) where seq=2").run('$.'+field);
  }
  add(4, 'user', 'text', 'repeat ' + code, 'done', 'next');
  assert.throws(() => mobileHistory(db, code));
  assert.equal(idle(db), false);
});
test('progress is optional and never replaces the task', (t) => {
  sandbox(t);
  const text = 'fixture task';
  const { code, trigger } = offer(text, true);
  assert(trigger.includes(code));
  assert(!trigger.includes(text));
  assert(claim(code).endsWith('\n\n' + text));
});
