#!/usr/bin/env node
'use strict';
// One local invocation consumes one explicitly reviewed OpenAgents event.
// No chat listener, remote command line, model override or automatic reply.
const fs = require('node:fs');
const path = require('node:path');
const {createHash} = require('node:crypto');
const {spawn} = require('node:child_process');
const {createInterface} = require('node:readline');

const workspaceApi = require('./workspace.cjs');
const {hostPath} = require('./host-path.cjs');
const protocolVersion = '2025-06-18';
const string = value => typeof value === 'string' && value.trim() && !value.includes('\0');

function plan(argv, input) {
  const [action, agent, live, flag, dir] = argv;
  const send = action === 'send';
  const keys = ['workspaceId', 'thread', 'eventId', 'sender', 'text'];
  const cliOnly=['doubao','trae-cn'].includes(agent);
  const desktop=['workbuddy','raccoon'].includes(agent);
  if (!(desktop||cliOnly||['astudio','qwenwork','codearts'].includes(agent)) || !['doctor', 'models', 'send'].includes(action) ||
      !keys.every(key => string(input?.[key])) || input.text.length > 12000) {
    throw Error('Supply an agent and a reviewed workspaceId, thread, eventId, sender and text.');
  }
  const args = {agent};
  if (send) {
    if ((!desktop&&!cliOnly)||(!cliOnly&&argv.length !== 5) || live !== '--live' || flag !== '--allow-dir' || !path.isAbsolute(dir) ||
        !fs.statSync(dir).isDirectory() || input.confirmed !== true) {
      throw Error('Dispatch requires --live --allow-dir ABSOLUTE_PATH and local confirmed:true.');
    }
    keys.push('confirmed');
    if(cliOnly){
      if(![8,10].includes(argv.length)||argv[5]!=='--cli-only'||argv[6]!=='--model'||
        !string(argv[7])||!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(argv[7])||/^(auto|9)$/i.test(argv[7]))
        throw Error('Require explicit CLI-only approval and local model.');
      Object.assign(args,{model:argv[7],cliOnly:true});
      if(argv.length===10){
        if(agent!=='doubao'||argv[8]!=='--thinking'||!['none','minimal','low','medium','high','xhigh','max'].includes(argv[9]))throw Error('Invalid CLI effort.');
        args.thinking=argv[9];
      }
    } else if (Object.hasOwn(input, 'sessionId') || Object.hasOwn(input, 'after')) {
      if (!string(input.sessionId) || !string(input.after)) throw Error('Require sessionId and after.');
      keys.push('sessionId', 'after');
      Object.assign(args, {sessionId:input.sessionId, after:input.after});
    } else {
      if (!string(input.title) || input.title.length > 64) throw Error('Require a short local title.');
      keys.push('title');
      args.title = input.title;
    }
    // Keep the same adapter reservation even after retries or message edits.
    const hash = createHash('sha256').update(JSON.stringify([
      'cross-agent/openagents', input.workspaceId, input.thread, input.eventId, agent
    ])).digest().subarray(0, 16);
    hash[6] = (hash[6] & 15) | 128;
    hash[8] = (hash[8] & 63) | 128;
    args.requestId = hash.toString('hex').replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
    args.task = input.text;
  } else if (argv.length !== 2 || input.text !== action + ' ' + agent) {
    throw Error('Read-only events must exactly match the local action and agent.');
  }
  if (Object.keys(input).some(key => !keys.includes(key))) throw Error('Unexpected approval fields.');
  return {name:send&&cliOnly?'cross_agent_cli_send':'cross_agent_' + action, args, dir:send ? fs.realpathSync.native(dir) : null};
}

async function verify(input, env, workspace, replies = []) {
  if (input.workspaceId !== env.CROSS_AGENT_OA_WORKSPACE) throw Error('Unexpected workspace.');
  const pending = new Map([input,...replies].map(item=>[item.eventId,item]));
  if (pending.size !== replies.length+1) throw Error('Ambiguous workspace event. No dispatch.');
  let after;
  const seen = new Set(), cursors = new Set(), rawIds = new Set();
  for (let page = 0; page < 20; page++) {
    const result = await workspace({action:'history', thread:input.thread, ...(after ? {after} : {})}, env, rawIds);
    if (result.workspaceId !== input.workspaceId || result.thread !== input.thread || !Array.isArray(result.messages)) break;
    for (const row of result.messages) {
      if (!string(row?.id) || seen.has(row.id.toLowerCase())) throw Error('Ambiguous workspace event. No dispatch.');
      seen.add(row.id.toLowerCase());
      const expected = pending.get(row.id);
      if (!expected) continue;
      if (row.sender !== expected.sender || row.text !== expected.text)
        throw Error('Reviewed event missing or changed. No dispatch.');
      pending.delete(row.id);
    }
    // A later page can contradict an earlier match. A bounded scan that did
    // not reach the end must never authorize dispatch.
    if (result.next===undefined && !pending.size) return;
    if (!string(result.next) || cursors.has(result.next)) break;
    cursors.add(result.next);
    after = result.next;
  }
  throw Error('Reviewed event missing or changed. No dispatch.');
}

