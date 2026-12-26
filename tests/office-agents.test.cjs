'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const cp=require('node:child_process');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {run,checkTools,modelItems}=require('../packages/cli/office-agents.cjs');

function fixture(t, responder) {
  const scratch=fs.mkdtempDisposableSync(path.join(os.tmpdir(),'ca-office-fixture-'));
  t.after(()=>scratch.remove());
  const original=Object.getOwnPropertyDescriptor(process,'platform');
  Object.defineProperty(process,'platform',{value:'win32',configurable:true});
  t.after(()=>Object.defineProperty(process,'platform',original));
  const home=fs.realpathSync.native(scratch.path);
  const programs=path.join(home,'AppData','Local','Programs');
  const keys={SystemRoot:home,OPENAGENTS_WORKSPACE:'not-for-vendor',CROSS_AGENT_OA_TOKEN:'not-for-vendor',ACODE_HOME:home};
  for (const [key,value] of Object.entries(keys)){
    const old=process.env[key];
    process.env[key]=value;
    t.after(()=>{if(old===undefined)delete process.env[key];else process.env[key]=old});
  }
  t.mock.method(os,'homedir',()=>home);
  const calls=[];
  t.mock.method(cp,'spawnSync',(exe,args,opts)=>{
    calls.push({exe,args,opts});
    return responder(exe,args,opts);
  });
  function install(name) {
    const file=path.join(programs,name,'resources','bin',name==='AStudio'?'acode-windows-x64.exe':'qwenwork.exe');
    fs.mkdirSync(path.dirname(file),{recursive:true});
    fs.writeFileSync(file,'fixture');
    return file;
  }
  return {calls,home,install};
}

test('office checks reject live sends, injected commands and alternate credentials before probing', t=>{
  const f=fixture(t,()=>{throw Error('unexpected launch')});
  for(const name of ['qwenwork','astudio']){
    assert.throws(()=>run('send',name,{task:'never submit'},true));
    assert.throws(()=>run('models',name,{},true));
    assert.throws(()=>run('doctor',name,{executable:'caller-controlled'}));
    assert.throws(()=>run('doctor',name,{token:'caller-controlled'}));
    assert.equal(run('doctor',name).installed,false);
  }
  assert.throws(()=>run('models','codex'));
  assert.equal(f.calls.length,0);
});

test('QwenWork rejects unsigned or ambiguous installations before CLI execution',t=>{
  const f=fixture(t,()=>({status:1,stderr:'sensitive internal details'}));
  f.install('QwenWorkCN/2.3.4-12345678');
  assert.equal(run('doctor','qwenwork').compatible,false);
  assert.equal(f.calls.length,1);
  f.install('QwenWorkCN/2.3.5-12345679');
  assert.equal(run('models','qwenwork').reason,'ambiguous-installation');
  assert.equal(f.calls.length,1);
});

test('QwenWork command inventory is not desktop dispatch or an account catalog',t=>{
  const f=fixture(t,(_exe,args)=>({status:0,stdout:args[0]==='-NoProfile'?'verified':
    args[0]==='--help'?'Available Commands:\n  tools   example\n  user    example\n  version example':'qwenwork 0.1.0-abc-client private'}));
  const exe=f.install('QwenWorkCN/2.1.0-10000000');
  const report=run('models','qwenwork');
  assert.equal(report.compatible,true);
  assert.equal(report.dispatchSupported,false);
  assert.equal(report.configured,false);
  assert.deepEqual(report.items,[]);
  assert.deepEqual(report.commands,['tools','user','version']);
  assert(!JSON.stringify(report).includes('private'));
  assert.deepEqual(f.calls.slice(1).map(c=>c.args),[['--version'],['--help']]);
  for(const c of f.calls){
    assert.equal(c.opts.shell,false);
    assert.equal(c.opts.windowsHide,true);
    assert.equal(c.opts.env.OPENAGENTS_WORKSPACE,undefined);
    assert.equal(c.opts.env.CROSS_AGENT_OA_TOKEN,undefined);
    assert.notEqual(c.opts.env.ACODE_HOME,f.home);
    assert(!fs.existsSync(c.opts.cwd));
  }
  assert.equal(f.calls[1].exe,exe);
});

test('AStudio only returns isolated model identifiers and never grants dispatch',t=>{
  const f=fixture(t,()=>({status:0,stdout:JSON.stringify({items:[{id:'test-alpha',available:true,secret:'hidden'}]})}));
  f.install('AStudio');
  const report=run('models','astudio');
  assert.equal(report.compatible,true);
  assert.equal(report.dispatchSupported,false);
  assert.equal(report.nativeDesktopOwned,false);
  assert.equal(report.auth,'unverified');
  assert.deepEqual(report.tools,['codex','codex-reply']);
  assert.equal(report.items[0].available,false);
  assert(!JSON.stringify(report).includes('hidden'));
  assert.deepEqual(f.calls[0].args.slice(1),['--probe-astron','models']);
});

