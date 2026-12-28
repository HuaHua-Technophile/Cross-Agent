'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { setImmediate: tick } = require('node:timers/promises');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const fs = require('node:fs');
const { automaticWindow, duration } = require('../packages/raccoon/raccoon-auto.cjs');
const { parseBatch, sequence, incoming } = require('../packages/raccoon/raccoon-batch.cjs');
const { create, open, draftChoice, runSession, pin } = require('../packages/raccoon/raccoon-native.cjs');
const { parse, runNative } = require('../packages/cli/raccoon-run.cjs');

const cli = ['--live', '--project', 'fixture', '--approved-auto-restart', '--batch'];
const sessionCli = [...cli.slice(0, -1), '--session'];
const item = () => ({ requestId: randomUUID(), title: 'Fixture', task: 'Compute an isolated result.' });
const conn = { pid: 8100 };
function receipt(requestId = randomUUID()) {
  const id = randomUUID();
  return {
    clientPid: conn.pid,
    clientStarted: '2026-01-01T00:00:00.000Z',
    nativeDesktopOwned: true,
    executionSource: 'desktop',
    requestId,
    runId: randomUUID(),
    desktopId: id,
    sessionId: id,
    model: 'fixture',
    thinking: 'level_5',
    contextWindow: 512000,
    modelCheck: 'verified',
    runtimeSettingsCheck: 'matched-local',
    answer: 'Private fixture answer',
  };
}

test('the monitoring budget is bounded and requires explicit native approval', () => {
  assert.equal(duration(), 7200);
  for (const seconds of [60, 601, 7200, 14400]) assert.equal(duration(String(seconds)), seconds);
  for (const invalid of ['', '0', '-1', '59', '600.5', '1e3', ' 600', '600 ', '14401', 'Infinity'])
    assert.throws(() => duration(invalid));
  for (const option of [['--batch'], ['--monitor-seconds', '7200']]) {
    assert.throws(() => parse(['--live', '--project', 'fixture', ...option]));
  }
  assert.throws(() => parse(cli.slice(1)));
  assert.throws(() => parse([...cli, '--batch']));
  assert.throws(() => parse([...cli, '--stream-text']));
});

test('one watchdog receives the chosen budget and restores only after the batch', async (t) => {
  const original = fs.existsSync;
  t.mock.method(fs, 'existsSync', (file) =>
    String(file).endsWith('ca-raccoon-window.json') ? false : original(file),
  );
  const events = [];
  const launch = (command, argv) => {
    assert.equal(command, 'python');
    assert.equal(argv[argv.indexOf('--seconds') + 1], '8400');
    assert(argv.includes('--approved-auto-restart'));
    events.push('launch');
    const child = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(),
      stdout: new PassThrough(),
      stderr: new PassThrough(),
    });
    child.stdin.once('data', (data) => {
      events.push(data.toString().trim());
      child.stdout.end('Endpoint closed. Regular client restored.\n');
      child.emit('close', 0);
    });
    setImmediate(() => child.stdout.write('Temporary window ready.\n'));
    return child;
  };
  const dispatch = () =>
    sequence([async () => receipt(), async () => receipt()], conn, (e) => events.push(e.index));
  await assert.rejects(automaticWindow(dispatch, launch, '14401'));
  assert.equal(events.length, 0);
  const result = await automaticWindow(dispatch, launch, '8400');
  assert.equal(result.regularRestored, true);
  assert.deepEqual(events, ['launch', 1, 2, 'finish']);
});

test('CLI forwards one approved batch with common project, budget and explicit context', async () => {
  const inputs = [item(), item()];
  let count = 0;
  const result = await runNative(
    [...cli, '--monitor-seconds', '8400', '--context-window', '512000'],
    '\uFEFF' + JSON.stringify(inputs) + '\r\n',
    async (args, text) => {
      count++;
      const steps = parseBatch(args, text);
      assert.equal(steps.length, 2);
      for (const [i, step] of steps.entries()) {
        assert.equal(step.args.project, 'fixture');
        assert.equal(step.args['monitor-seconds'], '8400');
        assert.equal(step.args['context-window'], '512000');
        assert.equal(step.args['request-id'], inputs[i].requestId);
        assert.equal(step.args.title, inputs[i].title);
        assert.equal(step.text, inputs[i].task);
      }
      const batch = await sequence(
        steps.map((step) => async () => receipt(step.args['request-id'])),
        conn,
        () => {},
      );
      return { ...batch, regularRestored: true };
    },
    () => {},
  );
  assert.equal(count, 1);
  assert.deepEqual(
    result.results.map((x) => x.requestId),
    inputs.map((x) => x.requestId),
  );
});