async function mcp({name, args, dir}) {
  const cli = hostPath();
  const timeoutMs = !dir ? 65000 : args?.agent === 'raccoon'
    ? require(path.join(path.dirname(cli),'desktop.cjs')).raccoonSendTimeoutMs + 60000 : 960000;
  const env = require(path.join(path.dirname(cli),'desktop.cjs')).environment();
  const child = spawn(process.execPath, [cli, 'mcp', ...(dir ? ['--live', '--allow-dir', dir] : []),
    ...(dir&&name==='cross_agent_cli_send'?['--allow-cli-only']:[])],
    {env, windowsHide:true, stdio:['pipe', 'pipe', 'ignore']});
  const lines = createInterface({input:child.stdout})[Symbol.asyncIterator]();
  const timeout = setTimeout(() => child.kill(), timeoutMs);
  child.on('error', () => child.stdout.destroy());
  child.stdin.on('error', () => child.kill());
  let seq = 0;
  function write(msg) {
    child.stdin.write(JSON.stringify({jsonrpc:'2.0', ...msg}) + '\n');
  }
  async function request(method, params) {
    write({id:++seq, method, params});
    const {value, done} = await lines.next();
    if (done) throw Error('MCP closed before confirmation.');
    const row = JSON.parse(value);
    if (row?.jsonrpc !== '2.0' || row.id !== seq || Object.hasOwn(row,'error') ||
        !row.result || typeof row.result!=='object' || Array.isArray(row.result)) throw Error('Invalid MCP response.');
    return row.result;
  }
  try {
    const hello = await request('initialize', {
      protocolVersion, capabilities:{}, clientInfo:{name:'cross-agent-openagents', version:'1'}
    });
    if (hello.protocolVersion !== protocolVersion || hello.serverInfo?.name !== 'cross-agent') {
      throw Error('Unexpected MCP server.');
    }
    write({method:'notifications/initialized'});
    const tools = (await request('tools/list', {})).tools.map(tool => tool.name);
    if (!dir && tools.some(tool => !['cross_agent_doctor','cross_agent_models','cross_agent_discover'].includes(tool))) {
      throw Error('Unexpected write capability.');
    }
    if (!name) return tools;
    if (!tools.includes(name)) throw Error('Unavailable MCP tool.');
    const reply = await request('tools/call', {name, arguments:args});
    const content = reply.content?.[0];
    if(reply.isError&&name==='cross_agent_cli_send'&&args.agent==='trae-cn'&&
       /^TRAE ACP (sandbox-unavailable|workspace-not-trusted|authentication-required|timeout|model-unconfirmed|unconfirmed)\. No prompt sent\.$/.test(content?.text))
      throw Object.assign(Error(content.text),{code:'PREFLIGHT_BLOCKED'});
    if ((reply.isError!==undefined&&reply.isError!==false) || reply.error || reply.success===false ||
        !Array.isArray(reply.content) || reply.content.length!==1 || content?.type !== 'text' ||
        !string(content.text)) throw Error('Unconfirmed MCP result.');
    return JSON.parse(content.text);
  } finally {
    clearTimeout(timeout);
    child.stdin.end();
    child.kill();
  }
}

