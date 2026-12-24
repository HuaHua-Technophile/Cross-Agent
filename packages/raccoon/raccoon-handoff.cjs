'use strict';
// Read-only snapshot. Never print titles, messages, tool arguments or account data.
const {parseArgs}=require('node:util');
const {setTimeout:sleep}=require('node:timers/promises');
const fs=require('node:fs');
const path=require('node:path');
const validId=v=>typeof v==='string' && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,255}$/.test(v);

function workspaceReady(s,entries) {
  const grant=s.clientWorkspaceGrant, binding=s.clientBinding;
  if(grant?.kind!=='selected-workspace'||grant.version!==1||!grant.workspaceId||
     binding?.workspaceInputKind!=='project_workspace'||s.workspace_dir!==grant.path||
     binding.workspaceDir!==grant.path||binding.selectedWorkspaceDir!==grant.path)return false;
  const match=entries.find(e=>e.origin==='desktop' && e.workspace?.id===grant.workspaceId &&
    e.workspace.explicitlySelected===true);
  if(!match||!path.isAbsolute(grant.path)||path.resolve(grant.path)!==grant.path)return false;
  try{return fs.realpathSync.native(grant.path).toLowerCase()===match.path.toLowerCase();}
  catch{return false;}
}

function inspect(store,sid,after){
  const {db,repo}=store.connect(store.database,true);
  try {
    db.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=250; BEGIN');
    const rows=db.prepare("SELECT id,display_message_count AS count FROM sessions WHERE available=1 AND chat_type='local_agent' AND json_extract(payload_json,'$.clientBinding.acpSessionId')=? LIMIT 2").all(sid);
    if(rows.length!==1)return {ready:false,issues:[rows.length?'ambiguous-session':'session-not-found']};
    const {id,count}=rows[0],s=repo.getSession(id),b=s.clientBinding,model=b.modelBinding?.model;
    // A single desktop answer may span several native rows. Test the whole final group.
    const last=db.prepare(`SELECT role,turn_id,run_id,seq,display_group_seq,
      json_extract(payload_json,'$.content.status') AS status,
      json_extract(payload_json,'$.content.crossAgent.owner') IS NOT NULL AS external,
      COALESCE(json_extract(payload_json,'$.content.replyPending'),0) OR
      COALESCE(json_extract(payload_json,'$.replyPending'),0) AS pending
      FROM messages WHERE session_id=? AND active=1 AND visible=1 AND display_group_seq=(
        SELECT MAX(display_group_seq) FROM messages WHERE session_id=? AND active=1 AND visible=1)
      ORDER BY seq DESC`).all(id,id);
    const previous=after && db.prepare("SELECT MAX(seq) AS seq FROM messages WHERE session_id=? AND active=1 AND visible=1 AND role='assistant' AND turn_id=?").get(id,after);
    db.exec('COMMIT');
    const head=last[0],run=head?.turn_id, status=head?.status||'pending';
    const pending=last.some(x=>x.pending===1)||!!s.clientPendingHistoryRunId;
    const workspaceAuthorized=workspaceReady(s,store.projects());
    const issues=[];
    if(!workspaceAuthorized)issues.push('workspace-not-confirmed');
    if(b.taskId!==id || b.acpSessionId!==sid || !validId(id))issues.push('binding-mismatch');
    if(b.continuationSupported!==true)issues.push('continuation-not-supported');
    try{store.checkHandoff(s)}catch{issues.push('desktop-change-pending')}
    if(s.clientReplayTimeout || b.recovery?.replayAbandoned)issues.push('history-replay-pending');
    if(!validId(run)||run!==s.clientLastPromptRunId||
      last.some(x=>x.turn_id!==run||x.run_id!==run))issues.push('turn-mismatch');
    if(!head || last.some(x=>x.role!=='assistant'||(x.status && x.status!=='complete')) ||
       status!=='complete'||pending)issues.push('answer-not-complete');
    if(after && previous?.seq==null)issues.push('unknown-previous-turn');
    else if(after && !(head?.seq>previous.seq && run!==after))issues.push('no-new-turn');
    if(!validId(model)||!b.modelBinding?.bindingId||
       (s.modelSelection?.model && s.modelSelection.model!==model))issues.push('model-binding-mismatch');
    let proof={modelCheck:'unverified',runtimeModels:[]};
    if(validId(run) && validId(model) && !issues.includes('no-new-turn') && status==='complete'){
      try {proof=store.evidence(sid,run,model);}catch{}
      if(proof.modelCheck!=='verified')issues.push('runtime-model-'+proof.modelCheck);
      if(proof.writerProbe!=='readable')issues.push(proof.writerProbe==='busy'?'writer-busy':'writer-unknown');
    } else if(!issues.length)issues.push('runtime-model-unverified');
    return {sessionId:sid,desktopId:validId(id)?id:null,runId:validId(run)?run:null,
      messages:count,status:['running','complete','pending','paused','error','cancelled','interrupted','cancelling'].includes(status)?status:'unknown',
      lastRole:['assistant','user'].includes(head?.role)?head.role:null,
      adapterWritten:!!head?.external,replyPending:pending,workspaceAuthorized,
      continuationSupported:b.continuationSupported===true,model:validId(model)?model:null,
      runtimeModels:proof.runtimeModels.filter(validId),modelCheck:proof.modelCheck,writerProbe:proof.writerProbe||'unknown',ready:!issues.length,issues};
  }finally{db.close()}
}