test('the batch CLI rejects uncertain shutdown, missing answers and mixed process receipts', async () => {
  const first = receipt(),
    input = JSON.stringify([{ ...item(), requestId: first.requestId }]);
  const base = {
    clientPid: conn.pid,
    clientStarted: first.clientStarted,
    regularRestored: true,
    nativeDesktopOwned: true,
    executionSource: 'desktop',
    results: [first],
  };
  for (const change of [
    { regularRestored: false },
    { nativeDesktopOwned: false },
    { results: [] },
    { clientPid: conn.pid + 1 },
    { results: [{ ...first, answer: ' ' }] },
    { results: [{ ...first, nativeDesktopOwned: false }] },
    { results: [{ ...first, nativeDesktopOwned: 'false' }] },
    { results: [first, receipt()] },
    { results: [receipt()] },
    { executionSource: 'external-acp' },
    { results: [{ ...first, sessionId: randomUUID() }] },
    { results: [{ ...first, runId: 'invalid' }] },
    { results: [{ ...first, modelCheck: 'unverified' }] },
    { results: [{ ...first, runtimeSettingsCheck: 'mismatch' }] },
    { clientStarted: '2026-01-01T00:00:01.000Z' },
  ]) {
    let count = 0;
    await assert.rejects(
      runNative(
        cli,
        input,
        async () => {
          count++;
          return { ...base, ...change };
        },
        () => {},
      ),
    );
    assert.equal(count, 1);
  }
});

test('batch admission rejects duplicates and malformed tail items before dispatch', () => {
  const args = parse(cli),
    first = item();
  const invalid = [
    'not JSON',
    '{}',
    '[]',
    JSON.stringify(Array.from({ length: 21 }, item)),
    JSON.stringify([first, { ...first, task: 'changed' }]),
  ];
  for (const changes of [
    { requestId: 'bad' },
    { title: '' },
    { title: 'x'.repeat(65) },
    { title: 'two\nlines' },
    { task: '  ' },
    { task: '\0' },
    { task: 'x'.repeat(12001) },
    { cwd: '.' },
    { project: 'other' },
    { model: 'other' },
    { resume: randomUUID() },
    { previous: receipt() },
  ])
    invalid.push(JSON.stringify([first, { ...item(), ...changes }]));
  for (const text of invalid) assert.throws(() => parseBatch(args, text));
  for (const changes of [
    { live: false },
    { 'approved-auto-restart': false },
    { project: '' },
    { resume: randomUUID() },
    { after: randomUUID() },
    { 'request-id': randomUUID() },
    { title: 'mixed' },
    { cwd: '.' },
  ])
    assert.throws(() => parseBatch({ ...args, ...changes }, JSON.stringify([first])));
  assert.equal(parseBatch(args, JSON.stringify(Array.from({ length: 20 }, item))).length, 20);
});

test('a batch serializes independent desktop turns on one verified connection', async () => {
  const rows = [receipt(), receipt(), receipt()];
  let active = 0;
  const events = [];
  const operations = rows.map((row, i) => async (connection, previous) => {
    assert.equal(connection, conn);
    assert.equal(previous?.runId, rows[i - 1]?.runId);
    assert.equal(events.length, i);
    assert.equal(++active, 1);
    await tick();
    active--;
    return row;
  });
  const batch = await sequence(operations, conn, (event) => events.push(event));
  assert.equal(batch.clientPid, conn.pid);
  assert.equal(batch.nativeDesktopOwned, true);
  assert.equal(batch.executionSource, 'desktop');
  assert.deepEqual(batch.results, rows);
  assert.deepEqual(
    events.map((x) => x.index),
    [1, 2, 3],
  );
  assert.deepEqual(
    events.map((x) => x.runId),
    rows.map((x) => x.runId),
  );
  assert(!JSON.stringify(events).includes(rows[0].answer));
});