function verifyReceipt({name,args,dir}, result) {
  if (!result || typeof result!=='object' || Array.isArray(result) ||
      result.error || result.isError || result.is_error || result.success===false ||
      result.canceled || result.cancelled ||
      [result.exitCode,result.exit_code].some(v=>v!=null&&v!==0) ||
      ['permission_denials','permissionDenials'].some(k=>Object.hasOwn(result,k)&&
        (!Array.isArray(result[k])||result[k].length)) ||
      ['status','stop_reason','stopReason','finish_reason','finishReason'].some(k=>
        Object.hasOwn(result,k)&&!['complete','completed','success','succeeded','finished','done','stop','end_turn'].includes(result[k])) ||
      (result.agent!==undefined&&result.agent!==args.agent) ||
      (result.target!==undefined&&result.target!==args.agent) ||
      result.runtimeSettingsCheck==='mismatch')throw Error('Conflicting task receipt.');
  if(name==='cross_agent_cli_send'){
    const evidence={doubao:'cli-export','trae-cn':'cli-final'}[args.agent];
    if(!['doubao','trae-cn'].includes(args.agent)||!evidence||args.cliOnly!==true||result?.requestId!==args.requestId||result.route!=='cli-only'||
      result.desktopVerified!==false||result.nativeDesktopOwned!==false||result.sessionEvidence!==evidence||
      result.model!==args.model||result.modelCheck!=='unverified'||result.modelEvidence!=='requested'||
      !string(result.sessionId)||!string(result.answer)||
      (args.agent==='doubao' ? !/^\d{1,32}$/.test(result.sessionId)||result.thinking!==(args.thinking??null)
        : !workspaceApi.isId(result.sessionId)||result.sandbox!=='read-only'||result.ephemeral!==true)||
      result.inputSha256!==createHash('sha256').update(args.task).digest('hex')||
      !string(result.workspace)||path.relative(dir,result.workspace)||!path.isAbsolute(result.workspace))
      throw Error('Unconfirmed CLI receipt.');
    return;
  }
  if (name!=='cross_agent_send'||!['workbuddy','raccoon'].includes(args.agent)||
      result.route==='cli-only'||result.requestId !== args.requestId || result.modelCheck !== 'verified' ||
      (args.model!==undefined&&result.model!==args.model)||
      !['sessionId','runId','answer','model','workspace'].every(key => string(result[key])) ||
      !path.isAbsolute(result.workspace) || path.relative(dir, result.workspace) !== '' ||
      (args.sessionId && (result.sessionId !== args.sessionId || result.runId === args.after))) {
    throw Error('Unconfirmed native receipt.');
  }
}

function bindDirectory(directory,dir) {
  const identity=fs.statSync(dir,{bigint:true});
  return function bound(){
    const current=fs.statSync(dir,{bigint:true});
    if(!identity.isDirectory()||!current.isDirectory()||current.dev!==identity.dev||current.ino!==identity.ino||
       path.relative(dir,fs.realpathSync.native(dir))||path.relative(dir,fs.realpathSync.native(directory)))
      throw Error('Authorized directory changed');
  };
}

async function consumer(argv, input, env = process.env) {
  // Keep the approval and workspace endpoint stable during paginated checks.
  input = {...input};
  env = {...env};
  let call, result, bound;
  try {
    call = plan(argv, input);
    if (call.dir) {
      bound=bindDirectory(argv[4],call.dir);
      bound();
    }
  } catch {
    throw Error('Check the local command, reviewed event and approval fields. No dispatch.');
  }
  try {
    await verify(input, env, workspaceApi.workspace);
    // A remote history scan can take several pages. Recheck the exact local
    // directory before starting the MCP host, even if its path is unchanged.
    bound?.();
  } catch {
    throw Error('Cannot verify the reviewed event or local directory. Check workspace, thread, credentials, message and directory. No dispatch.');
  }
  try {
    result = await mcp(call);
    bound?.();
    if (call.dir) verifyReceipt(call, result);
  } catch (error) {
    if(error.code==='PREFLIGHT_BLOCKED')throw error;
    if (call.dir) throw Error('Unconfirmed request ' + call.args.requestId +
      '. Check adapter preferences, receipt and native history. Do not resubmit.');
    throw Error('Read-only check failed. Check the local adapter and client.');
  }
  return {workspaceId:input.workspaceId, thread:input.thread, eventId:input.eventId,
    tool:call.name, agent:call.args.agent, result};
}

module.exports = {consumer, plan, verify, verifyReceipt, mcp, bindDirectory};
if (require.main === module) {
  (async () => {
    let input;
    try { input = JSON.parse(fs.readFileSync(0,'utf8').replace(/^\uFEFF/, '')); }
    catch { throw Error('Supply one JSON approval on stdin.'); }
    console.log(JSON.stringify(await consumer(process.argv.slice(2), input)));
  })().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