function sidebar(store,project){
  const {cwd}=store.resolveTarget({project});
  const {db,repo}=store.connect(store.database,true);
  try {
    db.exec('PRAGMA query_only=ON; BEGIN');
    const list=[];
    let offset=0;
    do{
      const page=repo.listSessions({chatTypes:['local_agent'],offset,limit:100,includeWaitingInput:true});
      for(const s of page.sessions){
        const dir=s.clientWorkspaceGrant?.path||s.workspace_dir;
        if(typeof dir!=='string'||dir.toLowerCase()!==cwd.toLowerCase())continue;
        const last=store.current(repo,s.id);
        list.push({desktopId:s.id,sessionId:s.clientBinding?.acpSessionId,runId:last.runId,
          status:last.content?.status||'unknown',updated:last.content?.crossAgent?.updated||s.updated_at,
          waiting:!!s.waitingForInput,adapterWritten:!!last.content?.crossAgent});
      }
      offset+=page.sessions.length;
      if(!page.sessions.length||offset>=page.paging.total)break;
    }while(true);
    db.exec('COMMIT');
    return list;
  }finally{db.close()}
}
async function main(){
  const {values:v}=parseArgs({options:{inspect:{type:'string'},wait:{type:'string'},after:{type:'string'},sidebar:{type:'string'}}});
  const secs=Number(v.wait??0);
  if(v.sidebar && !v.inspect && !v.after && Number.isInteger(secs)&&secs>=0&&secs<=3600){
    const store=require('./raccoon-store.cjs');
    const deadline=performance.now()+secs*1000;
    let prior;
    do {
      const next=JSON.stringify(sidebar(store,v.sidebar));
      if(next!==prior)console.log(next);
      prior=next;
      if(performance.now()>=deadline)return;
      await sleep(Math.min(1000,Math.max(0,deadline-performance.now())));
    }while(true);
  }
  if(!validId(v.inspect)||v.after!==undefined&&!validId(v.after)||!Number.isInteger(secs)||secs<0||secs>3600){
    process.stderr.write('Usage: node raccoon-handoff.cjs --inspect ACP_ID [--wait 0..3600] [--after RUN_ID]\n');
    process.exitCode=1;return;
  }
  const store=require('./raccoon-store.cjs');
  const deadline=performance.now()+secs*1000;
  for(;;){
    let result;
    try{result=inspect(store,v.inspect,v.after);}
    catch(e){if(![5,6].includes(e.errcode))throw e;result={ready:false,issues:['storage-busy']};}
    const remaining=deadline-performance.now();
    const blocked=result.issues.some(i=>['workspace-not-confirmed','binding-mismatch','ambiguous-session','unknown-previous-turn','model-binding-mismatch','runtime-model-mismatch'].includes(i));
    if(result.ready||remaining<=0||blocked){
      result.timedOut=!!secs&&!result.ready&&!blocked&&remaining<=0;
      console.log(JSON.stringify(result));
      process.exitCode=result.ready?0:result.timedOut?3:2;
      return;
    }
    await sleep(Math.min(800,remaining));
  }
}
module.exports={inspect,workspaceReady,sidebar};
if(require.main===module)main().catch(()=>{console.error('Handoff inspection failed. Check local storage and compatibility.');process.exitCode=1;});
