'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const childProcess=require('node:child_process');
const {EventEmitter}=require('node:events');
const {PassThrough}=require('node:stream');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const {createCodex}=require('./codex-chat.cjs');
const prefs={model:'example-model',effort:'high'};
const win={skip:process.platform!=='win32'};

// Mock all subprocesses. Tests must never launch Codex, load credentials or
// send prompts, including on a signed-in Windows machine.
function fixture(t) {
  const settings={
    calls:[],login:'Logged in using ChatGPT',
    events:[
      {type:'thread.started',thread_id:'example-thread'},
      {type:'turn.started'},
      {type:'item.completed',item:{type:'reasoning',text:'sensitive'}},
      {type:'item.completed',item:{type:'agent_message',text:'hello'}},
      {type:'turn.completed',usage:{input_tokens:5}}
    ]
  };
  t.mock.method(childProcess,'spawn',(exe,args,options)=>{
    const child=Object.assign(new EventEmitter(),{
      stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough(),kill:()=>{}
    });
    const record={exe,args,options,input:''};
    settings.calls.push(record);
    child.stdin.setEncoding('utf8').on('data',chunk=>{record.input+=chunk;});
    child.stdin.once('end',()=>{
      const auth=args[0]==='login';
      const check=args[0]==='exec';
      const verify=path.basename(exe)==='powershell.exe';
      if(verify)child.stdout.end(path.join(os.tmpdir(),'codex.exe'));
      else if(auth)child.stderr.end(settings.login);
      else if(check)child.stdout.end('--ignore-user-config --ephemeral --no-subagents --no-read-memories --sandbox --web-search --json');
      else child.stdout.end(settings.events.map(e=>JSON.stringify(e)).join('\n'));
      child.emit('close',verify&&settings.invalidSignature?1:0);
    });
    return child;
  });
  return settings;
}

test('local preferences must be explicit and cannot append options',async ()=>{
  for(const value of [undefined,{}, {model:'m'}, {...prefs,model:'--option'},
    {...prefs,effort:'high"\n[tool]'}, {...prefs,exe:'other'}])
    assert.throws(()=>createCodex(value),/explicit/);
  for(const text of ['',null,'bad\0message','x'.repeat(16001)])
    await assert.rejects(createCodex(prefs).run(text),/Invalid Codex message/);
});

test('Codex check verifies signature and login before offering a turn',win,async t=>{
  const f=fixture(t);
  const api=createCodex(prefs);
  assert.deepEqual(await api.check(),{compatible:true,...prefs});
  assert.ok(f.calls[0].args.at(-1).includes('Get-AuthenticodeSignature'));
  f.login='API login';
  await assert.rejects(api.run('test'),/ChatGPT sign-in/);
  f.invalidSignature=true;
  await assert.rejects(api.run('test'),/exit 1/);
  assert.ok(!f.calls.some(c=>c.args.includes('--json')));
});

test('only text crosses stdin and a clean ephemeral environment is used',win,async t=>{
  const f=fixture(t);
  const api=createCodex(prefs);
  const text='private message --option';
  const result=await api.run(text,process.cwd());
  const {input,args,options}=f.calls.at(-1);
  assert.equal(input,text);
  assert.ok(!args.join(' ').includes(text));
  assert.equal(args.at(-1),'-');
  assert.equal(options.shell,false);
  assert.equal(options.cwd,options.env.TEMP);
  assert.notEqual(options.cwd,process.cwd());
  assert.ok(!fs.existsSync(options.cwd));
  assert.equal(args[args.indexOf('--model')+1],prefs.model);
  assert.equal(args[args.indexOf('--sandbox')+1],'read-only');
  assert.equal(args[args.indexOf('--web-search')+1],'disabled');
  for(const arg of ['--ephemeral','--no-subagents','--ignore-user-config','mcp_servers={}',
    'features.shell_tool=false','features.apps=false','features.unified_exec=false',
    'features.plugins=false','features.computer_use=false','forced_login_method="chatgpt"'])
    assert.ok(args.includes(arg));
  assert.ok(!Object.keys(options.env).some(name=>/CODEX|OPENAI|TOKEN|MCP|KEY|CROSS_AGENT/.test(name)));
  assert.equal(result.answer,'hello');
  assert.equal(result.modelEvidence,'requested');
  assert.equal(result.runIdSource,'local');
  assert.ok(!JSON.stringify(result).includes('sensitive'));
  f.events.at(-1).turn_id='server-turn';
  const native=await api.run(text);
  assert.equal(native.runIdSource,'codex');
  assert.equal(native.runId,'server-turn');
});

test('tool events, mismatched turn IDs and partial responses are not deliverable',win,async t=>{
  const f=fixture(t);
  const api=createCodex(prefs);
  const events=f.events;
  f.events=[...events.slice(0,2),{type:'item.started',item:{type:'mcp_tool_call'}},...events.slice(2)];
  await assert.rejects(api.run('test'),/Unexpected/);
  f.events=events.slice(0,-1);
  await assert.rejects(api.run('test'),/incomplete/);
  f.events=events;
  f.events[1].turn_id='first';
  f.events.at(-1).turn_id='other';
  await assert.rejects(api.run('test'),/identity mismatch/);
});
test('reject foreign identities on intermediate items',win,async t=>{
  const f=fixture(t),api=createCodex(prefs);
  f.events[3].thread_id='other';
  await assert.rejects(api.run('test'),/identity mismatch/);
  delete f.events[3].thread_id;
  f.events[3].item.turn_id='other';
  await assert.rejects(api.run('test'),/identity mismatch/);
});
