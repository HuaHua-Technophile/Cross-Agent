'use strict';
// Explicit maintenance only. No automatic startup migration and no ACP prompts.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const assert=require('node:assert/strict');
const store=require('./raccoon-store.cjs');
const timeline=require('./raccoon-timeline.cjs');
const sha=s=>crypto.createHash('sha256').update(s).digest('hex');
const uuid=v=>typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(v);
const ensure=(ok,reason)=>{if(!ok)throw Error(reason)};
const messageRows=(db,id)=>db.prepare('SELECT * FROM messages WHERE session_id=? ORDER BY seq').all(id);
function checked(db,repo,target){
  const {sid,runs,cwd}=target;
  ensure(uuid(sid)&&Array.isArray(runs)&&runs.length&&runs.every(uuid)&&new Set(runs).size===runs.length,'Specify unique completed turns');
  const matches=db.prepare("SELECT * FROM sessions WHERE available=1 AND chat_type='local_agent' AND json_extract(payload_json,'$.clientBinding.acpSessionId')=?").all(sid);
  ensure(matches.length===1,'Ambiguous session');
  const session=matches[0],s=repo.getSession(session.id);
  store.checkHandoff(s);store.checkWorkspace(s);
  ensure(path.isAbsolute(cwd)&&!path.relative(fs.realpathSync.native(cwd),s.workspace_dir)&&
    s.clientBinding.taskId===s.id&&s.clientBinding.workspaceDir===s.workspace_dir&&s.clientBinding.acpSessionId===sid&&
    s.clientStoragePausedRunId!==s.clientLastPromptRunId&&s.clientLastPromptRunId===runs.at(-1),'Unsettled session or directory mismatch');
  ensure(!fs.existsSync(path.join(store.agentHome,'sessions',sid,'.writer.lock')),'Check native writer before editing');
  const messages=messageRows(db,s.id);
  ensure(messages.length===runs.length*2&&!db.prepare('SELECT 1 FROM assistant_stage_checkpoints WHERE message_id IN (SELECT id FROM messages WHERE session_id=?)').get(s.id),'Unexpected messages or checkpoints');
  const assistant=runs.map((run,i)=>{
    const [user,m]=messages.slice(2*i,2*i+2);
    ensure(user.role==='user'&&m.role==='assistant'&&m.type==='text'&&
      [user,m].every(row=>row.active===1&&row.visible===1&&row.run_id===run&&row.turn_id===run),'Unexpected turn or message state');
    const obj=JSON.parse(m.payload_json),c=obj.content;
    ensure(obj.role==='assistant'&&obj.runId===run&&obj.turn_id===run&&obj.uuid===m.uuid&&
      !obj.replyPending&&c.status==='complete'&&!c.replyPending&&Array.isArray(c.crossAgent?.tools)&&
      c.stages.every(x=>['generate','local_agent_tool_call','local_agent_progress'].includes(x.type)),'Unsupported assistant record');
    return {m,c,run};
  });
  return {session,messages,assistant};
}

function replaceStages(payload,prior,next){
  const part='"stages":'+JSON.stringify(prior);
  const pair=payload.split(part);
  ensure(pair.length===2,'Unrecognized stage serialization');
  const result=pair[0]+'"stages":'+JSON.stringify(next)+pair[1];
  const expected=JSON.parse(payload);
  expected.content.stages=next;
  assert.deepStrictEqual(JSON.parse(result),expected);
  return result;
}

