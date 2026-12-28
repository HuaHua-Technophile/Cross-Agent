'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),cp=require('node:child_process');
const {randomUUID}=require('node:crypto');
const {run,main}=require('./index.cjs');
const win={skip:process.platform!=='win32'};
function fixture(t){
  const temp=fs.mkdtempDisposableSync(path.join(os.tmpdir(),'orca-chat-'));
  t.after(()=>temp.remove());
  const cwd=fs.realpathSync.native(temp.path);
  t.mock.method(os,'homedir',()=>cwd);
  const exe=path.join(cwd,'AppData','Local','Programs','Orca','resources','bin','orca.exe');
  fs.mkdirSync(path.dirname(exe),{recursive:true});
  fs.writeFileSync(exe,'fixture');
  const sessionId=randomUUID(),requestId=randomUUID(),agent='codex',orcaRequestId=randomUUID();
  const q={cwd,sessionId,agent,requestId,task:'Calculate 17 * 47 & "explain" %PATH%'};
  const worktree={hostId:'local',path:cwd,id:'w',isArchived:false};
  const chat={kind:'chat',hostId:'local',worktreeId:worktree.id,agent,state:'done',orcaSessionId:sessionId};
  const f={q,poll:{cwd,sessionId,agent,requestId,orcaRequestId},sent:0,signed:true,
    status:{target:{kind:'local'},runtime:{state:'ready',reachable:true,runtimeId:'r'}},
    show:{worktree},list:{truncated:false,agents:[chat]},
    send:{status:'accepted',receipt:{kind:'chat',v:1,orcaSessionId:sessionId,delivery:'admitted_submitted',requestId:orcaRequestId}},
    wait:{status:'done',turn:'own',outcome:'success',orcaSessionId:sessionId,requestId:orcaRequestId},
    read:{kind:'chat',source:'chat',state:'done',agent,orcaSessionId:sessionId,
      entries:[{kind:'message',role:'user',text:'[Request '+requestId+'] '+q.task},{kind:'message',role:'assistant',text:'799'}]}};
  t.mock.method(cp,'spawnSync',(file,args,options)=>{
    assert.equal(options.shell,false);
    assert.equal(options.windowsHide,true);
    assert(!Object.keys(options.env).some(k=>/TOKEN|PASS|PAIRING|ORCA_ENVIRONMENT|NODE_OPTIONS/.test(k)));
    if(file.endsWith('powershell.exe'))return {status:f.signed?0:1,stdout:'1.4.323'};
    assert.equal(file,exe);
    assert.deepEqual(args.slice(-3),['--environment','local','--json']);
    const op=args[0]==='status'?'status':args[1];
    if(op==='send'){
      f.sent++;
      assert.deepEqual(args.slice(0,4),['agent','send','orca_session_id:'+sessionId,f.read.entries[0].text]);
    }
    const envelope={ok:true,result:f[op],_meta:{runtimeId:f.drift===op?'other':'r'}};
    return {status:op==='wait'&&f.wait.status==='timed_out'?2:0,stdout:JSON.stringify(envelope)};
  });
  return f;
}
test('Orca controls cannot be passed through task fields',()=>{
  for(const args of [['send'],['wait','--live'],['send','--live','--live']])assert.throws(()=>main(args));
  for(const task of ['','one\ntwo','\u001b[1m','trailing ','a\0b']){
    assert.throws(()=>run('send',{agent:'codex',cwd:'C:/example',sessionId:randomUUID(),requestId:randomUUID(),task},true),/Invalid/);
  }
  assert.throws(()=>run('doctor',{environment:'remote'}));
});
test('Orca chat admission, timeout, completion and final answer are separate',win,t=>{
  const f=fixture(t);
  assert.equal(run('doctor').ready,true);
  assert.deepEqual(run('agents',{cwd:f.q.cwd}).agents,[{agent:'codex',state:'done',sessionId:f.q.sessionId}]);
  assert.throws(()=>run('send',f.q));
  assert.equal(run('send',f.q,true).status,'accepted');
  assert.throws(()=>run('send',f.q,true));
  const done=f.wait;
  f.wait={status:'timed_out',orcaSessionId:f.q.sessionId,requestId:f.poll.orcaRequestId};
  assert.equal(run('wait',f.poll).status,'timed_out');
  f.wait=done;
  assert.equal(run('wait',{...f.poll,timeoutSeconds:600}).status,'done');
  assert.equal(run('read',f.poll).answer,'799');
  f.read.entries.splice(1,0,{kind:'tool',state:'failed'});
  assert.throws(()=>run('read',f.poll));
  f.read.entries[1].state='completed';
  assert.equal(run('read',f.poll).answer,'799');
  assert.equal(f.sent,1);
});
test('Orca rejects foreign, ambiguous and busy chats before sending',win,t=>{
  const f=fixture(t);
  const chat=f.list.agents[0];
  for(const fields of [{state:'blocked'},{state:'working'},{kind:'terminal'},{hostId:'ssh:host'},
    {worktreeId:'other'},{agent:'other'},{orcaSessionId:randomUUID()}]){
    f.list.agents=[{...chat,...fields}];
    assert.throws(()=>run('send',{...f.q,requestId:randomUUID()},true));
  }
  f.list.agents=[chat,chat];assert.throws(()=>run('send',f.q,true));
  f.list.agents=[chat];f.drift='list';assert.throws(()=>run('send',f.q,true));
  f.drift=null;f.signed=false;assert.equal(run('doctor').ready,false);
  assert.throws(()=>run('send',f.q,true));assert.equal(f.sent,0);
});
test('Orca never certifies a shared turn or an unrelated or truncated reply',win,t=>{
  const f=fixture(t);
  run('send',f.q,true);
  const done=f.wait,reply=f.read.entries[1];
  for(const bad of [{outcome:'failure'},{outcome:'cancellation'},{turn:'shared'},{status:'fenced'},
    {success:'false'},{orcaSessionId:randomUUID()},{requestId:randomUUID()},{permission_denials:[{}]}]){
    f.wait={...done,...bad};
    assert.throws(()=>run('read',f.poll));
  }
  f.wait=done;
  for(const bad of [{kind:'error'},{status:'failed'},{pending:true},{shortened:true},{role:'user'}]){
    f.read.entries[1]={...reply,...bad};
    assert.throws(()=>run('read',f.poll));
  }
  f.read.entries[1]=reply;
  f.read.entries[0].text='other';
  assert.throws(()=>run('read',f.poll));
  assert.throws(()=>run('wait',{...f.poll,orcaRequestId:randomUUID()}));
  assert.equal(f.sent,1);
});
