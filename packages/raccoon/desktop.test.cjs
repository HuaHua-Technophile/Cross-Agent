'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {spawnSync} = require('node:child_process');
const path = require('node:path');

// A private test home keeps regression tests independent of real desktop history.
const fs=require('node:fs');
const {randomUUID}=require('node:crypto');
const tmp=fs.realpathSync(process.env.TEMP);
const sandbox=fs.mkdtempSync(path.join(tmp,'raccoon-unit-'));
require('node:test').after(()=>{
  if(path.dirname(fs.realpathSync(sandbox))!==tmp) throw Error('Unexpected sandbox path');
  fs.rmSync(sandbox,{recursive:true,force:true});
});
process.env.USERPROFILE=sandbox;
process.env.HOME=sandbox;
assert.equal(require('node:os').homedir(),sandbox);
const fixture=require('./raccoon-store.cjs');
assert.equal(fixture.database,path.join(sandbox,'.office-raccoon','user-data','local-chat.sqlite3'));
fixture.Repository.open(fixture.database).close();
fs.mkdirSync(path.join(fixture.agentHome,'config'),{recursive:true});
function sample(){
  const runIds=[randomUUID(),randomUUID()];
  return {desktopId:randomUUID(),sessionId:randomUUID(),runIds,lastRunId:runIds[1],messages:4,
    model:'sn-deepseek-v4-1-flash-1214',answers:['first','second']};
}
const expected={...sample(),projectCheck:sample()};
const samples=[expected,expected.projectCheck];
fs.writeFileSync(path.join(sandbox,'.office-raccoon','user-data','task-workspaces.json'),
 JSON.stringify([{name:'Fixture',id:'test',path:__dirname,explicitlySelected:true}]));
const profiles=samples.map(s=>({profileId:'hosted:test',profileRevision:'test',defaultModel:s.model,createdAt:'2026-01-01'}));
fs.writeFileSync(path.join(fixture.agentHome,'config','model-profiles.json'),JSON.stringify({profiles}));
for(const s of samples){
  const info={id:s.desktopId,sid:s.sessionId,cwd:__dirname,binding:fixture.binding(s.model),started:Date.now()};
  const events=[{type:'session',id:s.sessionId}];
  for(const [index,output] of s.answers.entries()){
    const run=s.runIds?.[index] || (index===s.answers.length-1?s.lastRunId:randomUUID());
    fixture.saveTurn(info,{title:'fixture',input:'test '+index,output,start:Date.now(),userId:randomUUID(),run});
    info.persisted=true;
    info.lastRun=run;
    events.push({type:'turn/binding',data:{turn_id:run}},
      {type:'request/header',data:{header:{config:{model:s.model}}}},
      {type:'turn/end',data:{reason:{kind:'completed'}}});
  }
  const dir=path.join(fixture.agentHome,'sessions',s.sessionId);
  fs.mkdirSync(dir,{recursive:true});
  fs.writeFileSync(path.join(dir,'session.jsonl'),events.map(e=>JSON.stringify(e)).join('\n')+'\n');
}
const run = (...args) => spawnSync(process.execPath,[path.join(__dirname,'raccoon.cjs'),...args],
  {cwd:process.env.TEMP,encoding:'utf8',windowsHide:true,timeout:20000});