test('failed execution, switched client or mismatched evidence stops the remainder without replay', async (t) => {
  const first = receipt();
  const failures = [];
  t.mock.method(console, 'error', (text) => failures.push(JSON.parse(text)));
  for (const change of [
    null,
    { clientPid: conn.pid + 1 },
    { nativeDesktopOwned: false },
    { clientStarted: '2026-01-01T00:00:01.000Z' },
    { sessionId: randomUUID() },
    { executionSource: 'external-acp' },
    { requestId: 'bad' },
    { runId: 'bad' },
    { desktopId: 'bad', sessionId: 'bad' },
    { modelCheck: 'unverified' },
    { runtimeSettingsCheck: 'mismatch' },
    { answer: ' ' },
    { requestId: first.requestId },
    { desktopId: first.desktopId, sessionId: first.desktopId },
    { runId: first.runId },
  ]) {
    const calls = [],
      events = [];
    await assert.rejects(
      sequence(
        [
          async () => {
            calls.push(1);
            return first;
          },
          async () => {
            calls.push(2);
            if (!change) throw Error('Lost acknowledgement');
            return { ...receipt(), ...change };
          },
          async () => {
            calls.push(3);
            return receipt();
          },
        ],
        conn,
        (event) => events.push(event),
      ),
    );
    assert.deepEqual(calls, [1, 2]);
    assert.deepEqual(
      events.map((x) => x.runId),
      [first.runId],
    );
    assert.deepEqual(failures.pop(), { event: 'batch-stopped', completed: 1, notAttemptedAfterCurrent: 1 });
  }
});

test('hosted model inheritance requires both matching desktop default and matching context', () => {
  const catalog = {
    default: 'alpha',
    items: [
      { id: 'alpha', defaultContext: 1000000 },
      { id: 'beta', defaultContext: 512000 },
    ],
  };
  const before = structuredClone(catalog);
  assert.deepEqual(draftChoice(catalog, 'alpha', 1000000), {});
  for (const [id, context] of [
    ['alpha', 512000],
    ['beta', 512000],
  ]) {
    assert.deepEqual(draftChoice(catalog, id, context), { draftModel: { kind: 'hosted', id } });
  }
  assert.deepEqual(catalog, before);
});

test('a batch pins the physical workspace and model settings before admitting another task', () => {
  const scope = {};
  const first = {
    cwd: 'fixture',
    workspaceId: randomUUID(),
    model: 'fixture',
    thinking: 'level_5',
    contextWindow: 512000,
    dev: '1',
    ino: '2',
  };
  const current = { ...first };
  const original = pin(scope, current);
  assert.deepEqual(original, first);
  assert(Object.isFrozen(original));
  current.cwd = 'other';
  assert.equal(pin(scope, first), original);
  for (const [key, value] of Object.entries({
    cwd: 'other',
    workspaceId: randomUUID(),
    model: 'other',
    thinking: 'level_2',
    contextWindow: 1000000,
    dev: '9',
    ino: '8',
  })) {
    assert.throws(() => pin(scope, { ...first, [key]: value }), key);
    const missing = { ...first };
    delete missing[key];
    assert.throws(() => pin(scope, missing), key);
    assert.equal(pin(scope, first), original);
  }
  assert.equal(pin({}, current).cwd, 'other');
});

test('the initial process receipt must contain an actual start time', async (t) => {
  t.mock.method(console, 'error', () => {});
  for (const clientStarted of [undefined, '', 'not-a-date']) {
    const row = { ...receipt(), clientStarted };
    let delivered = false;
    await assert.rejects(
      sequence(
        [async () => row],
        conn,
        () => {},
        () => {
          delivered = true;
        },
      ),
    );
    assert.equal(delivered, false);
  }
});

test('dynamic sessions require explicit approval and reject conflicting or out-of-range inputs', async () => {
  assert.throws(() => parse([...sessionCli, '--batch']));
  assert.throws(() => parse([...sessionCli, '--session']));
  assert.throws(() => parse(['--live', '--project', 'fixture', '--session']));
  for (const invalid of ['59', '14401', '600.0', '0100']) {
    assert.throws(() => parse([...sessionCli, '--monitor-seconds', invalid]));
  }
  const args = parse(sessionCli);
  // Invalid streams must stop before the first desktop preparation or window launch.
  for (const line of ['', 'invalid\n', '[]\n', '{}\n', JSON.stringify(item())]) {
    const input = new PassThrough();
    input.end(line);
    await assert.rejects(runSession(args, input, () => assert.fail('No task was accepted')));
    assert.equal(input.destroyed, true);
  }
});

