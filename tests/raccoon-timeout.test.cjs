'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const cp=require('node:child_process');
const {randomUUID}=require('node:crypto');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');

test('Raccoon reserves two hours plus teardown time for its subprocess',t=>{
  const temp=fs.mkdtempDisposableSync(path.join(os.tmpdir(),'ca-timeout-'));
  t.after(()=>temp.remove());
  t.mock.method(os,'homedir',()=>temp.path);
  const model='test-model', requests=[];
  let completed;
  t.mock.method(cp,'spawnSync',(_,args,opts)=>{
    requests.push({args,timeout:opts.timeout});
    if(args.includes('--models'))return {status:0,stdout:JSON.stringify({
      items:[{id:model,available:true,thinkingLevels:[],contextWindows:[]}]})};
    if(args.includes('--resolve'))return {status:0,stdout:JSON.stringify({cwd:temp.path})};
    if(completed)return {status:0,stdout:JSON.stringify(completed)};
    return {status:1,stderr:'Error: synthetic interruption'};
  });
  const adapter=require('../packages/raccoon/index.cjs');
  adapter.run('configure',{model,confirmed:true});
  const q={requestId:randomUUID(),title:'Fixture',task:'Example',cwd:temp.path};
  assert.throws(()=>adapter.run('send',q,true),/synthetic interruption/);
  assert.throws(()=>adapter.run('send',q,true),/EEXIST/);
  const asks=requests.filter(r=>r.args.includes('--ask'));
  assert.equal(asks.length,1);
  const {args,timeout}=asks[0];
  assert.equal(args[args.indexOf('--timeout')+1],'7200');
  assert.ok(timeout>=7200*1000+60000);
  completed={model,sessionId:randomUUID(),desktopId:randomUUID(),runId:randomUUID(),listed:true,
    workspace:temp.path,modelCheck:'verified',answer:'ok',status:'complete',runtimeEvidence:{status:'paired'},
    inputSha256:require('node:crypto').createHash('sha256').update(q.task).digest('hex')};
  assert.equal(adapter.run('send',{...q,requestId:randomUUID()},true).status,'complete');
});
test('stdio MCP can answer progress and ping while one Raccoon dispatch is blocked',t=>{
  const temp=fs.mkdtempDisposableSync(path.join(os.tmpdir(),'ca-mcp-reader-'));
  t.after(()=>temp.remove());
  const cwd=temp.path,cli=path.join(cwd,'index.cjs'),adapter=path.join(cwd,'adapters','raccoon');
  fs.mkdirSync(adapter,{recursive:true});
  fs.copyFileSync(require.resolve('../packages/cli/index.cjs'),cli);
  for(const file of ['discovery.cjs','dispatch.cjs'])fs.copyFileSync(require.resolve('../packages/cli/'+file),path.join(cwd,file));
  fs.writeFileSync(path.join(cwd,'package.json'),JSON.stringify({version:'0.0.0'}));
  fs.writeFileSync(path.join(cwd,'desktop.cjs'),"module.exports.environment=()=>({});if(require.main===module)console.log('{}')");
  fs.writeFileSync(path.join(adapter,'package.json'),JSON.stringify({name:'@cross-agent/raccoon',version:'0.0.0'}));
  fs.writeFileSync(path.join(adapter,'index.cjs'),"exports.run=action=>{if(action==='send')Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,200);return {action}}");
  const requestId=randomUUID();
  const call=(id,name,args)=>({jsonrpc:'2.0',id,method:'tools/call',params:{name,arguments:{agent:'raccoon',requestId,...args}}});
  const messages=[call(1,'cross_agent_send',{task:'fixture',title:'test'}),
    {jsonrpc:'2.0',id:2,method:'ping'},call(3,'cross_agent_progress',{}),call(4,'cross_agent_send',{task:'duplicate',title:'test'}),
    call(1,'cross_agent_send',{task:'reused id',title:'test'})];
  const result=cp.spawnSync(process.execPath,[cli,'mcp','--live','--allow-dir',cwd],{
    input:messages.map(x=>JSON.stringify(x)).join('\n')+'\n',encoding:'utf8',timeout:12000,windowsHide:true});
  assert.equal(result.status,0,result.stderr);
  const rows=result.stdout.trim().split('\n').map(x=>JSON.parse(x));
  assert.deepEqual(rows.map(x=>x.id),[2,3,4,null,1]);
  assert.equal(rows[2].error.code,-32000);
  assert.equal(JSON.parse(rows[1].result.content[0].text).action,'progress');
  assert.equal(rows[3].error.code,-32600);
  assert.equal(JSON.parse(rows[4].result.content[0].text).action,'send');
});
