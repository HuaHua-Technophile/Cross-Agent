#!/usr/bin/env node
'use strict';
// Opt-in desktop-owned turns. No hooks, synthetic events, UI input or ACP fallback.
const fs = require('node:fs'),
  path = require('node:path'),
  os = require('node:os');
const { execFileSync } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');
const ticket = path.join(os.tmpdir(), 'ca-raccoon-window.json');
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
function check(ok, message) {
  if (!ok) throw Error(message);
}
function endpoint() {
  const raw = fs.readFileSync(ticket, 'utf8');
  const { pid, port, expires } = JSON.parse(raw);
  function valid() {
    check(
      Number.isSafeInteger(expires) &&
        expires > Date.now() &&
        expires <= Date.now() + 14400000 &&
        fs.readFileSync(ticket, 'utf8') === raw,
      'Temporary window expired or changed',
    );
  }
  let started;
  function verify() {
    valid();
    check(Number.isInteger(pid) && Number.isInteger(port), 'Invalid endpoint');
    const actual = execFileSync(
      'python',
      [
        '-I',
        '-B',
        '-c',
        "import sys,os;sys.path.insert(0,sys.argv[1]);from desktop_endpoint import verify_loopback,require_watchdog;require_watchdog(int(sys.argv[3]),int(sys.argv[2]),int(sys.argv[4]));from pathlib import Path;print(verify_loopback(int(sys.argv[2]),int(sys.argv[3]),Path(os.environ['ProgramFiles'])/'@raccoonoffice-desktop/商汤小浣熊.exe'))",
        __dirname,
        String(port),
        String(pid),
        String(expires),
      ],
      { windowsHide: true, timeout: 8000, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
    ).trim();
    check(/^\d+$/.test(actual) && (!started || started === actual), 'Desktop process replaced');
    started = actual;
    return new Date(Number(BigInt(started) / 10000n) - 11644473600000).toISOString();
  }
  const lease = ticket + '.' + pid + '.' + port + '.active';
  check(Number.isInteger(port) && Number.isInteger(pid), 'Invalid endpoint');
  valid();
  fs.writeFileSync(lease, String(process.pid), { flag: 'wx' });
  const release = () => fs.unlinkSync(lease);
  try {
    verify();
  } catch (error) {
    release();
    throw error;
  }
  return { release, host: '127.0.0.1:' + port, verify, valid, expires, pid };
}
async function connect() {
  const { host, valid, verify, expires, release, pid } = endpoint();
  try {
    const deadline = performance.now() + 45000;
    let pages = [];
    do {
      valid();
      const response = await fetch('http://' + host + '/json/list', {
        redirect: 'error',
        signal: AbortSignal.timeout(5000),
      });
      pages = (await response.json()).filter(
        (p) => p.type === 'page' && p.url.startsWith('raccoon-desktop://shell/'),
      );
      if (pages.length) break;
      await delay(500);
    } while (performance.now() < deadline);
    check(pages.length === 1, 'Expected one desktop shell');
    const url = pages[0].webSocketDebuggerUrl;
    check(
      url.startsWith('ws://' + host + '/devtools/page/') && /^[a-z0-9-]+$/i.test(url.split('/').pop()),
      'Unexpected shell address',
    );
    const ws = new WebSocket(url);
    try {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(Error('Desktop unavailable')), 3000);
        ws.onopen = () => {
          clearTimeout(timer);
          resolve();
        };
        ws.onerror = () => {
          clearTimeout(timer);
          reject(Error('Desktop connection failed'));
        };
      });
      verify();
    } catch (error) {
      ws.close();
      throw error;
    }
    let seq = 0;
    function rpc(method, params) {
      valid();
      return new Promise((resolve, reject) => {
        const id = ++seq;
        const fail = (detail) => {
          clearTimeout(timer);
          const reason = detail?.exception?.description?.match(
            /MODEL_SELECTION_UNCONFIRMED|Unsupported client controller|Start from idle home|Unsafe or stale desktop session|SESSION_[A-Z_]+|INVALID_[A-Z_]+|MODEL_[A-Z_]+/,
          );
          reject(Error('Desktop operation unconfirmed: ' + method + (reason ? ' ' + reason[0] : '')));
        };
        const timer = setTimeout(fail, method === 'Runtime.callFunctionOn' ? 45000 : 10000);
        ws.onerror = ws.onclose = fail;
        ws.onmessage = (e) => {
          const r = JSON.parse(e.data);
          if (r.id !== id) return;
          if (r.error || r.result?.exceptionDetails) return fail(r.result?.exceptionDetails);
          clearTimeout(timer);
          resolve(r.result.result);
        };
        ws.send(JSON.stringify({ id, method, params }));
      });
    }
    async function call(fn, value) {
      try {
        return await invoke(fn, value);
      } catch (e) {
        throw Error(fn.name + ' ' + e.message);
      }
    }
    async function invoke(fn, value) {
      const { objectId } = await rpc('Runtime.evaluate', { expression: '(' + ref.toString() + ')()' });
      try {
        return (
          await rpc('Runtime.callFunctionOn', {
            objectId,
            functionDeclaration: fn.toString(),
            arguments: [{ value }],
            awaitPromise: true,
            returnByValue: true,
          })
        ).value;
      } finally {
        await rpc('Runtime.releaseObject', { objectId });
      }
    }
    return {
      call,
      verify,
      pid,
      close: () => {
        ws.close();
        release();
      },
      expires,
    };
  } catch (error) {
    release();
    throw error;
  }
}
function ref() {
  if (location.protocol !== 'raccoon-desktop:' || location.host !== 'shell' || !window.desktopClient)
    throw Error('shell');
  let n = 0;
  for (const root of [document, document.documentElement, document.body]) {
    const key = Object.getOwnPropertyNames(root).find((k) => k.startsWith('__reactContainer$'));
    const stack = [root[key]?.stateNode?.current];
    while (stack.length && n++ < 80000) {
      const el = stack.pop();
      if (!el) continue;
      if (el.child) stack.push(el.child);
      if (el.sibling) stack.push(el.sibling);
      const a = el.memoizedProps?.client;

      if (
        a &&
        typeof a.send === 'function' &&
        typeof a.select === 'function' &&
        typeof a.create === 'function' &&
        Array.isArray(a.runningSessionIds) &&
        Array.isArray(a.messages)
      )
        return a;
    }
  }
  throw Error('Unsupported client controller');
}