test('JSONL accepts split UTF-8, CRLF, a BOM and multiple lines without changing task text', async () => {
  const input = new PassThrough();
  const args = parse([...sessionCli, '--context-window', '512000', '--monitor-seconds', '7200']);
  const tasks = [{ ...item(), task: '  进度\nline two  ' }, item(), item()];
  const bytes = Buffer.from('\uFEFF' + tasks.map((x) => JSON.stringify(x)).join('\r\n') + '\r\n');
  const split = bytes.indexOf('进') + 1;
  const requests = incoming(input, args);
  const first = requests.next();
  input.write(bytes.subarray(0, split));
  await tick();
  input.end(bytes.subarray(split));
  const rows = [(await first).value];
  for await (const entry of requests) rows.push(entry);
  assert.equal(rows.length, tasks.length);
  for (const [i, entry] of rows.entries()) {
    assert.equal(entry.text, tasks[i].task);
    assert.equal(entry.args['request-id'], tasks[i].requestId);
    assert.equal(entry.args.project, 'fixture');
    assert.equal(entry.args['context-window'], '512000');
    assert.equal(entry.args['monitor-seconds'], '7200');
  }
  assert(input.destroyed);
});

test('the host can choose the next request after receiving the previous verified result', async () => {
  const input = new PassThrough(),
    rows = [item(), item()];
  const order = [],
    receipts = [],
    entries = incoming(input, parse(sessionCli));
  async function* operations() {
    for await (const { args } of entries) {
      const requestId = args['request-id'];
      yield async (connection, previous) => {
        assert.equal(connection, conn);
        assert.equal(previous?.requestId, receipts.at(-1)?.requestId);
        order.push('start');
        return receipt(requestId);
      };
    }
  }
  input.write(JSON.stringify(rows[0]) + '\n');
  const result = await sequence(
    operations(),
    conn,
    (event) => {
      assert.equal(event.index, receipts.length + 1);
      order.push('verified');
    },
    async (row) => {
      await tick();
      receipts.push(row);
      order.push('result');
      if (receipts.length === 1) input.end(JSON.stringify(rows[1]) + '\n');
    },
  );
  assert.deepEqual(order, ['start', 'verified', 'result', 'start', 'verified', 'result']);
  assert.deepEqual(
    receipts.map((r) => r.requestId),
    rows.map((r) => r.requestId),
  );
  assert.deepEqual(result.results, receipts);
  assert.equal(result.clientStarted, receipts[0].clientStarted);
  assert.equal(result.clientPid, conn.pid);
  assert(input.destroyed);
});

test('an idle stream closes after the budget without accepting an incomplete trailing request', async () => {
  for (const trailing of ['', '{"task":']) {
    const input = new PassThrough();
    const control = {};
    const requests = incoming(input, parse(sessionCli), 25, control);
    const task = item();
    input.write(JSON.stringify(task) + '\n' + trailing);
    assert.equal((await requests.next()).value.args['request-id'], task.requestId);
    if (trailing) await assert.rejects(requests.next(), /Incomplete session line/);
    else {
      assert.equal((await requests.next()).done, true);
      assert.equal(control.reason, 'idle');
    }
    assert(input.destroyed);
  }
});

test('dynamic sessions distinguish EOF, the item cap and the remaining watchdog window', async () => {
  for (const [count, reason] of [
    [1, 'eof'],
    [20, 'limit'],
    [1, 'window-expiring'],
  ]) {
    const input = new PassThrough(),
      control = {};
    const requests = incoming(input, parse(sessionCli), 5000, control);
    const lines = Array.from({ length: count }, () => JSON.stringify(item()) + '\n').join('');
    if (reason === 'window-expiring') input.write(lines);
    else input.end(lines);
    for (let i = 0; i < count; i++) assert.equal((await requests.next()).done, false);
    if (reason === 'window-expiring') control.expires = Date.now() + 500;
    assert.equal((await requests.next()).done, true);
    assert.equal(control.reason, reason);
    assert(input.destroyed);
  }
});

