'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),cp=require('node:child_process');
const {randomUUID}=require('node:crypto');
const {run}=require('../packages/cli/doubao.cjs');
const windows={skip:process.platform!=='win32'};

function fixture(t){
  const tmp=fs.mkdtempDisposableSync(path.join(os.tmpdir(),'ca-doubao-'));
  const cwd=fs.realpathSync.native(tmp.path);
  const original=process.env.USERPROFILE;
  t.after(()=>{process.env.USERPROFILE=original;tmp.remove()});
  process.env.USERPROFILE=cwd;
  t.mock.method(os,'homedir',()=>cwd);
  const dir=path.join(cwd,'AppData','Local','doubao_cli','app','current');
  fs.mkdirSync(dir,{recursive:true});
  const exe=path.join(dir,'doubao.exe');
  fs.writeFileSync(exe,'fixture only');
  const task='only this prompt',model='specific-model';
  const q={cwd,task,model,requestId:randomUUID(),thinking:'high'};
  const f={q,sends:0,models:[{id:'9',name:'Auto',efforts:['low']},{id:model,name:'Specific',efforts:['high']}],
    row:{type:'result',subtype:'success',is_error:false,session_id:'12345',result:{type:'text',content:'answer'},log_id:'private'},
    history:[{query:task,response:'answer'}]};
  const success=value=>({status:0,stdout:typeof value==='string'?value:JSON.stringify(value)});
  t.mock.method(cp,'spawnSync',(file,args,opts)=>{
    if(file!==exe)return f.unsigned?{status:1}:success('');
    if(args[0]==='--version')return success('doubao '+(f.version||'2.41.1'));
    if(args[0]==='model'){
      f.onCatalog?.();
      return success({type:'result',subtype:'success',is_error:false,result:{type:'model_list',models:f.models}});
    }
    if(args[0]==='--export'){
      assert.deepEqual(args,['--export','12345']);
      return success(f.history);
    }
    f.sends++;
    assert.equal(opts.shell,false);
    assert.equal(opts.input,task);
    assert.deepEqual(args,['-C',q.cwd,'--model',model,'--effort','high','--permission-mode','ask_always','--json','-p','-']);
    return success(f.row);
  });
  return f;
}

test('Doubao CLI refuses implicit dispatch, unscoped requests and model fallbacks',()=>{
  assert.throws(()=>run('send',{}),/--live/);
  assert.throws(()=>run('send',{task:'test',model:'auto',cwd:'.',requestId:randomUUID()},true),/absolute/);
  for(const key of ['sessionId','title','project','after','remember','contextWindow','permissionMode'])
    assert.throws(()=>run('send',{[key]:true},true),/Unsupported/);
});

test('Doubao doctor verifies installer identity and refuses untested versions',windows,t=>{
  const f=fixture(t);
  assert.equal(run('doctor').compatible,true);
  f.version='unknown';
  assert.throws(()=>run('models'),/signed/);
  f.unsigned=true;
  assert.equal(run('doctor').compatible,false);
  assert.equal(f.sends,0);
});

test('Doubao selects explicit catalog IDs, verifies the same session and deduplicates retries',windows,t=>{
  const f=fixture(t);
  assert.deepEqual(run('models').items.map(x=>x.id),[f.q.model]);
  for(const change of [{model:'9'},{model:'Specific'},{thinking:'low'},{model:'auto'}])
    assert.throws(()=>run('send',{...f.q,...change},true),/Unsupported/);
  const r=run('send',f.q,true);
  assert.equal(r.sessionEvidence,'cli-export');
  assert.equal(r.sessionId,'12345');
  assert.equal(r.answer,'answer');
  assert.equal(r.modelCheck,'unverified');
  assert.equal(r.desktopVerified,false);
  assert(!JSON.stringify(r).includes('private'));
  assert.throws(()=>run('send',f.q,true),/reserve/);
  assert.equal(f.sends,1);
});

test('Doubao preserves uncertain reservations and never leaks CLI diagnostics',windows,t=>{
  const f=fixture(t);
  for(const change of [{is_error:true},{permission_denials:[{prompt:'private'}]},{session_id:null},{model_id:'other'}]){
    f.q.requestId=randomUUID();
    const saved=f.row;
    f.row={...saved,...change};
    assert.throws(()=>run('send',f.q,true),e=>/Do not resubmit/.test(e.message)&&!e.message.includes('private'));
    assert.throws(()=>run('send',f.q,true),/reserve/);
    f.row=saved;
  }
  f.q.requestId=randomUUID();
  f.history[0].query='other';
  assert.throws(()=>run('send',f.q,true),/Do not resubmit/);
  assert.equal(f.sends,5);
});

test('Doubao rejects contradictory nested task and history receipts',windows,t=>{
  const f=fixture(t),good=f.row;
  const failures=[{is_error:true},{isError:true},{success:false},{error:'private detail'},
    {success:0},{success:null},{success:'false'},
    {status:'failed'},{stop_reason:'cancelled'},{finishReason:'interrupted'},
    {permission_denials:[{}]},{permission_denials:{}},{session_id:'666'},{model_id:'switched'}];
  for(const change of failures){
    f.q.requestId=randomUUID();
    f.row={...good,result:{...good.result,...change}};
    assert.throws(()=>run('send',f.q,true),e=>/Do not resubmit/.test(e.message)&&!e.message.includes('private'));
    assert.throws(()=>run('send',f.q,true),/reserve/);
  }
  f.q.requestId=randomUUID();
  f.row=good;
  f.history[0].is_error=true;
  assert.throws(()=>run('send',f.q,true),/Do not resubmit/);
  assert.equal(f.sends,failures.length+1);
});

test('Doubao rejects mismatched exported identities even with identical text',windows,t=>{
  const f=fixture(t);
  for(const change of [
    {session_id:'666'}, {sessionId:'666'}, {model_id:'changed'}, {modelId:'changed'},
    {permissionDenials:[{}]}, {exit_code:1}, {cancelled:true}
  ]){
    const original=f.history[0];
    f.q.requestId=randomUUID();
    f.history[0]={...original,...change};
    assert.throws(()=>run('send',f.q,true),/Do not resubmit/);
    f.history[0]=original;
    f.q.requestId=randomUUID();
    const row=f.row;
    f.row={...row,...change};
    assert.throws(()=>run('send',f.q,true),/Do not resubmit/);
    f.row=row;
  }
  f.q.requestId=randomUUID();
  Object.assign(f.history[0],{session_id:'12345',model_id:f.q.model,exit_code:0,permissionDenials:[]});
  assert.equal(run('send',f.q,true).answer,'answer');
});

test('Doubao validates the original folder identity after catalog lookup',windows,t=>{
  const f=fixture(t);
  f.q.cwd=path.join(f.q.cwd,'work');
  fs.mkdirSync(f.q.cwd);
  f.onCatalog=()=>{
    fs.renameSync(f.q.cwd,f.q.cwd+'-old');
    fs.mkdirSync(f.q.cwd);
  };
  assert.throws(()=>run('send',f.q,true),/Directory changed/);
  assert.equal(f.sends,0);
});