function available() {
  return !this.loading && !this.catalogLoading;
}
async function catalogWindow(model) {
  const catalog = await window.desktopClient.getHostedModels({ cachedOnly: true });
  const matches = catalog?.models?.filter((item) => item.name === model);
  const size = matches?.length === 1 ? matches[0].contextWindow : undefined;
  return Number.isSafeInteger(size) && size > 0 ? size : null;
}
async function noDraft(id) {
  if (this.selected?.id !== id) return false;
  const state = await window.desktopClient.getInputState({ sessionId: id });
  return (
    !!state &&
    !state.draft?.content &&
    !state.attachments?.length &&
    !this.draftHandoff &&
    !this.retriedInput &&
    ![this.waitingInputSessionIds, this.permissionSessionIds, this.planApprovalSessionIds].some(
      (list) => list?.includes?.(id) || list?.has?.(id),
    )
  );
}
async function create(q) {
  const { previous, ...payload } = q;
  const last = this.messages.at(-1);
  if (
    this.loading ||
    this.anyBusy ||
    this.busy ||
    this.runningSessionIds.length ||
    (previous
      ? !this.selected ||
        this.selected.id !== previous.desktopId ||
        this.selected.desktopCreationRequestId !== previous.requestId ||
        last?.runId !== previous.runId ||
        last.status !== 'complete' ||
        last.persistencePending ||
        last.completionUnverified ||
        this.selected.waitingForInput ||
        this.draftHandoff ||
        this.selected.clientSupplementDrafts?.length ||
        this.taskRecoveries.has(previous.desktopId) ||
        this.recoveringTaskIds.includes(previous.desktopId)
      : this.selected) ||
    this.pendingDecisionRequestId
  )
    throw Error('Start from idle home');
  const s = await window.desktopClient.createConversation(payload);
  return s.id;
}
async function open(q) {
  if (this.selected?.id === q.id) return true;
  if (this.selected || q.previous) {
    const p = q.previous,
      m = this.messages?.at(-1);
    if (
      !p ||
      this.selected?.id !== p.desktopId ||
      this.selected.desktopCreationRequestId !== p.requestId ||
      m?.runId !== p.runId ||
      m.status !== 'complete' ||
      m.persistencePending ||
      m.completionUnverified ||
      this.selected.clientSupplementDrafts?.length ||
      this.draftHandoff ||
      this.selected.waitingForInput ||
      this.taskRecoveries.has(p.desktopId) ||
      this.recoveringTaskIds.includes(p.desktopId)
    )
      return false;
  }
  if (
    this.anyBusy ||
    this.loading ||
    this.busy ||
    this.runningSessionIds.length ||
    this.pendingDecisionRequestId
  )
    return false;
  const api = window.desktopClient;
  const s = (await api.listSessions({})).sessions.find((x) => x.id === q.id);
  if (!s || s.desktopCreationRequestId !== q.creationRequestId || s.workspace_dir !== q.cwd) return false;
  const h = await api.getMessages({ sessionId: q.id });
  if (
    h.runtimeState?.busy !== false ||
    h.messages.length !== q.count ||
    (q.count && h.messages.at(-1)?.turn_id !== q.after)
  )
    return false;
  return (await this.select(s)) === true;
}
function ready(id) {
  if (this.selected && this.selected.id !== id) return 'changed';
  return this.selected?.id === id &&
    !this.loading &&
    !this.replayState &&
    !this.busy &&
    !this.anyBusy &&
    !this.runningSessionIds.length
    ? 'ready'
    : 'waiting';
}
async function send(q) {
  const a = this,
    s = a.selected,
    id = q.id;
  const b = s?.clientBinding?.modelBinding;
  if (
    !s ||
    s.id !== id ||
    s.desktopCreationRequestId !== q.creationRequestId ||
    s.workspace_dir !== q.cwd ||
    s.clientWorkspaceGrant?.workspaceId !== q.workspaceId ||
    b?.model !== q.model ||
    b.contextWindow !== q.contextWindow ||
    (s.modelSelection?.thinking_level ?? s.initialThinkingLevel) !== q.thinking ||
    s.readonly ||
    s.clientReplayTimeout ||
    s.pendingModelBinding ||
    s.clientBinding?.recovery?.replayAbandoned ||
    (s.modelSelection?.model && s.modelSelection.model !== q.model) ||
    s.clientTeamId ||
    s.clientSelectedConnectorIds?.length ||
    s.expertSelection?.id ||
    s.clientSupplementDrafts?.length ||
    s.clientPendingHistoryRunId ||
    s.clientBinding?.historyEdit ||
    s.waitingForInput ||
    a.loading ||
    a.busy ||
    a.anyBusy ||
    a.pendingDecisionRequestId ||
    a.messages.at(-1)?.persistencePending ||
    a.messages.at(-1)?.completionUnverified ||
    a.replayState ||
    a.taskRecoveries.has(id) ||
    a.recoveringTaskIds.includes(id) ||
    a.runningSessionIds.length ||
    a.messages.length !== q.count ||
    (q.count && (a.messages.at(-1).status !== 'complete' || a.messages.at(-1).runId !== q.after))
  )
    throw Error('Unsafe or stale desktop session');
  return (
    (await a.send(q.text, [], {
      session: s,
      thinkingEnabled: q.thinking !== 'off',
      raccoonThinkingLevel: q.thinking,
      mcpAppContextCaptured: true,
    })) === true
  );
}
async function sample(id) {
  const a = this;
  if (a.selected?.id !== id) throw Error('Selection changed');
  const m = a.messages.at(-1);
  const h = await window.desktopClient.getMessages({ sessionId: id });
  const last = h.messages.at(-1);
  return {
    running: a.runningSessionIds.includes(id),
    recover: a.taskRecoveries.has(id) || a.recoveringTaskIds.includes(id),
    prompt: m?.promptId,
    unverified: !!(m?.completionUnverified || m?.persistencePending),
    busy: h.runtimeState?.busy,
    count: a.messages.length,
    role: m?.role,
    status: m?.status,
    run: m?.runId,
    chars: m?.stages
      ?.filter((x) => x.type === 'generate' && typeof x.content === 'string')
      .reduce((n, x) => n + x.content.length, 0),
    linked: !!m?.promptId && m.promptId === last?.contents?.at(-1)?.content?.promptId,
    stages: m?.stages?.length,
    toolStages: m?.stages?.filter((x) => ['local_agent_tool_call', 'execution'].includes(x.type)).length,
    persisted: last?.contents?.at(-1)?.content?.status,
    turn: last?.turn_id,
  };
}
function history(store, q) {
  const { db, repo } = store.connect();
  try {
    db.exec('BEGIN');
    const rows = db
      .prepare(
        "SELECT id FROM sessions WHERE available=1 AND json_extract(payload_json,'$.desktopCreationRequestId')=?",
      )
      .all(q.creationRequestId);
    check(rows.length === 1 && rows[0].id === q.id, 'Session identity mismatch');
    const s = repo.getSession(q.id),
      b = s.clientBinding?.modelBinding;
    store.checkHandoff(s);
    store.checkWorkspace(s);
    check(
      s.workspace_dir === q.cwd &&
        s.clientWorkspaceGrant?.workspaceId === q.workspaceId &&
        s.clientWorkspaceGrant.kind === 'selected-workspace' &&
        s.clientBinding.acpSessionId === q.id &&
        !s.clientSelectedConnectorIds?.length &&
        !s.clientSupplementDrafts?.length &&
        !s.expertSelection?.id &&
        !s.clientPendingHistoryRunId &&
        !s.clientBinding.historyEdit,
      'Unsafe desktop binding',
    );
    check(
      b?.model === q.model && (s.modelSelection?.thinking_level ?? s.initialThinkingLevel) === q.thinking,
      'Desktop model, window or thinking differs from request',
    );
    check(
      b.contextWindow === q.contextWindow,
      'Context window mismatch. Requested ' +
        q.contextWindow +
        ', desktop assigned ' +
        Number(b.contextWindow) +
        '. No automatic fallback.',
    );
    const page = repo.getMessagePage(q.id, 100, 0);
    check(page.paging.total === page.messages.length, 'Incomplete history');
    return page.messages;
  } finally {
    db.close();
  }
}
function verifyPair(rows, run, text, prompt) {
  const u = rows.at(-2),
    a = rows.at(-1);
  check(
    u?.role === 'user' &&
      a?.role === 'assistant' &&
      u.turn_id === run &&
      a.turn_id === run &&
      (text === undefined || u.contents.at(-1)?.content === text),
    'Unexpected user or assistant turn',
  );
  check(
    [u, a].every((m) =>
      m.contents.every(
        (p) => (!p.turn_id || p.turn_id === run) && !p.replyPending && !p.content?.replyPending,
      ),
    ),
    'Pending history',
  );
  const c = a.contents.at(-1).content;
  check(
    c?.status === 'complete' &&
      !c.completionUnverified &&
      !c.persistencePending &&
      c.promptId &&
      (!prompt || prompt === c.promptId),
    'No verified completion',
  );
  const answer = c.stages
    .filter((x) => x.type === 'generate' && typeof x.content === 'string')
    .map((x) => x.content)
    .join('');
  check(answer.trim(), 'No generated answer');
  return answer;
}
function observe(state, r, q) {
  check(!r.recover, 'Desktop recovery detected');
  if (
    !state.run &&
    ((r.count === q.count && r.run === q.after) || (r.count === q.count + 1 && r.role === 'user'))
  ) {
    state.start ??= Date.now();
    check(Date.now() - state.start < 5000, 'Desktop turn not observed');
    return false;
  }
  check(
    r.role === 'assistant' &&
      r.count === q.count + 2 &&
      uuid.test(r.run) &&
      r.run !== q.after &&
      (!state.run || state.run === r.run),
    'Unexpected desktop turn or recovery',
  );
  state.run = r.run;
  if (r.prompt) {
    check(!state.prompt || r.prompt === state.prompt, 'Prompt changed');
    state.prompt = r.prompt;
  }
  const failed = (status) => ['interrupted', 'cancelled', 'failed', 'error', 'canceled'].includes(status);
  check(!failed(r.status) && !(r.turn === r.run && failed(r.persisted)), 'Desktop interrupted or failed');
  if (
    r.running &&
    r.busy &&
    r.linked &&
    r.turn === r.run &&
    r.status === 'running' &&
    r.persisted === 'running'
  ) {
    state.samples++;
    if (r.chars > 0) {
      if (state.chars && r.chars > state.chars) state.incremental = true;
      state.chars = r.chars;
    }
  }
  if (r.running || r.busy) return false;
  if (r.unverified || r.status === 'running' || r.persisted === 'running' || r.turn === q.after) {
    state.settling ??= Date.now();
    check(Date.now() - state.settling < 9000, 'Desktop persistence unconfirmed');
    return false;
  }
  check(
    r.status === 'complete' &&
      r.busy === false &&
      r.running === false &&
      r.persisted === 'complete' &&
      r.linked &&
      r.turn === r.run,
    'Desktop failed, interrupted or unverified',
  );
  return true;
}
function draftChoice(catalog, model, contextWindow) {
  // The hosted draft picker can materialize a different profile for the same model.
  // Inherit a matching native default, then recheck the actual session before send.
  if (
    catalog.default === model &&
    catalog.items.find((x) => x.id === model)?.defaultContext === contextWindow
  )
    return {};
  return { draftModel: { kind: 'hosted', id: model } };
}
function scopeOf(store, args) {
  const { workspace, cwd, origin } = store.resolveTarget({ project: args.project });
  check(
    origin === 'desktop' && workspace?.explicitlySelected && workspace.taskType === 'code' && workspace.id,
    'Select a registered desktop code project',
  );
  const { model, thinking, contextWindow } = require('./selection.cjs')
    .policy('raccoon')
    .forSend(store.catalog(), {
      contextWindow: args['context-window'] === undefined ? undefined : Number(args['context-window']),
    });
  check(
    model && /^level_[1-5]$/.test(thinking) && Number.isSafeInteger(contextWindow),
    'Configure a hosted thinking model',
  );
  const stat = fs.statSync(cwd, { bigint: true });
  return {
    cwd,
    workspaceId: workspace.id,
    model,
    thinking,
    contextWindow,
    dev: String(stat.dev),
    ino: String(stat.ino),
  };
}
function pin(scope, current) {
  if (!scope.value) scope.value = Object.freeze({ ...current });
  check(
    Object.keys(scope.value).every((k) => current[k] === scope.value[k]),
    'Desktop workspace or selection changed during dispatch',
  );
  return scope.value;
}
async function prepare(args, text, scope = {}) {
  const id = args.resume,
    after = args.after,
    creationRequestId = args['request-id'];
  check(
    args.live &&
      args.project?.trim() &&
      text.trim() &&
      text.length <= 64000 &&
      uuid.test(creationRequestId) &&
      creationRequestId[14] === '4' &&
      /^[89ab]$/.test(creationRequestId[19]) &&
      (id === undefined
        ? after === undefined && args.title?.trim()
        : uuid.test(id) && uuid.test(after) && args.title === undefined),
    'Require --live --project NAME --request-id UUIDv4 and --title TITLE or --resume ID --after RUN with stdin',
  );
  check(require('./raccoon-compat.cjs').inspect().compatible, 'Unsupported desktop');
  const store = require('./raccoon-store.cjs');
  const verifyScope = () => pin(scope, scopeOf(store, args));
  const { cwd, workspaceId, model, thinking, contextWindow } = verifyScope();
  const q = { id, after, creationRequestId, cwd, workspaceId, model, thinking, contextWindow };
  const dir = path.join(os.homedir(), 'AppData', 'Local', 'Cross-Agent', 'native-turns');
  fs.mkdirSync(dir, { recursive: true });
  const receipt = path.join(dir, creationRequestId + '.json');
  const slot = path.join(dir, creationRequestId + '-' + (after || 'first') + '.json');
  check(!fs.existsSync(slot), 'Request already submitted. Inspect original turn.');
  if (id) {
    const prior = JSON.parse(fs.readFileSync(receipt, 'utf8'));
    check(
      prior.workspaceId === q.workspaceId &&
        prior.model === model &&
        prior.thinking === thinking &&
        prior.contextWindow === contextWindow,
      'Original request binding required',
    );
    const rows = history(store, q);
    check(rows.length <= 98, 'Desktop history too long');
    verifyPair(rows, after);
  } else check(!fs.existsSync(receipt), 'Request already reserved');
  return async ({ call, verify, expires, pid }, priorTurn) => {
    if(args.batch || args.session)
      console.error(JSON.stringify({event:'item-preflight',requestId:creationRequestId,clientPid:pid}));
    const limit = Date.now() + 45000;
    for (;;) {
      try {
        if (await call(available, null)) break;
      } catch (error) {
        if (!error.message.includes('Unsupported client controller')) throw error;
      }
      check(Date.now() < limit, 'Desktop still loading');
      await delay(500);
    }
    if (priorTurn) {
      await delay(600);
      check(await call(noDraft, priorTurn.desktopId), 'Previous conversation has pending input');
    }
    verifyScope();
    const clientStarted = verify();
    const catalogContextWindow = await call(catalogWindow, model);
    console.error(
      JSON.stringify({
        event: 'native-preflight',
        requestId: creationRequestId,
        clientPid: pid,
        clientStarted,
        model,
        requestedContextWindow: contextWindow,
        catalogContextWindow,
      }),
    );
    if (catalogContextWindow && contextWindow > catalogContextWindow)
      throw Error(
        'Requested context ' +
          contextWindow +
          ' exceeds current desktop catalog ' +
          catalogContextWindow +
          '. No task sent.',
      );
    if (priorTurn)
      q.previous = { desktopId: priorTurn.desktopId, runId: priorTurn.runId, requestId: priorTurn.requestId };
    check(expires - Date.now() > 30000, 'Too little time in temporary window');
    if (!id) {
      const { db } = store.connect();
      try {
        check(
          !db
            .prepare(
              "SELECT id FROM sessions WHERE json_extract(payload_json,'$.desktopCreationRequestId')=?",
            )
            .get(creationRequestId),
          'Request already exists',
        );
      } finally {
        db.close();
      }
      fs.writeFileSync(
        receipt,
        JSON.stringify({ workspaceId: q.workspaceId, model, thinking, contextWindow }),
        { flag: 'wx', mode: 0o600 },
      );
      q.id = await call(create, {
        title: args.title,
        creationRequestId,
        workspaceId: q.workspaceId,
        ...draftChoice(store.catalog(), model, contextWindow),
        previous: q.previous,
        initialThinkingLevel: thinking,
        draftPermissionMode: 'default',
      });
      check(uuid.test(q.id), 'Invalid created ID');
      console.error(JSON.stringify({ event: 'created', desktopId: q.id, requestId: creationRequestId }));
    }
    const rows = history(store, q);
    q.count = rows.length;
    if (id) verifyPair(rows, after);
    else check(!q.count, 'New session changed');
    if (priorTurn) check(await call(noDraft, priorTurn.desktopId), 'Previous conversation has pending input');
    check(q.count <= 98 && (await call(open, q)), 'Unable to open verified session');
    await delay(700);
    const deadline = Date.now() + 15000;
    for (;;) {
      const status = await call(ready, q.id);
      if (status === 'ready') break;
      check(status !== 'changed' && Date.now() < deadline, 'Selection changed or still loading');
      await delay(250);
    }
    const before = await call(sample, q.id);
    check(
      before.busy === false &&
        !before.running &&
        !before.recover &&
        before.count === q.count &&
        (!id ||
          (before.linked &&
            before.turn === after &&
            before.run === after &&
            before.persisted === 'complete')),
      'Desktop not ready',
    );
    // One durable submission slot per predecessor, including uncertain network outcomes.
    check(expires - Date.now() > 15000, 'Window too close to expiry');
    check(await call(noDraft, q.id), 'Pending desktop input');
    verifyScope();
    verify();
    fs.writeFileSync(slot, JSON.stringify({ desktopId: q.id, after }), { flag: 'wx', mode: 0o600 });
    const started = performance.now();
    check(await call(send, { ...q, text }), 'Desktop did not acknowledge');
    const state = { samples: 0, incremental: false };
    let previous = '',
      tools = 0,
      lastChange = 0,
      lastReport = 0;
    while (true) {
      const r = await call(sample, q.id);
      const complete = observe(state, r, q);
      if (state.run && r.run === state.run) {
        tools = Math.max(tools, r.toolStages || 0);
        const update = JSON.stringify({
          event: 'desktop-progress',
          requestId: creationRequestId,
          desktopId: q.id,
          runId: r.run,
          status: r.status,
          chars: r.chars,
          stages: r.stages,
          tools: r.toolStages,
          running: r.running,
          recovery: r.recover,
        });
        const elapsedMs = Math.round(performance.now() - started);
        if (update !== previous) lastChange = elapsedMs;
        if (update !== previous || elapsedMs - lastReport >= 15000) {
          console.error(
            JSON.stringify({
              ...JSON.parse(update),
              elapsedMs,
              clientPid: pid,
              clientStarted,
              busy: r.busy,
              linked: r.linked,
            }),
          );
          lastReport = elapsedMs;
        }
        previous = update;
      }
      if (complete) break;
      await delay(performance.now() - started - lastChange > 8000 ? 1000 : 175);
    }
    const saved = history(store, q);
    check(saved.length === q.count + 2, 'Unexpected final message count');
    const answer = verifyPair(saved, state.run, text, state.prompt);
    const result = {
      clientPid: pid,
      clientStarted,
      catalogContextWindow,
      elapsedMs: Math.round(performance.now() - started),
      desktopId: q.id,
      sessionId: q.id,
      runId: state.run,
      model,
      thinking,
      contextWindow,
      source: 'desktop',
      requestId: creationRequestId,
      executionSource: 'desktop',
      nativeDesktopOwned: true,
      toolStagesObserved: tools,
      runningSamples: state.samples,
      incrementalTextObserved: state.incremental,
      answer,
    };
    const evidence = store.evidence(result.sessionId, result.runId, model, { thinking, contextWindow });
    check(
      evidence.modelCheck !== 'mismatch' && evidence.runtimeSettingsCheck !== 'mismatch',
      'Runtime binding mismatch. Inspect saved turn without resubmitting.',
    );
    return {
      ...result,
      modelCheck: evidence.modelCheck,
      runtimeSettingsCheck: evidence.runtimeSettingsCheck,
      writerProbe: evidence.writerProbe,
      runtimeToolCount: evidence.runtimeTools?.length,
    };
  };
}
async function run(args, text) {
  const seconds = require('./raccoon-auto.cjs').duration(args['monitor-seconds']);
  const steps = args.batch ? require('./raccoon-batch.cjs').parseBatch(args, text) : [{ args, text }];
  const operations = [],
    scope = {};
  for (const entry of steps) operations.push(await prepare(entry.args, entry.text, scope));
  const dispatch = async () => {
    const connection = await connect();
    try {
      if (!args.batch) return await operations[0](connection);
      return await require('./raccoon-batch.cjs').sequence(operations, connection);
    } finally {
      connection.close();
    }
  };
  return args['approved-auto-restart']
    ? require('./raccoon-auto.cjs').automaticWindow(dispatch, undefined, seconds)
    : dispatch();
}
async function runSession(args, input, onItem) {
  check(
    args.session && args.live && args['approved-auto-restart'] && !args.batch,
    'Native session approval required',
  );
  const { incoming, sequence } = require('./raccoon-batch.cjs');
  const { duration, automaticWindow } = require('./raccoon-auto.cjs');
  const seconds = duration(args['monitor-seconds']);
  const scope = {},
    control = {};
  const requests = incoming(input, args, 60000, control);
  try {
    const first = await requests.next();
    check(!first.done, 'No desktop session tasks received');
    const start = await prepare(first.value.args, first.value.text, scope);
    return await automaticWindow(
      async () => {
        const connection = await connect();
        control.expires = connection.expires;
        try {
          async function* operations() {
            yield start;
            for await (const entry of requests) yield await prepare(entry.args, entry.text, scope);
          }
          const batch = await sequence(operations(), connection, undefined, onItem);
          return {
            clientPid: batch.clientPid,
            clientStarted: batch.clientStarted,
            completed: batch.results.length,
            event: 'session-closed',
            reason: control.reason,
            executionSource: 'desktop',
            nativeDesktopOwned: true,
          };
        } finally {
          connection.close();
        }
      },
      undefined,
      seconds,
    );
  } finally {
    await requests.return();
  }
}
if (require.main === module && ['--approved-temporary-debug', '--finish'].includes(process.argv[2])) {
  const result = require('node:child_process').spawnSync(
    'python',
    ['-I', '-B', path.join(__dirname, 'native-window.py'), ...process.argv.slice(2)],
    { stdio: 'inherit', windowsHide: true },
  );
  process.exitCode = result.status ?? 1;
} else if (require.main === module) {
  const { values } = require('node:util').parseArgs({
    options: {
      live: { type: 'boolean' },
      'approved-auto-restart': { type: 'boolean' },
      'monitor-seconds': { type: 'string' },
      batch: { type: 'boolean' },
      ...Object.fromEntries(
        ['project', 'request-id', 'title', 'resume', 'after', 'context-window'].map((k) => [
          k,
          { type: 'string' },
        ]),
      ),
    },
  });
  run(values, values.live ? fs.readFileSync(0, 'utf8').trim() : '')
    .then((result) => console.log(JSON.stringify(result)))
    .catch((error) => {
      console.error(error.message, 'Inspect original session. Never automatically resubmit.');
      process.exitCode = 1;
    });
}
module.exports = {
  observe,
  verifyPair,
  send,
  history,
  run,
  runSession,
  open,
  ready,
  draftChoice,
  create,
  pin,
};