function read(...args) {
  const res=run(...args);
  assert.equal(res.status,0,res.stderr);
  return JSON.parse(res.stdout);
}
test('Read-only health and local profiles',()=>{
  const health=read('--doctor');
  assert.equal(health.storage,'ok');
  const models=read('--models');
  assert.ok(models.localProfiles.includes(health.defaultModel));
  assert.ok(models.localProfiles.includes(expected.model));
});
test('Inspect does not include the answer; last reads the matching completed turn',()=>{
  const info=read('--inspect',expected.sessionId);
  assert.ok(!Object.hasOwn(info,'answer'));
  const {answer,inputSha256,...last}=read('--last',expected.sessionId);
  assert.equal(inputSha256,require('node:crypto').createHash('sha256').update('test '+(expected.answers.length-1)).digest('hex'));
  assert.deepEqual(last,info);
  assert.equal(info.desktopId,expected.desktopId);
  assert.equal(info.messages,expected.messages);
  assert.equal(info.runId,expected.lastRunId);
  assert.equal(info.modelCheck,'verified');
  assert.deepEqual(info.runtimeModels,[expected.model]);
  assert.equal(answer,expected.answers.at(-1));
});
test('Invalid inputs fail before dispatch',()=>{
  for(const args of [['--inspect','invalid'], ['--resume',''], ['--ask','-'], ['--doctor','--models']]){
    const res=run(...args);
    assert.notEqual(res.status,0);
    assert.doesNotMatch(res.stderr,/"event":"dispatch"/);
  }
});
test('Model mismatch and missing evidence are separate states',()=>{
  const {evidence}=require('./raccoon-store.cjs');
  assert.equal(evidence(expected.sessionId,expected.lastRunId,'other-model').modelCheck,'mismatch');
  assert.equal(evidence(expected.sessionId,'missing-turn',expected.model).modelCheck,'unverified');
});
test('Project and directory resolve identically without sending a prompt',()=>{

  const byName=read('--resolve','--project','Fixture');
  const byPath=read('--resolve','--cwd',__dirname);
  assert.deepEqual(byName,byPath);
  assert.equal(byName.desktopWorkspaceEvidence,'selected-workspace');
  assert.equal(byName.cwd,__dirname);
  assert.equal(byName.model,'sn-deepseek-v4-1-flash-1214');
});
test('Native project identity and ambiguous names',()=>{
  const store=require('./raccoon-store.cjs');
  const entries=[{name:'Duplicate',path:__dirname,workspace:{id:'one',explicitlySelected:true}},
    {name:'duplicate',path:path.dirname(__dirname),workspace:{id:'two'}}];
  assert.throws(()=>store.resolveTarget({project:'duplicate'},entries),/ambiguous/);
  assert.throws(()=>store.resolveTarget({project:'missing'},entries),/Unknown/);
  assert.throws(()=>store.resolveTarget({project:'one',cwd:__dirname},entries),/not both/);
  assert.throws(()=>store.resolveTarget({cwd:'.'},entries),/absolute/);
  assert.equal(store.workspaceFile(__dirname,'../private.txt'),undefined);
  assert.equal(store.workspaceFile(__dirname,'local.txt'),path.join(__dirname,'local.txt'));
  assert.equal(store.resolveTarget({project:'one'},entries).workspace.id,'one');
  assert.equal(store.resolveTarget({project:'two'},entries).workspace,undefined);
  const bound={clientBinding:{workspaceInputKind:'project_workspace',workspaceDir:__dirname,selectedWorkspaceDir:__dirname},
    workspace_dir:__dirname,clientWorkspaceGrant:{version:1,kind:'selected-workspace',path:__dirname,workspaceId:'one'}};
  assert.throws(()=>store.checkWorkspace(bound,[]),/workspace grant/);
  assert.doesNotThrow(()=>store.checkWorkspace(bound,[{...entries[0],origin:'desktop'}]));
});
test('First and later turns both have model evidence',()=>{
  const saved=expected.projectCheck;
  const store=require('./raccoon-store.cjs');
  for (const runId of saved.runIds){
    assert.equal(store.evidence(saved.sessionId,runId,saved.model).modelCheck,'verified');
  }
  const state=read('--last',saved.sessionId);
  assert.equal(state.desktopId,saved.desktopId);
  assert.equal(state.workspace,__dirname);
  assert.equal(state.messages,saved.messages);
  assert.equal(state.answer,saved.answers.at(-1));
});
function newTurnFixture(){
  const info={id:randomUUID(),sid:randomUUID(),cwd:__dirname,binding:fixture.binding(),started:Date.now()};
  const turn={title:'offline',input:'fixture',output:'',tools:[],run:randomUUID(),userId:randomUUID(),start:Date.now()};
  return {info,turn};
}
test('Early sidebar visibility, progress, isolation and single-session exclusion',()=>{
  const {info,turn}=newTurnFixture(), b=newTurnFixture();
  assert.ok(fixture.beginTurn(info,turn).visible);
  fixture.beginTurn(b.info,b.turn);
  const busy=read('--inspect',info.sid);
  assert.equal(busy.status,'running');
  assert.equal(busy.messages,2);
  assert.ok(busy.positionInFirst100);
  assert.deepEqual(new Set(read('--active').map(x=>x.sessionId)),new Set([info.sid,b.info.sid]));
  assert.throws(()=>fixture.beginTurn(info,newTurnFixture().turn),/busy/);
  assert.throws(()=>fixture.recover(info.sid,turn.run),/still active/);
  turn.output='part';
  turn.tools=[{id:'test1',kind:'read',status:'in_progress'}];
  fixture.checkpoint(info,turn);
  const partial=read('--inspect',info.sid);
  assert.equal(partial.partial,'part');
  assert.equal(partial.tools[0].kind,'read');
  assert.equal(partial.progress.running,1);
  const brief=read('--progress',info.sid,'--cwd',info.cwd);
  assert.equal(brief.runId,turn.run);
  assert.equal(brief.progress.running,1);
  assert.equal(brief.partial,undefined);
  assert.equal(brief.tools,undefined);
  assert.notEqual(run('--progress',info.sid,'--cwd',path.dirname(info.cwd)).status,0);
  assert.equal(partial.desktopWorkspaceEvidence,'unconfirmed');
  assert.notEqual(run('--last',info.sid).status,0);
  fixture.checkpoint(b.info,b.turn,'cancelled');
  turn.output='complete response';
  fixture.checkpoint(info,turn,'complete');
  assert.equal(read('--last',info.sid).answer,turn.output);
  assert.equal(read('--inspect',b.info.sid).status,'cancelled');
  assert.equal(read('--watch',info.sid).status,'complete');
  assert.deepEqual(read('--active'),[]);
  assert.throws(()=>fixture.checkpoint(info,turn,'complete'),/writer/);
});
test('External ACP progress uses native stages without altering generated text or fabricating a live session',()=>{
  for(const terminal of ['error','cancelled','interrupted','complete']){
    const {info,turn}=newTurnFixture();
    fixture.beginTurn(info,turn);
    turn.output='only the model answer';
    turn.tools=Array.from({length:82},(_,i)=>({id:'call-'+i,kind:'execute',status:'completed'}));
    turn.tools.push({id:'failed',kind:'read',status:'failed',files:['redacted-example']},
      {id:'working',kind:'execute',status:'in_progress'});
    const current=()=>{
      const {db,repo}=fixture.connect();
      try{return fixture.current(repo,info.id).content}finally{db.close()}
    };
    fixture.checkpoint(info,turn);
    const pending=current(),p=fixture.progress(pending);
    assert.equal(pending.status,'running');
    assert.equal(p.owner,'alive');
    assert.deepEqual([p.total,p.completed,p.failed,p.running],[84,82,1,1]);
    assert.equal(pending.stages.filter(x=>x.type==='local_agent_tool_call').length,84);
    assert.deepEqual(pending.stages.at(-3).content,{type:'tool_call',toolCallId:'working',toolName:'execute',kind:'execute',status:'running',title:'第 84 次 · 执行 · 执行中'});
    assert.equal(pending.stages.at(-4).content.status,'error');
    assert.equal(pending.stages.at(-2).type,'local_agent_progress');
    assert.ok(!JSON.stringify(pending.stages).includes('redacted-example'));
    assert.ok(!pending.bootId&&!pending.promptId);
    fixture.checkpoint(info,turn,terminal);
    const end=current();
    assert.equal(end.status,terminal);
    assert.equal(end.stages.at(-1).content,turn.output);
    assert.equal(fixture.progress(end).unknown,1);
    assert.equal(fixture.progress(end).owner,'finished');
    assert.ok(!end.stages.some(x=>x.content?.status==='running'));
  }
});
test('Interrupted owner recovery is restricted to one matching run',()=>{
  const {info,turn}=newTurnFixture();
  fixture.beginTurn(info,turn);
  const {db,repo}=fixture.connect(fixture.database,false);
  const {content}=fixture.current(repo,info.id);
  const exited=spawnSync(process.execPath,['-e','process.exit(0)'],{windowsHide:true});
  content.crossAgent.owner=exited.pid;
  repo.updateAssistantByRunId(info.id,turn.run,{content});
  repo.updateSession(info.id,{clientLastPromptRunId:randomUUID()});
  assert.throws(()=>fixture.recover(info.sid,turn.run),/Not an interrupted/);
  repo.updateSession(info.id,{clientLastPromptRunId:turn.run});
  db.close();
  assert.throws(()=>fixture.recover(info.sid,randomUUID()),/Not an interrupted/);
  const sessionDir=path.join(fixture.agentHome,'sessions',info.sid);
  fs.mkdirSync(sessionDir);
  fs.writeFileSync(path.join(sessionDir,'session.jsonl'),JSON.stringify({type:'session',id:info.sid})+'\n');
  const lock=path.join(sessionDir,'.writer.lock');
  fs.writeFileSync(lock,'');
  const open=fs.openSync;
  try{
    fs.openSync=(file,...args)=>{
      if(file===lock)throw Object.assign(Error('Writer lock'),{code:'EBUSY'});
      return open(file,...args);
    };
    assert.throws(()=>fixture.recover(info.sid,turn.run),/writer is still active/);
  }finally{fs.openSync=open;}
  assert.equal(read('--recover',info.sid,'--run',turn.run).status,'interrupted');
  assert.equal(read('--inspect',info.sid).status,'interrupted');
  assert.notEqual(run('--last',info.sid).status,0);
});
test('Compatibility preflight and tampered archive refusal',()=>{
  assert.equal(read('--compat').compatible,true);
  assert.throws(()=>require('./raccoon-compat.cjs').check(Buffer.from('changed')),/installation changed/);
});
test('Desktop continuation includes only the previous exchange and detects a stale owner',()=>{
  const {info,turn}=newTurnFixture();
  info.meta={capabilities:{session_continuation_versions:[1]}};
  turn.output='first response';
  fixture.saveTurn(info,turn);
  info.persisted=true;info.lastRun=turn.run;
  const next=newTurnFixture().turn;
  next.input='next question';
  const {seed}=fixture.beginTurn(info,next);
  assert.equal(seed.product_session_id,info.sid);
  assert.deepEqual(seed.messages,[{role:'user',content:turn.input},{role:'assistant',content:turn.output}]);
  const wire=fixture.wire.acpRequestParams('session/prompt',{_meta:{turnId:next.run,session_continuation:seed}});
  assert.equal(wire._meta.sessionContinuation.messages.length,2);
  next.output='second response';
  fixture.checkpoint(info,next,'complete');
  assert.throws(()=>fixture.beginTurn(info,newTurnFixture().turn),/Newer desktop turn/);
  info.lastRun=next.run;
  assert.throws(()=>fixture.beginTurn({...info,revision:'stale'},newTurnFixture().turn),/history or model changed/);
  assert.throws(()=>fixture.beginTurn({...info,binding:{...info.binding,profileRevision:'stale'}},newTurnFixture().turn),/history or model changed/);
  assert.equal(read('--last',info.sid).messages,4);
});
test('Desktop pending edits, model switches and unconfirmed supplements block takeover',()=>{
  for(const flags of [{clientReplayTimeout:true},{clientPendingHistoryRunId:'in-progress'},{modelSelection:{model:'changed'}},
    {clientBinding:{historyEdit:{}}},{pendingModelBinding:{}},{clientSupplementDrafts:[{mode:'inject',status:'pending'}]}]){
    assert.throws(()=>fixture.checkHandoff({available:true,...flags}),/Desktop changes/);
  }
});
test('CLI sends the previous turn, guards --after and waits for a native close acknowledgement',()=>{
  const child=path.join(sandbox,'transport-stub.cjs');
  const driver=path.join(sandbox,'redirect.cjs');
  fs.writeFileSync(child,`
    const out=m=>console.log(JSON.stringify({jsonrpc:'2.0', ...m}));
    let prior='';
    require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
      const {method,id,params}=JSON.parse(line);
      if(method==='initialize')return out({id,result:{agentCapabilities:{sessionCapabilities:{close:{}}}}});
      if(method==='session/load'){
        if(params._meta?.deepThink!==true||params._meta?.raccoonThinkingLevel!=='level_5')
          return out({id,error:{code:-1,message:'Missing session thinking settings'}});
        out({id,result:{sessionId:params.sessionId}});
        return out({id,result:{sessionId:params.sessionId}});
      }
      if(method==='session/prompt'){
        const messages=params._meta.sessionContinuation?.messages;
        prior=messages?.at(-1)?.content;
        if(!prior)return out({id,error:{code:-1,message:'No history'}});
        out({method:'session/update',params:{sessionId:params.sessionId,_meta:{turnId:'foreign'},update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'stale'}}}});
        out({method:'session/update',params:{sessionId:params.sessionId,update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:prior}}}});
        return out({id,result:{stopReason:'end_turn'}});
      }
      if(method==='session/close'){
        if(process.env.STUB_NO_ACK==='invalid')return out({id});
        if(process.env.STUB_NO_ACK)return process.exit(0);
        return out({id,result:{}});
      }
      out({id,error:{code:-1,message:'not implemented'}});
    });
  `);
  fs.writeFileSync(driver,`
    const cp=require('node:child_process'), original=cp.spawn;
    cp.spawn=(exe,args,options)=>{
      if(!exe.endsWith('box-agent-acp.exe'))throw Error('Unexpected process');
      if(options.env.STUB_NO_ACK!==undefined)throw Error("Host environment leaked");
      options.env.STUB_NO_ACK=process.env.STUB_NO_ACK;
      return original(process.execPath,[${JSON.stringify(child)}],options);
    };
  `);
  const {info,turn}=newTurnFixture();
  info.meta={capabilities:{session_continuation_versions:[1]}};
  turn.thinking='level_5';
  turn.output='synthetic approved reply';
  fixture.saveTurn(info,turn);
  const invoke=(after,noAck='')=>spawnSync(process.execPath,['--require',driver,path.join(__dirname,'raccoon.cjs'),
    '--resume',info.sid,'--after',after,'--ask','test'],{windowsHide:true,encoding:'utf8',timeout:15000,env:{...process.env,STUB_NO_ACK:noAck}});
  const stale=invoke('wrong-turn');
  assert.notEqual(stale.status,0);
  assert.match(stale.stderr,/Unexpected desktop turn/);
  const input=['session/load','session/resume','session/set_model','session/set_config_option','session/set_mode','_custom'].map((method,id)=>JSON.stringify({
    jsonrpc:'2.0',id,method,params:{sessionId:info.sid,cwd:__dirname,mcpServers:[]}
  })).join('\n')+'\n';
  const racing=spawnSync(process.execPath,['--require',driver,path.join(__dirname,'raccoon.cjs'),'--acp'],
    {input,windowsHide:true,encoding:'utf8',timeout:15000});
  assert.equal(racing.status,0,racing.stderr);
  assert.match(racing.stdout,/Session already loaded/);
  assert.equal(racing.stdout.split('Unsupported ACP method').length-1,4);
  const response=invoke(turn.run);
  assert.equal(response.status,0,response.stderr);
  const value=JSON.parse(response.stdout);
  assert.equal(value.closeAcknowledged,true);
  assert.equal(value.answer,turn.output);
  assert.equal(value.messages,4);
  assert.equal(value.sessionId,info.sid);
  const noAck=invoke(value.runId,'1');
  assert.equal(noAck.status,0,noAck.stderr);
  const saved=JSON.parse(noAck.stdout);
  assert.equal(saved.closeAcknowledged,false);
  assert.equal(saved.answer,turn.output);
  assert.equal(saved.messages,6);
  const invalid=invoke(saved.runId,'invalid');
  assert.equal(invalid.status,0,invalid.stderr);
  assert.equal(JSON.parse(invalid.stdout).closeAcknowledged,false);
});
test('Evidence handles missing final newline, unicode across buffers and irrelevant large payloads',()=>{
  const sid=randomUUID(),runId=randomUUID();
  const dir=path.join(fixture.agentHome,'sessions',sid);
  fs.mkdirSync(dir);
  const f=path.join(dir,'session.jsonl');
  const item=(type,data)=>JSON.stringify({type,data});
  const log=[
    JSON.stringify({type:'session',id:sid,cwd:__dirname}),
    item('turn/binding',{turn_id:runId}),
    item('tool/result',{text:'中'.repeat(5900000)}),
    item('tool/call',{name:'read_file',callId:'X',arguments:{path:'说明文档.md'}}),
    item('request/header',{header:{config:{model:'测试模型'},system:'x'.repeat(96000)}}),
    item('turn/end',{reason:{kind:'completed'}})
  ].join('\n');
  fs.writeFileSync(f,log);
  const proof=fixture.evidence(sid,runId,'测试模型');
  assert.equal(proof.modelCheck,'verified');
  assert.equal(proof.runtimeTools[0].file,path.join(__dirname,'说明文档.md'));
  fs.appendFileSync(f,'\n{"type":"turn/binding","data":');
  assert.equal(fixture.evidence(sid,runId,'测试模型').modelCheck,'verified');
  assert.equal(fixture.evidence(sid,'unknown','测试模型').modelCheck,'unverified');
  fs.writeFileSync(f,log.replace(item('turn/end',{reason:{kind:'completed'}}),
    item('request/header',{header:{}})+'\n'+item('turn/end',{reason:{kind:'completed'}})));
  assert.equal(fixture.evidence(sid,runId,'测试模型').modelCheck,'unverified');
});
test('Last hashes only same-turn input with CRLF normalization and preserves spaces',()=>{
  const {info,turn}=newTurnFixture();
  turn.input='  中文\r\n第二行  \r\n\n';
  turn.output='result';
  fixture.saveTurn(info,turn);
  const last=read('--last',info.sid);
  assert.equal(last.inputSha256,require('node:crypto').createHash('sha256').update('  中文\n第二行  ').digest('hex'));
  assert.equal(read('--inspect',info.sid).inputSha256,undefined);
});
test('Pending desktop write cannot be returned as the previous final response',()=>{
  const {info,turn}=newTurnFixture();
  turn.output='historical reply';
  fixture.saveTurn(info,turn);
  const {db,repo}=fixture.connect(fixture.database,false);
  repo.updateSession(info.id,{clientPendingHistoryRunId:randomUUID()});
  db.close();
  assert.notEqual(run('--last',info.sid).status,0);
});
test('Execution summary matches a completed turn across native logs and never returns provider IDs',()=>{
  const sid=randomUUID(),run=randomUUID(),model='test-model';
  const dir=path.join(fixture.agentHome,'sessions',sid);
  const logs=path.join(fixture.agentHome,'log','sessions');
  fs.mkdirSync(dir,{recursive:true});
  fs.mkdirSync(logs,{recursive:true});
  fs.writeFileSync(path.join(dir,'session.jsonl'),[
    {type:'session',id:sid},{type:'turn/binding',data:{turn_id:run}},
    {type:'request/header',data:{header:{config:{model}}}},{type:'request/context',data:{tokenLimit:780}},
    {type:'turn/end',data:{reason:{kind:'completed'}}}
  ].map(e=>JSON.stringify(e)).join('\n'));
  const log=path.join(logs,sid+'.jsonl');
  const event=(event,data)=>JSON.stringify({event,session_id:sid,acp_session_id:sid,turn_id:run,llm_call_id:'test',data});
  const lines=[
    event('session.start',{context_window:1000,context_token_limit:780}),
    event('turn.input',{prompt:'private'}),event('llm.request',{model,call_kind:'',thinking_enabled:true}),
    event('llm.response',{model,provider_request_id:'secret',provider_response_id:'secret',usage:{prompt_tokens:45,completion_tokens:6}}),
    event('turn.end',{stop_reason:'end_turn'})
  ];
  fs.writeFileSync(log,lines.join('\n'));
  const result=fixture.evidence(sid,run,model,{contextWindow:1000,thinking:'level_5'});
  assert.equal(result.runtimeSettingsCheck,'matched-local');
  assert.equal(result.runtimeEvidence.providerIdsPresent,true);
  assert.equal(result.runtimeEvidence.reasoningObserved,false);
  assert.doesNotMatch(JSON.stringify(result),/private|secret/);
  assert.equal(fixture.evidence(sid,run,model,{contextWindow:512}).runtimeSettingsCheck,'mismatch');
  fs.writeFileSync(log,lines.slice(0,-1).join('\n'));
  assert.equal(fixture.evidence(sid,run,model).runtimeEvidence.status,'unverified');
});
test('completed history repair is exact, reversible and refuses changed rows',()=>{
  const h=require('./raccoon-history.cjs');
  const {info,turn}=newTurnFixture();
  info.meta={capabilities:{session_continuation_versions:[1]}};
  turn.output='before\n  after';
  turn.tools=[{id:'demo',kind:'read',status:'completed'}];
  fixture.saveTurn(info,turn);
  const log=path.join(fixture.agentHome,'log','sessions',info.sid+'.jsonl');
  fs.mkdirSync(path.dirname(log),{recursive:true});
  const write=(event,data)=>JSON.stringify({session_id:info.sid,acp_session_id:info.sid,turn_id:turn.run,
    event,data,llm_call_id:'main',tool_call_id:'demo'});
  fs.writeFileSync(log,[write('turn.input',{}),write('llm.request',{call_kind:''}),
    write('llm.response',{content:'before\n',thinking:'hidden'}),
    write('tool.request',{user_visible:true,tool_name:'read_file',arguments:'hidden'}),
    write('tool.response',{success:true,user_visible:true,duration_ms:10,content:'hidden'}),
    write('turn.output',{content:'  after'}),write('turn.end',{stop_reason:'end_turn'})].join('\n'));
  const targets=[{sid:info.sid,runs:[turn.run],cwd:info.cwd}];
  const changes=h.plan(targets);
  assert.ok(changes[0].edits[0].counts.changed);
  const old=changes[0].messages[1].payload_json;
  const b=path.join(sandbox,'display.json');
  h.backup(changes,b);
  assert.throws(()=>h.backup(changes,b));
  h.commit(changes,fixture.database);
  const after=h.plan(targets);
  assert.equal(after[0].edits[0].counts.changed,false);
  assert.deepEqual(after[0].edits[0].prior.map(x=>x.type),['generate','local_agent_tool_call','local_agent_progress','generate']);
  assert.ok(!after[0].edits[0].next.includes('hidden'));
  assert.throws(()=>h.commit(changes,fixture.database));
  fs.renameSync(log,log+'.archived');
  assert.throws(()=>h.plan(targets));
  const undo=h.reverse(h.plan(targets,fixture.database,{undo:true}),b);
  h.commit(undo,fixture.database);
  fs.renameSync(log+'.archived',log);
  assert.equal(h.plan(targets)[0].messages[1].payload_json,old);
  h.commit(changes,fixture.database);
  info.persisted=true;info.lastRun=turn.run;
  const next=newTurnFixture().turn;
  const {seed}=fixture.beginTurn(info,next);
  assert.equal(seed.messages.at(-1).content,turn.output);
  assert.throws(()=>h.plan(targets));
  fixture.checkpoint(info,next,'cancelled');
});
