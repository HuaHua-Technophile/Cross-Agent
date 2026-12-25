'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const fs = require('node:fs');
const { runNative, run } = require('../packages/cli/raccoon-run.cjs');
const { automaticWindow } = require('../packages/raccoon/raccoon-auto.cjs');
const { open, ready } = require('../packages/raccoon/raccoon-native.cjs');
const args = ['--live', '--approved-auto-restart', '--project', 'demo'];
function fixture(t, mode) {
  const original = fs.existsSync;
  t.mock.method(fs, 'existsSync', (f) =>
    String(f).endsWith('ca-raccoon-window.json') ? false : original(f),
  );
  return (exe, argv, opts) => {
    assert.equal(exe, 'python');
    assert(argv.includes('--approved-auto-restart'));
    assert.equal(opts.windowsHide, true);
    const p = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(),
      stdout: new PassThrough(),
      stderr: new PassThrough(),
    });
    if (mode === 'busy') {
      setImmediate(() => {
        p.stderr.end('busy');
        p.stdout.end();
        p.emit('close', 1);
      });
    } else {
      setImmediate(() => p.stdout.write('Temporary window ready.\n'));
      p.stdin.once('data', (data) => {
        assert.equal(String(data), 'finish\n');
        if (mode === 'restored') p.stdout.write('Endpoint closed. Regular client restored.\n');
        p.stdout.end();
        p.emit('close', 0);
      });
    }
    return p;
  };
}
test('automatic native mode requires explicit opt-in and a named project, and never falls back', async () => {
  let count = 0;
  const fake = () => {
    count++;
  };
  for (const a of [
    args.slice(1),
    args.slice(0, 1).concat(args.slice(2)),
    [...args, '--stream-text'],
    [...args, '--context-window', '0'],
    [...args, '--resume', randomUUID(), '--after', randomUUID()],
  ]) {
    await assert.rejects(runNative(a, 'hello', fake, fake));
  }
  await assert.rejects(run(args, 'hello', fake, fake));
  assert.equal(count, 0);
  await assert.rejects(
    runNative(
      args,
      'hello',
      () => {
        count++;
        throw Error('lost');
      },
      () => {},
    ),
    /lost/,
  );
  assert.equal(count, 1);
});
test('automatic native window refuses a busy desktop before sending', async (t) => {
  let sent = false;
  await assert.rejects(
    automaticWindow(
      () => {
        sent = true;
      },
      fixture(t, 'busy'),
    ),
    /busy/,
  );
  assert.equal(sent, false);
});
test('success requires positive restoration evidence', async (t) => {
  await assert.rejects(
    automaticWindow(() => ({}), fixture(t, 'uncertain')),
    /restoration unconfirmed/,
  );
});
test('watchdog receives finish after dispatch failure', async (t) => {
  await assert.rejects(
    automaticWindow(
      () => {
        throw Error('fixture');
      },
      fixture(t, 'restored'),
    ),
    /fixture/,
  );
});
test('automatic native mode echoes the conversation binding and waits for normal launch', async (t) => {
  const id = randomUUID(),
    launch = fixture(t, 'restored');
  const res = await runNative(
    [...args, '--context-window', '512000'],
    'test',
    (q, text) =>
      automaticWindow(() => {
        assert.equal(text, 'test');
        assert.equal(q['context-window'], '512000');
        return {
          desktopId: id,
          sessionId: id,
          runId: randomUUID(),
          answer: 'ok',
          nativeDesktopOwned: true,
          executionSource: 'desktop',
          requestId: q['request-id'],
        };
      }, launch),
    () => {},
  );
  assert.equal(res.regularRestored, true);
});
test('resume refuses a different selected session or stale history before selecting', async (t) => {
  const id = randomUUID(),
    after = randomUUID(),
    creationRequestId = randomUUID(),
    q = { id, after, creationRequestId, cwd: 'demo', count: 2 };
  let called = 0;
  const host = {
    runningSessionIds: [],
    select: () => {
      called++;
      return true;
    },
    selected: { id: randomUUID() },
  };
  assert.equal(await open.call(host, q), false);
  assert.equal(ready.call(host, id), 'changed');
  host.selected = null;
  const old = global.window;
  t.after(() => {
    if (!old) delete global.window;
    else global.window = old;
  });
  const h = { messages: [{}, { turn_id: randomUUID() }], runtimeState: { busy: false } };
  global.window = {
    desktopClient: {
      listSessions: async () => ({
        sessions: [{ id, desktopCreationRequestId: creationRequestId, workspace_dir: 'demo' }],
      }),
      getMessages: async () => h,
    },
  };
  assert.equal(await open.call(host, q), false);
  assert.equal(called, 0);
  h.messages[1].turn_id = after;
  assert.equal(await open.call(host, q), true);
  assert.equal(called, 1);
});
