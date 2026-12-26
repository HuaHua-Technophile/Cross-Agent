'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {PassThrough}=require('node:stream');
const {EventEmitter}=require('node:events');
const {queryReadiness}=require('../packages/cli/coding-agents.cjs');

// Synthetic app-server transcript. No actual CLI or Windows setup is invoked.
function probe(response,{platform='windows',exit=0}={}){
  const child=Object.assign(new EventEmitter(),{stdout:new PassThrough(),stdin:new PassThrough()});
  const messages=[];
  let closed=false;
  const close=code=>{
    if(closed)return;
    closed=true;
    queueMicrotask(()=>child.emit('close',code));
  };
  child.kill=()=>close(null);
  child.stdin.on('finish',()=>close(exit));
  child.stdin.on('data',chunk=>{
    const message=JSON.parse(chunk);
    messages.push(message);
    if(message.method==='initialized')return;
    const frame=message.id===1
      ?{id:1,result:{platformFamily:platform,platformOs:platform,traeHome:'sensitive'}}
      :response;
    queueMicrotask(()=>child.stdout.write(JSON.stringify(frame)+'\n'));
  });
  return {messages,result:queryReadiness(child)};
}

test('TRAE Windows readiness uses a read-only RPC and returns only setup facts',async()=>{
  for(const status of ['notConfigured','ready','updateRequired']){
    const record={status,setupComplete:status==='ready',supportsPermissionProfile:true};
    const {messages,result}=probe({id:2,result:{...record,account:'sensitive'}});
    assert.deepEqual(await result,record);
    assert.deepEqual(messages.map(x=>x.method),['initialize','initialized','windowsSandbox/readiness']);
    assert.equal(messages[2].params,null);
    assert(!JSON.stringify(messages).includes('sensitive'));
  }
});
test('readiness rejects malformed replies, reverse requests, wrong platforms and unsuccessful exit',async()=>{
  const ready={status:'ready',setupComplete:true};
  for(const frame of [
    {id:1,result:ready},{id:2,result:ready,error:{}},{id:2,method:'unexpected'},
    ...[{status:'unknown'},{setupComplete:'false'},{supportsPermissionProfile:1},
      {isError:true},{success:false},{success:'false'},{cancelled:true},{exitCode:1},
      {error:'sensitive'}].map(change=>({id:2,result:{...ready,...change}}))
  ]){
    await assert.rejects(probe(frame).result,/unconfirmed/);
  }
  for(const options of [{platform:'linux'},{exit:1}]){
    await assert.rejects(probe({id:2,result:ready},options).result,/unconfirmed/);
  }
});

test('doctor distinguishes a signed executable from a safe sandbox without disclosing app-server data',
  {skip:process.platform!=='win32'},t=>{
    const cp=require('node:child_process'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
    const {run}=require('../packages/cli/coding-agents.cjs');
    const temp=fs.mkdtempDisposableSync(path.join(os.tmpdir(),'ca-trae-user-'));
    const home=fs.realpathSync.native(temp.path),prior=process.env.USERPROFILE;
    t.after(()=>{process.env.USERPROFILE=prior;temp.remove()});
    process.env.USERPROFILE=home;
    t.mock.method(os,'homedir',()=>home);
    const app=path.join(home,'AppData','Local','Programs','TraeCLI','bin','traex.exe');
    fs.mkdirSync(path.dirname(app),{recursive:true});
    fs.writeFileSync(app,'fixture');
    let status='notConfigured',work;
    t.mock.method(cp,'spawnSync',(file,args,opts)=>{
      if(file===process.execPath){
        assert.equal(args[1],'--trae-readiness');
        assert.equal(opts.input,'');
        work=opts.cwd;
        return {status:0,stdout:JSON.stringify({status,setupComplete:status==='ready',sensitive:'hidden'})};
      }
      return {status:0,stdout:file===app?'traecli 0.225.0':''};
    });
    const blocked=run('doctor','trae-cn');
    assert.equal(blocked.compatible,true);
    assert.equal(blocked.dispatchSupported,false);
    assert.equal(blocked.reason,'sandbox-unavailable');
    assert.equal(blocked.windowsSandbox.status,'notConfigured');
    assert(!JSON.stringify(blocked).includes('hidden'));
    assert(!fs.existsSync(work));
    status='updateRequired';
    assert.equal(run('doctor','trae-cn').sessionReady,false);
    status='ready';
    assert.equal(run('doctor','trae-cn').sessionReady,null);
    status='private';
    assert.equal(run('doctor','trae-cn').windowsSandbox.status,'unverified');
  });
