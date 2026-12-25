'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs'),
  os = require('node:os'),
  path = require('node:path');
const { run } = require('../packages/cli/raccoon-run.cjs');

const project = ['--live', '--project', 'demo'];
const task = 'Check the two values.\nReturn their sum.';

function fixture(t, options = {}) {
  const temp = fs.mkdtempDisposableSync(path.join(os.tmpdir(), 'ca-run-'));
  t.after(() => temp.remove());
  const cwd = fs.realpathSync.native(temp.path);
  const settings = { model: 'flash', thinking: 'level_5', contextWindow: 512000 };
  const calls = [],
    events = [],
    order = [];
  const execute = (action, name, q, live, stream) => {
    order.push(action);
    calls.push({ action, name, q: structuredClone(q), live, stream });
    if (action === 'models') return { configured: true, saved: { ...settings }, ...options.catalog };
    if (action === 'last')
      return {
        ...settings,
        workspace: cwd,
        status: 'complete',
        modelCheck: 'verified',
        writerProbe: 'readable',
        runtimeSettingsCheck: 'matched-local',
        ...options.prior,
      };
    if (action === 'resolve') return { cwd, ...settings, ...options.target };
    if (action !== 'send') throw Error('Unexpected route');
    if (options.fail) throw Error('Synthetic loss of acknowledgement');
    return {
      requestId: q.requestId,
      sessionId: q.sessionId ?? randomUUID(),
      runId: randomUUID(),
      desktopId: options.prior?.desktopId ?? randomUUID(),
      ...settings,
      answer: 'ok',
      modelCheck: 'verified',
      runtimeSettingsCheck: 'matched-local',
      writerProbe: 'readable',
      closeAcknowledged: true,
      executionSource: 'external-acp',
      nativeDesktopOwned: false,
      workspace: cwd,
      ...options.receipt,
    };
  };
  function emit(event) {
    events.push(structuredClone(event));
    order.push('emit');
  }
  return {
    cwd,
    calls,
    events,
    order,
    start: (argv = project, text = task) => run(argv, text, execute, emit),
  };
}

test('PC run requires live approval and exactly one unambiguous target before sending', async (t) => {
  const f = fixture(t);
  for (const argv of [
    ['--project', 'demo'],
    ['--live'],
    [...project, '--cwd', f.cwd],
    ['--live', '--cwd', 'relative'],
    [...project, '--unknown'],
    [...project, '--request-id', 'bad'],
    [...project, '--resume', randomUUID()],
    [...project, '--after', randomUUID()],
    [...project, '--resume', randomUUID(), '--after', randomUUID(), '--title', 'New title'],
  ])
    await assert.rejects(f.start(argv));
  await assert.rejects(f.start(project, ' \n '));
  await assert.rejects(f.start(project, 'x'.repeat(12001)));
  assert.equal(f.calls.length, 0);
});

test('PC run rejects duplicated flags and mixed option syntax before accessing the adapter', async (t) => {
  const f = fixture(t);
  const id = randomUUID(),
    runId = randomUUID();
  for (const argv of [
    [...project, '--live'],
    [...project, '--project=other'],
    ['--live', '--cwd', f.cwd, '--cwd', f.cwd],
    [...project, '--request-id', id, '--request-id=' + id],
    [...project, '--stream-text', '--stream-text'],
    [...project, '--title', 'One', '--title=Two'],
    [...project, '--resume', id, '--after', runId, '--after', runId],
    [...project, '--resume', id, '--after', runId, '--resume', id],
  ])
    await assert.rejects(f.start(argv));
  assert.equal(f.calls.length, 0);
  assert.equal(f.events.length, 0);
});

test('PC run validates the resolved model and absolute target before sending', async (t) => {
  const f = fixture(t, { target: { thinking: 'level_2' } });
  await assert.rejects(f.start());
  assert.equal(f.calls.filter((c) => c.action === 'send').length, 0);
  const other = fixture(t);
  const mismatch = fixture(t, { target: { cwd: other.cwd } });
  await assert.rejects(mismatch.start(['--live', '--cwd', mismatch.cwd]));
  assert.equal(mismatch.calls.filter((c) => c.action === 'send').length, 0);
});

test('PC run fails closed before sending if no model has been configured', async (t) => {
  const f = fixture(t, { catalog: { configured: false, saved: null } });
  await assert.rejects(f.start());
  assert.deepEqual(
    f.calls.map((c) => c.action),
    ['models'],
  );
});

