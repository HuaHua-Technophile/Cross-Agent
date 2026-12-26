#!/usr/bin/env node
'use strict';
// One local invocation consumes one explicitly reviewed OpenAgents event.
// No chat listener, remote command line, model override or automatic reply.
const fs = require('node:fs');
const path = require('node:path');
const {createHash} = require('node:crypto');
const {spawn} = require('node:child_process');
const {createInterface} = require('node:readline');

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

async function verify(input, env, workspace) {
  if (input.workspaceId !== env.CROSS_AGENT_OA_WORKSPACE) throw Error('Unexpected workspace.');
  let after;
  for (let page = 0; page < 20; page++) {
    const result = await workspace({action:'history', thread:input.thread, ...(after ? {after} : {})}, env);
    if (result.workspaceId !== input.workspaceId || result.thread !== input.thread) break;
    const message = result.messages.find(row => row.id === input.eventId);
    if (message) {
      if (message.sender === input.sender && message.text === input.text) return;
      break;
    }
    if (!result.next || after === result.next) break;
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
    if (row.jsonrpc !== '2.0' || row.id !== seq || !row.result) throw Error('Invalid MCP response.');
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
    if (reply.isError || content?.type !== 'text') throw Error('Unconfirmed MCP result.');
    return JSON.parse(content.text);
  } finally {
    clearTimeout(timeout);
    child.stdin.end();
    child.kill();
  }
}

function verifyReceipt({name,args,dir}, result) {
  if(name==='cross_agent_cli_send'){
    const evidence={doubao:'cli-export','trae-cn':'cli-final'}[args.agent];
    if(!evidence||args.cliOnly!==true||result?.requestId!==args.requestId||result.route!=='cli-only'||
      result.desktopVerified!==false||result.nativeDesktopOwned!==false||result.sessionEvidence!==evidence||
      result.model!==args.model||result.modelCheck!=='unverified'||result.modelEvidence!=='requested'||
      !string(result.sessionId)||!string(result.answer)||
      (args.agent==='doubao' ? !/^\d{1,32}$/.test(result.sessionId)||result.thinking!==(args.thinking??null)
        : !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(result.sessionId)||result.sandbox!=='read-only'||result.ephemeral!==true)||
      result.inputSha256!==createHash('sha256').update(args.task).digest('hex')||
      !string(result.workspace)||path.relative(dir,result.workspace)||!path.isAbsolute(result.workspace))
      throw Error('Unconfirmed CLI receipt.');
    return;
  }
  if (result?.requestId !== args.requestId || result.modelCheck !== 'verified' ||
      result.runtimeSettingsCheck === 'mismatch' ||
      !['sessionId','runId','answer','model','workspace'].every(key => string(result[key])) ||
      !path.isAbsolute(result.workspace) || path.relative(dir, result.workspace) !== '' ||
      (args.sessionId && (result.sessionId !== args.sessionId || result.runId === args.after))) {
    throw Error('Unconfirmed native receipt.');
  }
}

async function consumer(argv, input, env = process.env) {
  // Keep the approval and workspace endpoint stable during paginated checks.
  input = {...input};
  env = {...env};
  let call, result, directory, identity;
  try {
    call = plan(argv, input);
    if (call.dir) {
      directory = argv[4];
      identity = fs.statSync(call.dir, {bigint:true});
      if (!identity.isDirectory() || path.relative(call.dir, fs.realpathSync.native(directory))) throw Error();
    }
  } catch {
    throw Error('Check the local command, reviewed event and approval fields. No dispatch.');
  }
  try {
    await verify(input, env, require('./workspace.cjs').workspace);
    // A remote history scan can take several pages. Recheck the exact local
    // directory before starting the MCP host, even if its path is unchanged.
    if (call.dir) {
      const current = fs.statSync(call.dir, {bigint:true});
      if (!current.isDirectory() || current.dev !== identity.dev || current.ino !== identity.ino ||
          path.relative(call.dir, fs.realpathSync.native(call.dir)) ||
          path.relative(call.dir, fs.realpathSync.native(directory))) throw Error();
    }
  } catch {
    throw Error('Cannot verify the reviewed event or local directory. Check workspace, thread, credentials, message and directory. No dispatch.');
  }
  try {
    result = await mcp(call);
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

module.exports = {consumer, plan, verify, verifyReceipt, mcp};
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
