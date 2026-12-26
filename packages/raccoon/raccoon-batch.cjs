'use strict';
// No queue daemon. All tasks belong to one live, named project and one owned desktop.
const uuid = (x) =>
  typeof x === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(x);
function parseBatch(args, text) {
  if (
    !args.live ||
    !args['approved-auto-restart'] ||
    !args.project ||
    ['resume', 'after', 'title', 'request-id', 'cwd'].some((k) => args[k] !== undefined)
  )
    throw Error('Batch requires an approved project without single-turn options');
  let items;
  try {
    items = JSON.parse(text);
  } catch {
    throw Error('Expected a JSON array on stdin');
  }
  if (!Array.isArray(items) || items.length < 1 || items.length > 20) throw Error('Expected 1-20 tasks');
  const seen = new Set();
  return items.map((item, i) => {
    if (
      !item ||
      typeof item !== 'object' ||
      !uuid(item.requestId) ||
      seen.has(item.requestId) ||
      typeof item.title !== 'string' ||
      !item.title.trim() ||
      item.title.length > 64 ||
      /[\x00-\x1f]/.test(item.title) ||
      typeof item.task !== 'string' ||
      !item.task.trim() ||
      item.task.length > 12000 ||
      item.task.includes('\0') ||
      Object.keys(item).some((k) => !['task', 'title', 'requestId'].includes(k))
    )
      throw Error('Invalid or duplicate batch item ' + (i + 1));
    seen.add(item.requestId);
    return { args: { ...args, 'request-id': item.requestId, title: item.title }, text: item.task };
  });
}
const id = (x) => typeof x === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(x);
async function sequence(
  operations,
  connection,
  emit = (event) => console.error(JSON.stringify(event)),
  onItem,
) {
  const results = [];
  try {
    for await (const op of operations) {
      const row = await op(connection, results.at(-1));
      if (
        typeof row.clientStarted !== 'string' ||
        !Number.isFinite(Date.parse(row.clientStarted)) ||
        new Date(row.clientStarted).toISOString() !== row.clientStarted ||
        !Number.isInteger(connection.pid) ||
        connection.pid <= 0 ||
        row.clientPid !== connection.pid ||
        (results.length && results[0].clientStarted !== row.clientStarted) ||
        row.executionSource !== 'desktop' ||
        !uuid(row.requestId) ||
        !id(row.runId) ||
        !id(row.desktopId) ||
        row.desktopId !== row.sessionId ||
        row.nativeDesktopOwned !== true ||
        row.modelCheck !== 'verified' ||
        row.runtimeSettingsCheck === 'mismatch' ||
        !row.answer?.trim() ||
        results.some(
          (r) => r.desktopId === row.desktopId || r.requestId === row.requestId || r.runId === row.runId,
        )
      )
        throw Error('Batch identity or runtime settings unverified. Inspect the original turn.');
      results.push(row);
      emit({
        event: 'batch-item-complete',
        index: results.length,
        clientPid: connection.pid,
        requestId: row.requestId,
        desktopId: row.desktopId,
        runId: row.runId,
      });
      if (onItem) await onItem(row);
    }
  } catch (error) {
    console.error(
      JSON.stringify({
        event: 'batch-stopped',
        completed: results.length,
        ...(Array.isArray(operations)
          ? { notAttemptedAfterCurrent: Math.max(0, operations.length - results.length - 1) }
          : {}),
      }),
    );
    throw error;
  }
  return {
    results,
    clientPid: connection.pid,
    clientStarted: results[0]?.clientStarted,
    nativeDesktopOwned: true,
    executionSource: 'desktop',
  };
}

// One JSON object per line. Wait for an item before opening a window and cap idle time between items.
async function* incoming(stream, args, timeoutMs = 60000, control = {}) {
  const iterator = stream[Symbol.asyncIterator]();
  const seen = new Set();
  let buffer = '';
  stream.setEncoding('utf8');
  try {
    for (;;) {
      const remainingWindow = control.expires ? control.expires - Date.now() - 31000 : Infinity;
      const budget = Math.min(timeoutMs, remainingWindow);
      const deadline = performance.now() + budget;
      const expire = () => {
        if (buffer.trim()) throw Error('Incomplete session line');
        control.reason = budget < timeoutMs ? 'window-expiring' : 'idle';
      };
      while (!buffer.includes('\n')) {
        const remaining = deadline - performance.now();
        if (remaining <= 0) return expire();
        let timer;
        const timeout = new Promise((resolve) => {
          timer = setTimeout(() => resolve(null), remaining);
        });
        let next;
        try {
          next = await Promise.race([iterator.next(), timeout]);
        } finally {
          clearTimeout(timer);
        }
        if (!next) return expire();
        if (next.done) {
          control.reason = 'eof';
          if (buffer.trim()) throw Error('Incomplete session line');
          return;
        }
        buffer += next.value;
        if (buffer.length > 2000000) throw Error('Session input too large');
      }
      const end = buffer.indexOf('\n');
      const line = buffer.slice(0, end).replace(/^\uFEFF/, '');
      buffer = buffer.slice(end + 1);
      let value;
      try {
        value = JSON.parse(line);
      } catch {
        throw Error('Invalid session input');
      }
      const [entry] = parseBatch(args, JSON.stringify([value]));
      const key = entry.args['request-id'];
      if (seen.has(key) || seen.size >= 20) throw Error('Duplicate or excessive session item');
      seen.add(key);
      yield entry;
      if (seen.size === 20) {
        control.reason = 'limit';
        if (buffer.trim()) throw Error('Excessive session items');
        return;
      }
    }
  } finally {
    stream.destroy();
  }
}
module.exports = { parseBatch, sequence, incoming };