test('AStudio protocol checks reject stale tools, unsafe schemas and incomplete lists',()=>{
  const tool={name:'codex',inputSchema:{properties:{prompt:{},model:{},cwd:{},sandbox:{enum:['read-only']}}}};
  const reply={name:'codex-reply',inputSchema:{properties:{prompt:{},threadId:{}}}};
  assert(checkTools({tools:[tool,reply]}));
  for(const partial of [{nextCursor:'more'}, {next_cursor:'more'}, {isError:true},{error:'failed'}, {success:false}]){
    assert(!checkTools({tools:[tool,reply],...partial}));
    assert.throws(()=>modelItems({data:[],...partial}));
  }
  assert(!checkTools({tools:[{...tool,inputSchema:{properties:{...tool.inputSchema.properties,prompt:'bad'}}},reply]}));
  assert(!checkTools({tools:[tool,tool,reply]}));
  assert(!checkTools({tools:[tool]}));
  tool.inputSchema.properties.sandbox.enum=['workspace-write'];
  assert(!checkTools({tools:[tool,reply]}));
  assert.throws(()=>modelItems({data:[],nextCursor:'next'}));
  for(const id of ['auto','user@example.com','a\nb','bad id'])
    assert.throws(()=>modelItems({data:[{id}]}));
  assert.throws(()=>modelItems({data:[{id:'v1'},{id:'v1'}]}));
  assert.deepEqual(modelItems({data:[],nextCursor:null}),[]);
});

test('QwenWork doctor returns only a bounded CLI login verdict and never queries balances',t=>{
  let next;
  const f=fixture(t,(_exe,args,opts)=>{
    if(args[0]==='user'){
      assert.deepEqual(args,['user','me','--output','json','--timeout','5s']);
      assert.equal(opts.env.USERPROFILE,f.home);
      assert.equal(opts.env.CROSS_AGENT_OA_TOKEN,undefined);
      assert.equal(opts.env.ACODE_HOME,undefined);
      assert.equal(opts.timeout,8000);
      return next;
    }
    return {status:0,stdout:args[0]==='-NoProfile'?'verified':
      args[0]==='--version'?'qwenwork 0.1.0-abc-client fixture':'Commands:\n  user   account\n  tools   tools'};
  });
  f.install('QwenWorkCN/2.1.0-10000000');
  for(const [input,expected] of [
    [{status:1,stderr:'Authentication failed, please login first. private'},'not-logged-in'],
    [{status:1,stderr:'private network unavailable'},'unverified'],
    [{status:1,error:Error('timeout'),stderr:'not logged in'},'unverified'],
    [{status:0,stdout:'{"data":{"userId":"private"}}'},'logged-in'],
    [{status:0,stdout:'{"data":{"userId":"private","success":false}}'},'unverified'],
    [{status:0,stdout:'{"data":{"id":"private","error":"denied"}}'},'unverified'],
    [{status:0,stdout:'{"data":{"id":"private","code":401}}'},'unverified'],
    [{status:0,stdout:'{"data":{"id":"private","isLoggedIn":false}}'},'unverified'],
    [{status:0,stdout:'{"status":"expired","data":{"id":"private"}}'},'unverified'],
    [{status:0,stdout:'{"data":null,"id":"private"}'},'unverified'],
    [{status:0,stdout:'{"success":false,"id":"private"}'},'unverified'],
    [{status:0,stdout:'{"code":401,"id":"private"}'},'unverified'],
    [{status:0,stdout:'private'},'unverified']
  ]){
    next=input;
    const report=run('doctor','qwenwork');
    assert.equal(report.cliAuth,expected);
    assert.equal(report.auth,'unverified');
    assert.equal(report.dispatchSupported,false);
    assert(!JSON.stringify(report).includes('private'));
  }
});

test('AStudio doctor filters helper output and distinguishes CLI login from desktop status',t=>{
  let state;
  const f=fixture(t,(_exe,args)=>{
    assert.deepEqual(args.slice(1),['--probe-astron','doctor']);
    return {status:0,stdout:JSON.stringify({auth:state,identity:'private'})};
  });
  f.install('AStudio');
  for(state of ['logged-in','not-logged-in','unverified','private']){
    const report=run('doctor','astudio');
    assert.equal(report.cliAuth,state==='private'?'unverified':state);
    assert.equal(report.auth,'unverified');
    assert.equal(report.dispatchSupported,false);
    assert(!JSON.stringify(report).includes('private'));
  }
});