function plan(targets,file=store.database,{undo=false}={}){
  const {db,repo}=store.connect(file);
  try{
    db.exec('BEGIN');
    const changes=targets.map(target=>{
      const {session,messages,assistant}=checked(db,repo,target);
      const edits=assistant.map(({m,c,run})=>{
        if(undo)return {row:m,run,prior:c.stages};
        const output=timeline.textOf(c.stages);
        const tools=timeline.replay(store.agentHome,{sid:target.sid,run,output,tools:c.crossAgent.tools});
        const next=timeline.render(output,tools,'complete',null);
        const summary=c.stages.filter(x=>x.type==='local_agent_progress');
        ensure(summary.length<=1,'Unknown prior display details');
        if(summary.length)next.splice(next.at(-1)?.type==='generate'?next.length-1:next.length,0,...summary);
        ensure(timeline.textOf(next)===output,'Text mismatch');
        const ids=next.filter(x=>x.type==='local_agent_tool_call').map(x=>x.content.toolCallId);
        assert.deepStrictEqual(ids,tools.map(t=>t.id));
        const changed=replaceStages(m.payload_json,c.stages,next);
        return {row:m,next:changed,run,prior:c.stages,counts:{tools:ids.length,parts:next.filter(x=>x.type==='generate').length,
          oldTools:c.stages.filter(x=>x.type==='local_agent_tool_call').length,changed:changed!==m.payload_json}};
      });
      return {target,session,messages,edits};
    });
    ensure(changes.length&&new Set(changes.map(x=>x.session.id)).size===changes.length,'Duplicate session');
    db.exec('COMMIT');
    return changes;
  }finally{db.close()}
}
function backup(plan,file){
  const content=JSON.stringify(plan.flatMap(x=>x.edits.map(e=>({id:e.row.id,session:x.session.id,run:e.run,
    before:sha(e.row.payload_json),after:sha(e.next),stages:e.prior}))));
  const fd=fs.openSync(file,'wx',0o600);
  try{fs.writeFileSync(fd,content);fs.fsyncSync(fd)}finally{fs.closeSync(fd)}
  ensure(fs.readFileSync(file,'utf8')===content,'Backup readback failed');
}
function commit(plan,file){
  const {db,repo}=store.connect(file,false);
  try{
    db.exec('BEGIN IMMEDIATE');
    ensure(!db.prepare("SELECT 1 FROM sqlite_master WHERE type='trigger' AND tbl_name='messages'").get(),'Unexpected message triggers');
    const update=db.prepare("UPDATE messages SET payload_json=? WHERE id=? AND session_id=? AND seq=? AND turn_id=? AND run_id=? AND role='assistant' AND visible=1 AND active=1 AND payload_json=?");
    for(const {target,session,messages,edits} of plan){
      const before=checked(db,repo,target);
      assert.deepStrictEqual(before.session,session);
      assert.deepStrictEqual(before.messages,messages);
      for(const {row:m,next,run} of edits){
        if(m.payload_json===next)continue;
        ensure(update.run(next,m.id,m.session_id,m.seq,run,run,m.payload_json).changes===1,'History changed during repair');
      }
      const after=checked(db,repo,target);
      assert.deepStrictEqual(after.session,session);
      const page=repo.getMessagePage(session.id,messages.length,0);
      ensure(page.messages.length===messages.length,'Client readback failed');
      for(const [i,m] of messages.entries()){
        const edit=edits.find(e=>e.row.id===m.id);
        const expected=edit?edit.next:m.payload_json;
        assert.deepStrictEqual({...after.messages[i]},{...m,payload_json:expected});
        if(edit)assert.deepStrictEqual(page.messages[i].contents[0].content.stages,JSON.parse(expected).content.stages);
      }
    }
    ensure(db.prepare('PRAGMA quick_check').get().quick_check==='ok'&&!db.prepare('PRAGMA foreign_key_check').get(),'Storage integrity check failed');
    db.exec('COMMIT');
  }catch(err){if(db.isTransaction)db.exec('ROLLBACK');throw err}
  finally{db.close()}
}
function reverse(changes,file){
  const originals=JSON.parse(fs.readFileSync(file,'utf8'));
  ensure(Array.isArray(originals)&&originals.length===changes.reduce((n,x)=>n+x.edits.length,0),'Wrong backup scope');
  return changes.map(x=>({...x,edits:x.edits.map(e=>{
    const old=originals.find(item=>item.session===x.session.id&&item.id===e.row.id&&item.run===e.run);
    ensure(old&&old.after===sha(e.row.payload_json),'Rollback refused after subsequent changes');
    ensure(Array.isArray(old.stages)&&old.stages.every(stage=>
      stage.type==='generate'?typeof stage.content==='string':
      stage.type==='local_agent_tool_call'?e.prior.some(s=>s.type===stage.type&&s.content.toolCallId===stage.content?.toolCallId):
      stage.type==='local_agent_progress'&&stage.content?.type==='progress')&&
      timeline.textOf(old.stages)===timeline.textOf(e.prior),'Backup does not preserve the original text');
    const next=replaceStages(e.row.payload_json,e.prior,old.stages);
    ensure(sha(next)===old.before,'Backup digest mismatch');
    return {...e,next};
  })}));
}
module.exports={plan,backup,commit,reverse};

// Intentionally separate from send, startup, MCP and automatic retries.
// Reads an explicit set of session and run IDs. Default mode is read-only.
if(require.main===module){
  try{
    const [mode='--check',...extra]=process.argv.slice(2);
    const {targets,backupFile}=JSON.parse(fs.readFileSync(0,'utf8').replace(/^\uFEFF/,''));
    ensure(!extra.length&&['--check','--apply','--rollback'].includes(mode)&&Array.isArray(targets)&&targets.length,'Invalid maintenance request');
    const changes=plan(targets,store.database,{undo:mode==='--rollback'});
    const summary=changes.flatMap(x=>x.edits.map(e=>e.counts||{rollback:true}));
    if(mode!=='--check'){
      ensure(typeof backupFile==='string'&&path.isAbsolute(backupFile)&&path.extname(backupFile)==='.json'&&
        !path.relative(path.dirname(backupFile),fs.realpathSync.native(path.dirname(backupFile))),'Physical backup directory required');
      if(mode==='--apply'&&summary.some(x=>x.changed)){
        backup(changes,backupFile);
        commit(changes,store.database);
      }else if(mode==='--rollback'){
        ensure(fs.lstatSync(backupFile).isFile(),'Invalid backup file');
        commit(reverse(changes,backupFile),store.database);
      }
    }
    console.log(JSON.stringify({mode,reviewed:summary}));
  }catch{
    console.error('Cannot confirm history operation. Check original session, native logs, writer and backup. Never resend.');
    process.exitCode=1;
  }
}
