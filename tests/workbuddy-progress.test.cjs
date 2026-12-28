'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),cp=require('node:child_process');
const {randomUUID}=require('node:crypto');

test('WorkBuddy progress binds the input, model and previous turn without exposing the desktop record',t=>{
  const tmp=fs.mkdtempDisposableSync(path.join(os.tmpdir(),'wb-progress-'));
  t.after(()=>tmp.remove());
  const cwd=fs.realpathSync.native(tmp.path);
  t.mock.method(os,'homedir',()=>cwd);
  const requestId=randomUUID(),sessionId=randomUUID(),id=requestId.replaceAll('-','');
  const base=path.join(cwd,'AppData','Local','Cross-Agent','oss-workbuddy','receipts');
  fs.mkdirSync(base,{recursive:true});
  const binding={desktopId:sessionId,requestId:id,after:null,inputSha256:'a'.repeat(64),model:'fixture'};
  fs.writeFileSync(path.join(base,id+'.json'),JSON.stringify(binding));
  const row={...binding,previous:null,origin:'workspace',status:'running',runId:'b'.repeat(32),updated:100,
    progress:{total:4,results:3,messages:2,detail:'private'},answer:'private'};
  t.mock.method(cp,'spawnSync',(_,args)=>{
    assert.deepEqual(args.slice(-4),['--progress',sessionId,'--project',cwd]);
    return {status:0,stdout:JSON.stringify(row)};
  });
  const {execute,server}=require('../packages/cli/index.cjs');
  const read=()=>execute('progress','workbuddy',{cwd,requestId});
  assert.equal(read().progress.total,4);
  assert.throws(()=>execute('progress','workbuddy',{cwd,sessionId,after:'other'}));
  assert.throws(()=>execute('progress','workbuddy',{cwd,requestId,sessionId:randomUUID()}));
  for(const [key,value] of Object.entries({inputSha256:'other',model:'other',previous:row.runId,status:'private',origin:'released'})){
    const old=row[key];row[key]=value;assert.throws(read);row[key]=old;
  }
  const rpc=server({live:true,cwd});
  const res=rpc({id:1,jsonrpc:'2.0',method:'tools/call',params:{name:'cross_agent_progress',arguments:{agent:'workbuddy',requestId}}});
  assert.deepEqual(JSON.parse(res.result.content[0].text),{sessionId,runId:row.runId,status:'running',updated:100,
    progress:{source:'workbuddy-history',total:4,results:3,messages:2}});
});

test('MCP binds writes to a fresh workspace decision, keeps polling and notifies only the original token',t=>{
  const tmp=fs.mkdtempDisposableSync(path.join(os.tmpdir(),'wb-reader-'));
  t.after(()=>tmp.remove());
  const cwd=fs.realpathSync.native(tmp.path),adapter=path.join(cwd,'adapters','workbuddy');
  fs.mkdirSync(adapter,{recursive:true});
  for(const name of ['index.cjs','discovery.cjs','dispatch.cjs'])
    fs.copyFileSync(require.resolve('../packages/cli/'+name),path.join(cwd,name));
  fs.writeFileSync(path.join(cwd,'package.json'),JSON.stringify({version:'0.0.0'}));
  fs.writeFileSync(path.join(cwd,'desktop.cjs'),"exports.environment=()=>({});if(require.main===module)console.log('{}')");
  fs.writeFileSync(path.join(adapter,'package.json'),JSON.stringify({name:'@cross-agent/workbuddy',version:'0.0.0'}));
  fs.writeFileSync(path.join(adapter,'index.cjs'),"exports.run=action=>{if(action==='send')Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,800);return {action,status:'running',progress:{total:3,results:2,messages:1}}}");
  const requestId=randomUUID();
  const call=(id,name,extra={})=>({jsonrpc:'2.0',id,method:'tools/call',params:{name,arguments:{agent:'workbuddy',...extra}}});
  const send=id=>call(id,'cross_agent_send',{requestId,task:'fixture',title:'test'});
  const live=send(4);
  live.params._meta={progressToken:0};
  const messages=[call(1,'cross_agent_wake'),call(2,'cross_agent_configure',{model:'m',confirmed:true}),send(3),live,
    call(5,'cross_agent_progress',{requestId}),send(6),{id:7,jsonrpc:'2.0',method:'ping'}];
  const script="const timer=setInterval;global.setInterval=(fn,n)=>timer(fn,100);let checks=0;"+
    "const cwd=process.cwd(),{dev,ino}=require('fs').statSync(cwd,{bigint:true});"+
    "require('./index.cjs').main(['mcp','--live','--allow-dir',cwd],{dev,ino,recheck(){return ++checks===4}});"+
    "process.on('exit',()=>{if(checks!==5)process.exitCode=1})";
  const r=cp.spawnSync(process.execPath,['-e',script],{cwd,encoding:'utf8',windowsHide:true,timeout:12000,
    input:messages.map(m=>JSON.stringify(m)).join('\n')+'\n'});
  assert.equal(r.status,0,r.stderr);
  const rows=r.stdout.trim().split('\n').map(x=>JSON.parse(x));
  assert.deepEqual(rows.map(x=>x.id),[1,2,3,5,6,7,undefined,4]);
  for(const r of rows.slice(0,4))assert.equal(r.result.isError,true);
  assert.equal(rows[4].error.code,-32000);
  assert.equal(rows[6].method,'notifications/progress');
  assert.equal(rows[6].params.progressToken,0);
  assert.equal(rows[6].params.progress,1);
  assert.match(rows[6].params.message,/tool calls 3/);
});
