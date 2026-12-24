'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {DatabaseSync}=require('node:sqlite');
const {inspect}=require('./raccoon-handoff.cjs');

// Synthetic fixtures only. No desktop profile, model calls or saved chat required.
function fixture({pending=false,grant=true,model='verified',stale=false,busy=false,writerProbe='readable',split=false}={}){
  const session={id:'desk',clientLastPromptRunId:stale?'past':'latest',workspace_dir:__dirname,
    clientBinding:{taskId:'desk',acpSessionId:'sid',workspaceInputKind:'project_workspace',
      workspaceDir:__dirname,selectedWorkspaceDir:__dirname,continuationSupported:true,
      modelBinding:{model:'m',bindingId:'binding'}},
    clientWorkspaceGrant:grant?{version:1,kind:'selected-workspace',path:__dirname,workspaceId:'W'}:null};
  return {
    projects:()=>[{origin:'desktop',workspace:{id:'W',explicitlySelected:true},path:__dirname}],
    evidence:()=>({modelCheck:model,writerProbe,runtimeModels:[model==='verified'?'m':'another']}),
    checkHandoff:()=>{if(busy)throw Error('busy')},
    connect(file,readOnly){
      assert.equal(readOnly,true);
      const db=new DatabaseSync(':memory:');
      db.exec(`CREATE TABLE sessions(id TEXT,display_message_count INT,available INT,chat_type TEXT,payload_json TEXT);
        CREATE TABLE messages(role TEXT,turn_id TEXT,run_id TEXT,seq INT,display_group_seq INT,
          payload_json TEXT,session_id TEXT,active INT,visible INT);`);
      db.prepare("INSERT INTO sessions VALUES ('desk',4,1,'local_agent',?)").run(JSON.stringify(session));
      const insert=db.prepare("INSERT INTO messages VALUES ('assistant',?,?,?,?,?,'desk',1,1)");
      for(const [seq,id] of [[2,'past'],[4,'latest']]){
        insert.run(id,id,seq,seq,JSON.stringify({content:{status:'complete',replyPending:pending,
          stages:[{type:'generate',content:'private output'}]}}));
      }
      if(split)insert.run('latest','latest',5,4,JSON.stringify({content:{}}));
      return {db,repo:{getSession:()=>session}};
    }
  };
}

test('Only the new completed native turn is eligible and output excludes message text',()=>{
  const result=inspect(fixture(),'sid','past');
  assert.equal(result.ready,true);
  assert.equal(result.adapterWritten,false);
  assert.equal(result.runId,'latest');
  assert.ok(!JSON.stringify(result).includes('private output'));
});

test('A prior turn must exist in this session and precede the current turn',()=>{
  assert.deepEqual(inspect(fixture(),'sid','latest').issues,['no-new-turn']);
  assert.ok(inspect(fixture(),'sid','foreign').issues.includes('unknown-previous-turn'));
  assert.deepEqual(inspect(fixture(),'missing').issues,['session-not-found']);
});

test('Pending input, unsafe workspace, stale binding and model uncertainty block a handoff',()=>{
  for(const [opts,issue] of [
    [{pending:true},'answer-not-complete'],[{split:true},'answer-not-complete'],[{grant:false},'workspace-not-confirmed'],
    [{stale:true},'turn-mismatch'],[{busy:true},'desktop-change-pending'],
    [{model:'mismatch'},'runtime-model-mismatch'],[{model:'unverified'},'runtime-model-unverified'],
    [{writerProbe:'busy'},'writer-busy'],[{writerProbe:'unknown'},'writer-unknown']
  ]){
    const result=inspect(fixture(opts),'sid','past');
    assert.equal(result.ready,false);
    assert.ok(result.issues.includes(issue));
  }
});
