'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const cp=require('node:child_process');
const {EventEmitter}=require('node:events');
const {PassThrough}=require('node:stream');
const {randomUUID}=require('node:crypto');
const {validate,envForChild,locations,exclusive}=require('./chat-host.cjs');

const cfg={version:1,live:true,agents:['raccoon'],port:17842,limit:4};
function fixture(t) {
  const dir=fs.mkdtempDisposableSync(path.join(os.tmpdir(),'ca-host-'));
  t.after(()=>dir.remove());
  return locations(path.join(dir.path,'chat-app'));
}

test('live chat settings require local consent, installed products and valid bounds',()=>{
  assert.deepEqual(validate(cfg,['raccoon']),cfg);
  assert.throws(()=>validate(cfg,['workbuddy']));
  for(const change of [
    {live:false},{version:0},{port:1023},{port:65536},{port:1024.5},{port:'17842'},
    {limit:0},{limit:7},{agents:[]},{agents:['shell']},{agents:['codex']},
    {agents:['workbuddy','workbuddy']},{codex:{}},{endpoint:'https://example.invalid'}
  ]) assert.throws(()=>validate({...cfg,...change}));
});

test('child environment prioritizes the managed Python and Node, without host secrets',t=>{
  const paths=fixture(t);
  const keys=['CODEX_THREAD_ID','CROSS_AGENT_OA_TOKEN','OPENAI_API_KEY','NODE_OPTIONS','PYTHONPATH'];
  const saved=keys.map(k=>process.env[k]);
  try{
    for(const key of keys)process.env[key]=randomUUID();
    const env=envForChild(paths);
    for(const key of keys)assert.equal(env[key],undefined);
    assert.deepEqual(env.PATH.split(path.delimiter).slice(0,2),
      [path.dirname(paths.python),path.dirname(process.execPath)]);
  }finally{
    keys.forEach((key,i)=>{if(saved[i]===undefined)delete process.env[key];else process.env[key]=saved[i]});
  }
});

test('only one worker can own a chat installation at a time',async t=>{
  const paths=fixture(t);
  await exclusive(paths,'worker',async()=>{
    await assert.rejects(exclusive(paths,'worker',async()=>assert.fail()),/already running/);
  });
  assert.equal(await exclusive(paths,'worker',async()=>true),true);
});

// Replace the backend process before importing the host. No actual server, user profile,
// model, desktop or browser is involved, even if all three clients are installed.
for(const phase of ['backend','workspace','preflight']){
  test('startup failure is isolated at '+phase,async t=>{
    const paths=fixture(t);
    const sdk=path.join(paths.app,'engine/connector/src/workspace-client.js');
    fs.mkdirSync(path.dirname(sdk),{recursive:true});
    fs.mkdirSync(paths.data);
    fs.writeFileSync(sdk,'module.exports={}');
    const workspaceId=randomUUID(),token=randomUUID();
    const before=JSON.stringify({workspaceId,token});
    fs.writeFileSync(paths.profile,before);
    let resolutions=0,checks=0;
    require(sdk).WorkspaceClient=class {
      async resolveToken(value) {
        resolutions++;
        return {workspace_id:phase==='workspace'||value!==token?randomUUID():workspaceId};
      }
    };
    const child=Object.assign(new EventEmitter(),{pid:123,stdin:new PassThrough(),stdout:new PassThrough()});
    child.stdin.once('finish',()=>child.emit('close',0));
    t.mock.method(cp,'spawn',()=>{
      process.nextTick(()=>{
        // A port conflict exits before the readiness marker. Never send a token to the occupant.
        if(phase==='backend')child.emit('close',1);
        else child.stdout.write('CROSS_AGENT_CHAT_READY\n');
      });
      return child;
    });
    const mod=require.resolve('./chat-host.cjs'),previous=require.cache[mod],exit=process.exitCode;
    delete require.cache[mod];
    try{
      const {serve}=require(mod);
      await serve(paths,cfg,{desktop:{async check(){checks++;return false}}});
      assert.equal(process.exitCode,1);
      assert.equal(resolutions,phase==='backend'?0:1);
      assert.equal(checks,phase==='preflight'?1:0);
      assert.equal(fs.readFileSync(paths.profile,'utf8'),before);
      const failure=JSON.parse(fs.readFileSync(paths.failure,'utf8'));
      assert.equal(failure.phase,phase);
      assert.deepEqual(Object.keys(failure).sort(),['at','phase']);
      assert.equal(fs.existsSync(paths.state),false);
      assert.equal(child.stdin.writableEnded,true);
    }finally{
      process.exitCode=exit;
      require.cache[mod]=previous;
      delete require.cache[sdk];
    }
  });
}
test('configuration wizard discovers each catalog and cancels before changing preferences',async t=>{
  const p=fixture(t);
  fs.mkdirSync(p.data);
  const products=['workbuddy','raccoon','codex'];
  const file=require.resolve('./chat-setup.cjs');
  const previous=require.cache[file];
  delete require.cache[file];
  t.after(()=>{delete require.cache[file];if(previous)require.cache[file]=previous});
  const stored=[];
  t.mock.method(cp,'execFileSync',(exe,args,options)=>{
    assert.equal(exe,process.execPath);
    assert.equal(args[0],p.cli);
    assert.equal(options.env.PATH.split(path.delimiter)[0],path.dirname(p.python));
    if(args[1]==='models')return JSON.stringify({items:[{id:'local',available:true,
      thinkingLevels:['high'],contextWindows:[100]}]});
    assert.equal(args[1],'configure');
    stored.push([args[2],JSON.parse(options.input)]);
  });
  t.mock.method(require('./desktop-host.cjs'),'wake',async()=>({running:true}));
  t.mock.method(require('./codex-chat.cjs'),'catalog',async()=>[{model:'sample',contextWindow:100,efforts:['low']}]);
  const inputs=[];
  t.mock.method(require('node:readline/promises'),'createInterface',()=>({
    question:async()=>inputs.shift(),close(){}
  }));
  t.mock.method(console,'log',()=>{});
  const {configure}=require(file);
  const answers=['18400','3','1','1','1','1','1','1','1','1'];
  inputs.push(...answers,'n');
  await assert.rejects(configure(p,products),/cancelled/);
  assert.equal(stored.length,0);
  assert.equal(fs.existsSync(p.settings),false);
  inputs.push(...answers,'y');
  await configure(p,products);
  assert.equal(inputs.length,0);
  assert.deepEqual(stored.map(x=>x[0]),products.slice(0,2));
  assert.deepEqual(stored[0][1],{model:'local',thinking:'high',contextWindow:100,confirmed:true});
  const config=JSON.parse(fs.readFileSync(p.settings));
  assert.deepEqual(config,{port:18400,limit:3,agents:products,codex:{model:'sample',effort:'low'},live:true,version:1});
});