test('PC run resolves a project or an absolute directory and sends the exact text once', async (t) => {
  for (const byProject of [true, false]) {
    const f = fixture(t);
    const result = await f.start(byProject ? project : ['--live', '--cwd', f.cwd, '--title', 'Sum']);
    assert.deepEqual(
      f.calls.map((c) => c.action),
      ['models', 'resolve', 'send'],
    );
    assert.ok(f.calls.every((c) => c.name === 'raccoon'));
    const [, resolve, send] = f.calls;
    if (byProject) assert.equal(resolve.q.project, 'demo');
    else assert.equal(resolve.q.cwd, f.cwd);
    assert.equal(send.live, true);
    assert.equal(send.stream, 'counts');
    assert.equal(send.q.cwd, f.cwd);
    assert.equal(send.q.task, task);
    if (!byProject) assert.equal(send.q.title, 'Sum');
    assert.ok(send.q.title.trim());
    assert.ok(f.order.indexOf('emit') >= 0 && f.order.indexOf('emit') < f.order.indexOf('send'));
    assert.equal(f.events[0].requestId, send.q.requestId);
    assert(!JSON.stringify(f.events).includes('Check the two values.'));
    assert.equal(result.requestId, send.q.requestId);
    assert.equal(result.executionSource, 'external-acp');
    assert.equal(result.nativeDesktopOwned, false);
    assert.equal(result.answer, 'ok');
    assert.equal(result.handoffReady, true);
  }
});

test('PC run opts in to text streaming and keeps the original request ID when close is unconfirmed', async (t) => {
  const f = fixture(t, { receipt: { closeAcknowledged: false } });
  const id = randomUUID();
  const result = await f.start(
    [...project, '--stream-text', '--request-id', id.toUpperCase()],
    '\uFEFF  first\nsecond  \r\n',
  );
  assert.equal(result.handoffReady, false);
  assert.equal(result.requestId, id);
  const send = f.calls.at(-1);
  assert.equal(send.stream, 'text');
  assert.equal(send.q.task, '  first\nsecond  ');
  assert.equal(send.q.requestId, id);
});

test('PC continuation retains the session and desktop identities and prior model settings', async (t) => {
  const prior = { sessionId: randomUUID(), runId: randomUUID(), desktopId: randomUUID() };
  const f = fixture(t, { prior });
  const result = await f.start([...project, '--resume', prior.sessionId, '--after', prior.runId]);
  assert.deepEqual(
    f.calls.map((c) => c.action),
    ['last', 'resolve', 'send'],
  );
  const [last, resolve, send] = f.calls;
  assert.equal(last.q.sessionId, prior.sessionId);
  assert.equal(last.live, false);
  assert.equal(resolve.live, false);
  assert.equal(send.q.sessionId, prior.sessionId);
  assert.equal(send.q.after, prior.runId);
  assert(!Object.hasOwn(send.q, 'title'));
  assert.equal(send.q.model, 'flash');
  assert.equal(send.q.contextWindow, 512000);
  assert.equal(send.q.thinking, 'level_5');
  assert.equal(result.desktopId, prior.desktopId);
  assert.equal(result.sessionId, prior.sessionId);
  assert.notEqual(result.runId, prior.runId);
});

test('PC continuation refuses stale or busy predecessors, foreign replies and repeated turns', async (t) => {
  const prior = { sessionId: randomUUID(), runId: randomUUID(), desktopId: randomUUID() };
  const args = [...project, '--resume', prior.sessionId, '--after', prior.runId];
  for (const change of [
    { sessionId: randomUUID() },
    { runId: randomUUID() },
    { status: 'interrupted' },
    { writerProbe: 'busy' },
    { modelCheck: 'unverified' },
    { runtimeSettingsCheck: 'mismatch' },
  ]) {
    const f = fixture(t, { prior: { ...prior, ...change } });
    await assert.rejects(f.start(args));
    assert.deepEqual(
      f.calls.map((c) => c.action),
      ['last'],
    );
    assert.equal(f.events.length, 0);
  }
  for (const receipt of [{ sessionId: randomUUID() }, { desktopId: randomUUID() }, { runId: prior.runId }]) {
    const f = fixture(t, { prior, receipt });
    await assert.rejects(f.start(args));
    assert.deepEqual(
      f.calls.map((c) => c.action),
      ['last', 'resolve', 'send'],
    );
  }
});

test('PC run never falls back or sends again after a lost acknowledgement', async (t) => {
  const f = fixture(t, { fail: true });
  await assert.rejects(f.start());
  assert.deepEqual(
    f.calls.map((c) => c.action),
    ['models', 'resolve', 'send'],
  );
  assert.equal(f.events[0].requestId, f.calls[2].q.requestId);
});

test('PC run rejects mismatched or unverified receipts without a second dispatch', async (t) => {
  for (const receipt of [
    { requestId: randomUUID() },
    { model: 'other' },
    { modelCheck: 'unverified' },
    { runtimeSettingsCheck: 'mismatch' },
    { nativeDesktopOwned: true },
    { executionSource: 'desktop' },
  ]) {
    const f = fixture(t, { receipt });
    await assert.rejects(f.start(), JSON.stringify(receipt));
    assert.deepEqual(
      f.calls.map((c) => c.action),
      ['models', 'resolve', 'send'],
    );
  }
});
