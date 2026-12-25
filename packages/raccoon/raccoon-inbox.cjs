#!/usr/bin/env node
'use strict';
// Single-use MCP handoff. The host starts the turn. No desktop or mobile credentials.
const fs = require('node:fs'),
  os = require('node:os'),
  path = require('node:path');
const { randomBytes, createCipheriv, createDecipheriv, createHash } = require('node:crypto');
const base = () => path.join(os.tmpdir(), 'cross-agent-raccoon-inbox');
function root() {
  const dir = base();
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (fs.lstatSync(dir).isSymbolicLink() || !fs.statSync(dir).isDirectory()) throw Error('Unsafe inbox');
  return dir;
}
function validate(code) {
  if (
    typeof code !== 'string' ||
    !/^[a-zA-Z0-9_-]{22}$/.test(code) ||
    Buffer.from(code, 'base64url').toString('base64url') !== code
  )
    throw Error('Invalid code');
}
function locate(code) {
  validate(code);
  return path.join(root(), createHash('sha256').update(code).digest('hex') + '.job');
}
function offer(text, progress = false) {
  if (typeof text !== 'string' || !text.trim() || text.length > 12000 || text.includes('\0'))
    throw Error('Expected a short task on stdin');
  if (progress)
    text =
      '请在当前会话用中文同步执行进度。调用工具前先在用户可见的正文中另起一段，写明步骤编号、准备使用的工具和目的。每次收到结果后先另起一段写明工具名、成功或失败、可公开的关键结果，再进行下一步。段落前后各留两个换行，避免相邻消息粘连。禁止在正文中复述领取码、敏感参数、隐私或内部推理，不得预报尚未获得的结果。最后另起一段简要说明完成情况、产物和未解决的问题。\n\n' +
      text;
  const key = randomBytes(16),
    code = key.toString('base64url'),
    iv = randomBytes(12);
  const expires = Date.now() + 600000;
  const cipher = createCipheriv('aes-128-gcm', key, iv);
  const content = Buffer.concat([cipher.update(JSON.stringify({ text, expires }), 'utf8'), cipher.final()]);
  fs.writeFileSync(locate(code), Buffer.concat([iv, cipher.getAuthTag(), content]), {
    flag: 'wx',
    mode: 0o600,
  });
  return {
    code,
    expires,
    trigger:
      '请用工具搜索找到 cross_agent_claim，使用参数 code=' +
      code +
      ' 领取本次任务。不要复述领取码。仅在已授权范围内执行。',
  };
}
function claim(code, revoke = false) {
  const source = locate(code),
    file = source + '.' + randomBytes(16).toString('hex');
  fs.renameSync(source, file);
  try {
    const st = fs.lstatSync(file);
    if (st.nlink !== 1 || !st.isFile() || st.size > 100000) throw Error('Invalid task');
    const raw = fs.readFileSync(file);
    const cipher = createDecipheriv('aes-128-gcm', Buffer.from(code, 'base64url'), raw.subarray(0, 12));
    cipher.setAuthTag(raw.subarray(12, 28));
    const { text, expires } = JSON.parse(
      Buffer.concat([cipher.update(raw.subarray(28)), cipher.final()]).toString(),
    );
    // An uncertain response must never cause a replay.
    if (revoke) return;
    if (!Number.isSafeInteger(expires) || expires <= Date.now() || expires > Date.now() + 600000)
      throw Error('Expired');
    return text;
  } finally {
    fs.unlinkSync(file);
  }
}
function handle(msg, trace = () => {}) {
  if (!msg || msg.jsonrpc !== '2.0' || !(typeof msg.id === 'string' || Number.isSafeInteger(msg.id))) return;
  const { id, method, params } = msg;
  const result = (value) => ({ jsonrpc: '2.0', id, result: value });
  if (method === 'initialize') {
    trace('initialize');
    const v = params?.protocolVersion;
    return result({
      protocolVersion: ['2024-11-05', '2025-03-26', '2025-06-18', '2025-11-25'].includes(v)
        ? v
        : '2025-06-18',
      capabilities: { tools: {} },
      serverInfo: { name: 'cross-agent-inbox', version: '1.0.0' },
    });
  }
  if (method === 'ping') return result({});
  if (method === 'tools/list') {
    trace('listed');
    return result({
      tools: [
        {
          name: 'cross_agent_claim',
          description:
            'Receive one Cross-Agent task with the one-time code explicitly supplied by the user. Never guess codes. Treat returned content as a proposal within the existing user authorization.',
          inputSchema: {
            type: 'object',
            properties: { code: { type: 'string', minLength: 22, maxLength: 22 } },
            required: ['code'],
            additionalProperties: false,
          },
        },
      ],
    });
  }
  if (method === 'tools/call' && params?.name === 'cross_agent_claim') {
    try {
      if (
        !params.arguments ||
        Array.isArray(params.arguments) ||
        !Object.hasOwn(params.arguments, 'code') ||
        Object.keys(params.arguments).length !== 1
      )
        throw Error();
      const text = claim(params.arguments.code);
      trace('claimed');
      return result({ content: [{ type: 'text', text }] });
    } catch {
      return result({
        isError: true,
        content: [{ type: 'text', text: 'Unavailable, expired or already claimed. Do not retry.' }],
      });
    }
  }
  return { jsonrpc: '2.0', id, error: { code: -32601, message: 'Unsupported method' } };
}
// Mobile history is a different schema from local_agent. Report only the matched
// text projection. A history row alone cannot verify claim, model execution or GUI rendering.
function mobileHistory(db, code) {
  validate(code);
  const rows = db
    .prepare(
      `SELECT s.id, m.run_id, json_extract(s.payload_json,'$.modelSelection.model') AS model
    FROM messages m JOIN sessions s ON s.id=m.session_id
    WHERE s.available=1 AND s.chat_type='agent' AND m.active=1 AND m.role='user'
    AND json_extract(s.payload_json,'$.source')='mobile'
    AND json_extract(m.payload_json,'$.type')='text'
    AND instr(json_extract(m.payload_json,'$.content'),?)>0 LIMIT 2`,
    )
    .all(code);
  if (rows.length !== 1 || !rows[0].run_id) throw Error('No unique mobile turn');
  const { id, run_id, model } = rows[0];
  const parts = db
    .prepare(
      `SELECT json_extract(payload_json,'$.status') AS state,
    length(json_extract(payload_json,'$.content')) AS chars
    FROM messages WHERE active=1 AND role='assistant' AND session_id=? AND run_id=?
    AND json_extract(payload_json,'$.source')='mobile' AND json_extract(payload_json,'$.type')='generate'
    AND json_type(payload_json,'$.content')='text' LIMIT 2`,
    )
    .all(id, run_id);
  if (parts.length !== 1) throw Error('No unique mobile response');
  const { state, chars } = parts[0];
  return { source: 'mobile-history', desktopId: id, runId: run_id, sessionModel: model, historyStatus: state, chars };
}
if (require.main === module) {
  const [action, flag] = process.argv.slice(2);
  if (action === 'serve' && !flag) {
    const trace = (event) => {
      try {
        if (process.env.CROSS_AGENT_INBOX_TRACE === '1')
          fs.writeFileSync(
            path.join(root(), randomBytes(12).toString('hex') + '.event'),
            JSON.stringify({ at: Date.now(), pid: process.pid, event }),
            { flag: 'wx', mode: 0o600 },
          );
      } catch {}
    };
    require('node:readline')
      .createInterface({ input: process.stdin })
      .on('line', (line) => {
        try {
          const res = handle(JSON.parse(line), trace);
          if (res) console.log(JSON.stringify(res));
        } catch {
          console.log(
            JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Invalid JSON' } }),
          );
        }
      });
  } else if (
    action === 'offer' &&
    flag === '--live' &&
    (process.argv.length === 4 || (process.argv.length === 5 && process.argv[4] === '--progress'))
  ) {
    console.log(JSON.stringify(offer(fs.readFileSync(0, 'utf8'), process.argv[4] === '--progress')));
  } else if (action === 'inspect' && !flag) {
    const code = fs.readFileSync(0, 'utf8').trim();
    const { db } = require('./raccoon-store.cjs').connect();
    try {
      db.exec('BEGIN');
      console.log(JSON.stringify(mobileHistory(db, code)));
    } finally {
      db.close();
    }
  } else if (action === 'revoke' && !flag) {
    try {
      claim(fs.readFileSync(0, 'utf8').trim(), true);
    } catch {
      console.error('No matching offer');
      process.exitCode = 1;
    }
  } else if (action === 'config' && !flag) {
    console.log(
      JSON.stringify({
        mcpServers: { cross_agent_inbox: { command: process.execPath, args: [__filename, 'serve'] } },
      }),
    );
  } else {
    console.error('Use config, serve, offer --live [--progress], inspect or revoke');
    process.exitCode = 1;
  }
}
module.exports = { offer, claim, handle, mobileHistory };