test('duplicate, oversized and malformed JSONL inputs never reach later tasks', async () => {
  const first = item(),
    valid = JSON.stringify(first) + '\n';
  for (const bad of [
    valid,
    'not JSON\n',
    'null\n',
    '\n',
    'x'.repeat(2000001) + '\n',
    JSON.stringify({ ...item(), project: 'different' }) + '\n',
  ]) {
    const input = new PassThrough(),
      requests = incoming(input, parse(sessionCli));
    input.write(valid);
    assert.equal((await requests.next()).value.args['request-id'], first.requestId);
    input.end(bad + JSON.stringify(item()) + '\n');
    await assert.rejects(requests.next());
    assert.equal((await requests.next()).done, true);
    assert(input.destroyed);
  }
  const extra = new PassThrough(),
    requests = incoming(extra, parse(sessionCli));
  extra.end(Array.from({ length: 21 }, () => JSON.stringify(item()) + '\n').join(''));
  for (let i = 0; i < 20; i++) assert.equal((await requests.next()).done, false);
  await assert.rejects(requests.next());
  assert(extra.destroyed);
});

test('a failed result consumer closes input and prevents the second queued operation', async (t) => {
  const failures = [];
  t.mock.method(console, 'error', (text) => failures.push(JSON.parse(text)));
  const input = new PassThrough();
  input.end([item(), item()].map((x) => JSON.stringify(x) + '\n').join(''));
  let calls = 0;
  async function* operations() {
    for await (const entry of incoming(input, parse(sessionCli))) {
      yield async () => {
        calls++;
        return receipt(entry.args['request-id']);
      };
    }
  }
  await assert.rejects(
    sequence(
      operations(),
      conn,
      () => {},
      async () => {
        throw Error('host unavailable');
      },
    ),
    /host unavailable/,
  );
  assert.equal(calls, 1);
  assert.deepEqual(failures, [{ event: 'batch-stopped', completed: 1 }]);
  assert(input.destroyed);
});

test('new desktop selection is limited to a verified and settled predecessor from the same batch', async (t) => {
  const previous = receipt(),
    next = receipt();
  const selected = { id: previous.desktopId, desktopCreationRequestId: previous.requestId };
  const last = { role: 'assistant', status: 'complete', runId: previous.runId };
  const q = { previous, creationRequestId: next.requestId, id: next.desktopId, cwd: 'demo', count: 0 };
  const target = { id: q.id, desktopCreationRequestId: q.creationRequestId, workspace_dir: q.cwd };
  let created = 0,
    switched = 0;
  const host = {
    selected,
    messages: [last],
    taskRecoveries: new Map(),
    recoveringTaskIds: [],
    runningSessionIds: [],
    select: async (row) => {
      assert.equal(row, target);
      switched++;
      return true;
    },
  };
  const priorWindow = global.window;
  t.after(() => {
    if (priorWindow === undefined) delete global.window;
    else global.window = priorWindow;
  });
  global.window = {
    desktopClient: {
      createConversation: async (payload) => {
        assert(!('previous' in payload));
        created++;
        return target;
      },
      listSessions: async () => ({ sessions: [target] }),
      getMessages: async () => ({ messages: [], runtimeState: { busy: false } }),
      getInputState: async () => ({ draft: null, attachments: [] }),
      getSupplementDrafts: async () => [],
    },
  };
  for (const patch of [
    { selected: null },
    { selected: { ...selected, id: randomUUID() } },
    { selected: { ...selected, desktopCreationRequestId: randomUUID() } },
    { messages: [{ ...last, runId: randomUUID() }] },
    { messages: [{ ...last, persistencePending: true }] },
    { messages: [{ ...last, completionUnverified: true }] },
    { messages: [{ ...last, status: 'failed' }] },
    { selected: { ...selected, clientSupplementDrafts: [{}] } },
    { draftHandoff: {} },
    { taskRecoveries: new Map([[selected.id, {}]]) },
    { recoveringTaskIds: [selected.id] },
    { busy: true },
    { anyBusy: true },
    { runningSessionIds: [randomUUID()] },
    { pendingDecisionRequestId: 'pending' },
  ]) {
    const changed = { ...host, ...patch };
    await assert.rejects(create.call(changed, q));
    assert.equal(await open.call(changed, q), false);
  }
  assert.equal(created, 0);
  assert.equal(switched, 0);
  assert.equal(await create.call(host, q), next.desktopId);
  assert.equal(await open.call(host, q), true);
  assert.equal(created, 1);
  assert.equal(switched, 1);
});
