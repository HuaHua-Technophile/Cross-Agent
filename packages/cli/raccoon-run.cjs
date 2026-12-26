'use strict';
// The host owns request IDs. Never create a second request or switch transports on error.
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { parseArgs } = require('node:util');
const uuid = (x) => typeof x === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(x);
const valid = (x) => typeof x === 'string' && x.trim() && !x.includes('\0');
function parse(args) {
  const options = {
    batch: { type: 'boolean' },
    session: { type: 'boolean' },
    'monitor-seconds': { type: 'string' },
    'context-window': { type: 'string' },
    'approved-auto-restart': { type: 'boolean' },
    live: { type: 'boolean' },
    'stream-text': { type: 'boolean' },
  };
  for (const key of ['project', 'cwd', 'title', 'request-id', 'resume', 'after'])
    options[key] = { type: 'string' };
  const { values, tokens } = parseArgs({ args, options, tokens: true });
  const keys = tokens.filter((t) => t.kind === 'option').map((t) => t.name);
  if (
    keys.length !== new Set(keys).size ||
    !values.live ||
    (values.project === undefined) === (values.cwd === undefined)
  )
    throw Error('Require --live and exactly one --project NAME or --cwd ABSOLUTE_PATH');
  if (
    (values.cwd !== undefined && (!valid(values.cwd) || !path.isAbsolute(values.cwd))) ||
    (values.project !== undefined && (!valid(values.project) || values.project.startsWith('-')))
  )
    throw Error('Invalid target');
  if (values['request-id'] !== undefined && !uuid(values['request-id'])) throw Error('Invalid request ID');
  if (values.resume !== undefined || values.after !== undefined) {
    if (!uuid(values.resume) || !uuid(values.after) || values.title !== undefined)
      throw Error('Require --resume and --after without a title');
  } else if (
    values.title !== undefined &&
    (!valid(values.title) || values.title.length > 64 || /^[-]|[\x00-\x1f]/.test(values.title))
  )
    throw Error('Invalid title');
  if (
    (values.batch || values.session || values['monitor-seconds'] !== undefined) &&
    !values['approved-auto-restart']
  )
    throw Error('Native window approval required');
  if (
    (values.batch || values.session) &&
    ['title', 'resume', 'after', 'request-id'].some((k) => values[k] !== undefined)
  )
    throw Error('Each task needs its own identity in batch/session mode');
  if (values.batch && values.session) throw Error('Choose a batch or session');
  if (
    values['monitor-seconds'] !== undefined &&
    (!/^[1-9][0-9]{1,4}$/.test(values['monitor-seconds']) ||
      Number(values['monitor-seconds']) < 60 ||
      Number(values['monitor-seconds']) > 14400)
  )
    throw Error('Invalid monitoring budget');
  if (values['approved-auto-restart']) {
    if (
      !values.project ||
      values['stream-text'] ||
      (values.resume && !values['request-id']) ||
      (values['context-window'] !== undefined && !/^[1-9][0-9]{0,8}$/.test(values['context-window']))
    )
      throw Error(
        'Automatic native dispatch needs a registered project, no text stream, and original request ID on resume',
      );
  } else if (values['context-window'] !== undefined) throw Error('Context override requires native dispatch');
  return values;
}
async function run(argv, text, execute, emit) {
  const a = parse(argv);
  if (a['approved-auto-restart']) throw Error('Do not fall back to ACP');
  const task = text.replace(/^\uFEFF/, '').replace(/(?:\r?\n)+$/, '');
  if (!valid(task) || task.length > 12000)
    throw Error('Require a UTF-8 task on stdin, at most 12000 characters');
  const requestId = (a['request-id'] ?? randomUUID()).toLowerCase();
  const ref = a.project ? { project: a.project } : { cwd: a.cwd };
  const read = (action, q) => execute(action, 'raccoon', q, false);
  const previous = a.resume ? read('last', { ...ref, sessionId: a.resume }) : null;
  if (
    a.resume &&
    (previous?.sessionId !== a.resume ||
      previous.runId !== a.after ||
      previous.status !== 'complete' ||
      previous.writerProbe !== 'readable' ||
      previous.modelCheck !== 'verified' ||
      previous.runtimeSettingsCheck === 'mismatch')
  )
    throw Error('Stale or unverified prior turn');
  const catalog = previous ? null : read('models', {});
  const choice = previous || catalog?.saved;
  if ((!previous && !catalog?.configured) || !valid(choice?.model))
    throw Error('SETUP_REQUIRED: configure raccoon before first use');
  const settings = { model: choice.model, thinking: choice.thinking, contextWindow: choice.contextWindow };
  for (const key of Object.keys(settings)) if (settings[key] == null) delete settings[key];
  const matches = (row) => Object.keys(settings).every((key) => settings[key] === row?.[key]);
  const target = read('resolve', { ...ref, ...settings });
  if (!matches(target) || !path.isAbsolute(target.cwd) || !fs.statSync(target.cwd).isDirectory())
    throw Error('Unverified directory or selection');
  const cwd = fs.realpathSync.native(target.cwd);
  if (a.cwd && path.relative(cwd, fs.realpathSync.native(a.cwd))) throw Error('Unexpected target');
  const q = {
    cwd,
    requestId,
    task,
    ...settings,
    ...(previous
      ? { sessionId: a.resume, after: a.after }
      : { title: a.title || 'Cross-Agent ' + requestId.slice(0, 8) }),
  };
  emit({ event: 'request', requestId, executionSource: 'external-acp', nativeDesktopOwned: false });
  const row = execute('send', 'raccoon', q, true, a['stream-text'] ? 'text' : 'counts');
  if (
    row?.requestId !== requestId ||
    !uuid(row.sessionId) ||
    !uuid(row.runId) ||
    !uuid(row.desktopId) ||
    !matches(row) ||
    row.executionSource !== 'external-acp' ||
    row.nativeDesktopOwned !== false ||
    row.modelCheck !== 'verified' ||
    row.runtimeSettingsCheck === 'mismatch' ||
    !valid(row.answer) ||
    !valid(row.workspace) ||
    path.relative(cwd, row.workspace) ||
    (previous &&
      (row.sessionId !== a.resume || row.runId === a.after || row.desktopId !== previous.desktopId))
  )
    throw Error('Unconfirmed receipt. Inspect the original request. Do not resubmit.');
  return { ...row, handoffReady: row.closeAcknowledged === true && row.writerProbe === 'readable' };
}
async function runNative(argv, text, native, emit) {
  const args = parse(argv);
  const task = text.replace(/^\uFEFF/, '').replace(/(?:\r?\n)+$/, '');
  if (args.session) throw Error('Session mode requires a JSON lines stream');
  if (args.batch) {
    if (!args['approved-auto-restart'] || task.length > 500000) throw Error('Invalid native batch');
    let items;
    try {
      items = JSON.parse(task);
    } catch {
      throw Error('Expected a JSON array');
    }
    if (!Array.isArray(items) || !items.length || items.length > 20)
      throw Error('Invalid native batch length');
    const receipt = await native(args, task);
    if (
      receipt?.regularRestored !== true ||
      receipt.nativeDesktopOwned !== true ||
      receipt.executionSource !== 'desktop' ||
      typeof receipt.clientStarted !== 'string' ||
      !Number.isFinite(Date.parse(receipt.clientStarted)) ||
      new Date(receipt.clientStarted).toISOString() !== receipt.clientStarted ||
      !Number.isInteger(receipt.clientPid) ||
      receipt.clientPid <= 0 ||
      receipt.results?.length !== items.length ||
      ['requestId', 'desktopId', 'runId'].some(
        (k) => new Set(receipt.results.map((x) => x[k])).size !== items.length,
      ) ||
      receipt.results.some(
        (r, i) =>
          r.clientPid !== receipt.clientPid ||
          r.clientStarted !== receipt.clientStarted ||
          r.requestId !== items[i].requestId ||
          !uuid(r.requestId) ||
          !uuid(r.runId) ||
          !uuid(r.desktopId) ||
          r.sessionId !== r.desktopId ||
          r.executionSource !== 'desktop' ||
          r.modelCheck !== 'verified' ||
          r.runtimeSettingsCheck === 'mismatch' ||
          !r.nativeDesktopOwned ||
          !valid(r.answer),
      )
    )
      throw Error('Unconfirmed native batch. Inspect original turns.');
    return receipt;
  }
  if (!args['approved-auto-restart'] || !valid(task) || task.length > 12000)
    throw Error('Native approval and nonempty task required');
  args['request-id'] ??= randomUUID();
  if (!args.resume) args.title ??= 'Cross-Agent ' + args['request-id'].slice(0, 8);
  emit({ event: 'request', requestId: args['request-id'], executionSource: 'desktop' });
  const row = await native(args, task);
  if (
    row?.requestId !== args['request-id'] ||
    row.nativeDesktopOwned !== true ||
    row.executionSource !== 'desktop' ||
    row.regularRestored !== true ||
    !uuid(row.runId) ||
    !uuid(row.desktopId) ||
    row.sessionId !== row.desktopId ||
    !valid(row.answer) ||
    (args.resume && (row.sessionId !== args.resume || row.runId === args.after))
  )
    throw Error('Desktop result unconfirmed. Inspect the original turn. Do not resubmit.');
  return row;
}
module.exports = { run, parse, runNative };
