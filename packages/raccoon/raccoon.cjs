'use strict';
const {spawn} = require('node:child_process');
const {createInterface} = require('node:readline');
const {randomUUID,createHash} = require('node:crypto');
const {parseArgs} = require('node:util');
const path = require('node:path');
const fs = require('node:fs');
const {values:args}=parseArgs({options:{
  thinking:{type:'string'},'context-window':{type:'string'},acp:{type:'boolean'}, models:{type:'boolean'}, model:{type:'string'}, title:{type:'string'}, inspect:{type:'string'},progress:{type:'string'},
  cwd:{type:'string'}, ask:{type:'string'}, resume:{type:'string'},
  doctor:{type:'boolean'}, timeout:{type:'string'}, last:{type:'string'},
  projects:{type:'boolean'},project:{type:'string'},resolve:{type:'boolean'},after:{type:'string'},
  recover:{type:'string'},run:{type:'string'},
  watch:{type:'string'},compat:{type:'boolean'},active:{type:'boolean'}
}});
if ([args.acp,args.models,args.projects,args.resolve,args.doctor,args.compat,args.active,args.watch!==undefined,args.recover!==undefined,args.inspect!==undefined,args.progress!==undefined,args.last!==undefined,args.ask!==undefined].filter(Boolean).length!==1)
  throw Error('Choose one: --doctor, --compat, --models, --projects, --resolve, --active, --watch ID, --recover ID --run ID, --inspect ID, --progress ID, --last ID, --ask TEXT, --acp');
if(args.compat){
  const report=require('./raccoon-compat.cjs').inspect();
  console.log(JSON.stringify(report,null,2));
  process.exitCode=report.compatible?0:1;
  return;
}
const store = require('./raccoon-store.cjs');
if(args.run!==undefined&&!args.recover)throw Error('--run requires --recover');
if(args.after!==undefined && (!args.resume||!args.after))throw Error('--after requires --resume and the completed run ID');
if(args.recover!==undefined){
  if(!args.run||!args.recover)throw Error('Use --recover ACP_ID --run RUN_ID');
  console.log(JSON.stringify(store.recover(args.recover,args.run)));
  process.exit(0);
}
if(args.acp&&(args.project!==undefined||args.cwd!==undefined))throw Error('Set cwd in ACP session/new');
if(args.projects){
  console.log(JSON.stringify(store.projects().map(({name,path,origin,workspace})=>({name,path,origin,workspaceId:workspace?.id})),null,2));
  process.exit(0);
}
const contextWindow=args['context-window']===undefined?undefined:Number(args['context-window']);
if(contextWindow!==undefined&&(!Number.isSafeInteger(contextWindow)||contextWindow<=0))throw Error('Invalid context window');
if(args.resolve){
  const {cwd,project,origin,workspace}=store.resolveTarget(args);
  const desktopWorkspaceEvidence=origin==='desktop'&&workspace?.explicitlySelected===true&&
    typeof workspace.id==='string'&&workspace.id.trim()?'selected-workspace':'unconfirmed';
  const prefs=require('./selection.cjs').policy('raccoon');
  const resolved=!args.model&&prefs.saved()?prefs.forSend(store.catalog(),{contextWindow,thinking:args.thinking}):{model:args.model,contextWindow,thinking:args.thinking};
  const b=store.binding(resolved.model,resolved.contextWindow,resolved.thinking);
  console.log(JSON.stringify({cwd,project,origin,desktopWorkspaceEvidence,model:b.model,contextWindow:b.contextWindow,thinking:resolved.thinking??null,maxOutputTokens:b.maxTokens}));
  process.exit(0);
}
if (args.resume!==undefined && (!args.resume || args.ask===undefined || args.title!==undefined))
  throw Error('--resume requires an ACP session ID and --ask. Do not specify a new title.');
if (args.ask==='-') args.ask=fs.readFileSync(0,'utf8').replace(/^\uFEFF/,'').replace(/(?:\r?\n)+$/,'');
const timeout=Number(args.timeout??110);
if(!Number.isInteger(timeout)||timeout<1||timeout>86400||args.acp&&args.timeout)
  throw Error('--timeout requires a CLI timeout in seconds (1 to 86400)');
if(args.doctor){
  fs.accessSync(store.exe,fs.constants.R_OK);
  const {db,repo}=store.connect();
  try {
    const health=db.prepare('PRAGMA quick_check').get().quick_check;
    const list=repo.listSessions({limit:1,offset:0,chatTypes:['local_agent']});
    const model=store.binding().model;
    console.log(JSON.stringify({desktopPackage:store.desktopVersion,storage:health,
      desktopSessions:list.paging.total,defaultModel:model,workspace:process.cwd()}));
    if(health!=='ok') process.exitCode=1;
  } finally {db.close();}
  process.exit();
}
if(args.models){console.log(JSON.stringify(require('./selection.cjs').policy('raccoon').describe(store.catalog())));process.exit(0)}
function lookup(sid,connection){
  const {db,repo}=connection||store.connect();
  try {
    if(!connection)db.exec('BEGIN');
    const rows=db.prepare("select id from sessions where available=1 and chat_type='local_agent' and json_extract(payload_json,'$.clientBinding.acpSessionId')=? limit 2").all(sid);
    if(rows.length!==1)throw Error('Desktop binding missing or ambiguous');
    return repo.getSession(rows[0].id);
  } finally {if(!connection)db.close();}
}
if(args.active){
  const {db}=store.connect();
  try{
    const rows=db.prepare(`SELECT s.id AS desktopId, s.title, s.workspace_dir AS workspace,
       json_extract(s.payload_json,'$.clientBinding.acpSessionId') AS sessionId,
       m.run_id AS runId, m.updated_at_ms AS updated
       FROM sessions s JOIN messages m ON m.session_id=s.id
       AND m.run_id=json_extract(s.payload_json,'$.clientLastPromptRunId')
       WHERE s.available=1 AND m.active=1 AND m.role='assistant'
       AND json_extract(m.payload_json,'$.content.crossAgent.owner') IS NOT NULL
       AND json_extract(m.payload_json,'$.content.status')='running'
       ORDER BY m.updated_at_ms DESC`).all();
    console.log(JSON.stringify(rows));
  }finally{db.close();}
  process.exit(0);
}
if(args.watch!==undefined){
  const s=lookup(args.watch);
  const started=Date.now();
  let previous='';
  function poll(){
    const {db,repo}=store.connect();
    try{
      const {runId,content}=store.current(repo,s.id);
      if(!content || runId!==s.clientLastPromptRunId)throw Error('Turn changed or no longer available');
      const event={sessionId:args.watch,runId,status:content.status,progress:store.progress(content),updated:content.crossAgent?.updated,
        tools:content.crossAgent?.tools,text:content.stages?.filter(x=>x.type==='generate').map(x=>x.content).join('')};
      const line=JSON.stringify(event);
      if(line!==previous)console.log(line);
      previous=line;
      if(content.status!=='running'){process.exitCode=content.status==='complete'?0:1;return;}
      if(Date.now()-started>=timeout*1000){console.error('Watch timed out; the agent was not cancelled');process.exitCode=3;return;}
      setTimeout(poll,500);
    }finally{db.close();}
  }
  poll();
  return;
}
if(args.inspect!==undefined || args.last!==undefined || args.progress!==undefined){
  const sid=args.inspect??args.last??args.progress;
  const {db,repo}=store.connect();
  try {
    db.exec('BEGIN');
    const s=lookup(sid,{db,repo});
    if(args.progress!==undefined){
      const message=repo.getMessagePage(s.id,1,0).messages.at(-1);
      const runId=s.clientLastPromptRunId;
      const content=message?.contents?.at(-1)?.content;
      if(!runId||message?.role!=='assistant'||message.turn_id!==runId||!content?.crossAgent||
         message.contents.some(part=>part.turn_id!==runId))
        throw Error('No matching external turn. Check the original session.');
      const target=store.resolveTarget({cwd:args.cwd,project:args.project});
      if(!s.workspace_dir||path.relative(target.cwd,s.workspace_dir))throw Error('Unexpected workspace directory');
      const progress=store.progress(content);
      progress.updated=Number.isSafeInteger(progress.updated)&&progress.updated>0?progress.updated:null;
      const status=['running','complete','error','interrupted','cancelled','paused','pending','cancelling'].includes(content.status)?content.status:'unknown';
      let desktopWorkspaceEvidence='unconfirmed';
      try{if(require('./raccoon-handoff.cjs').workspaceReady(s,store.projects()))desktopWorkspaceEvidence='selected-workspace';}catch{}
      db.exec('COMMIT');
      console.log(JSON.stringify({desktopId:s.id,sessionId:sid,runId,status,updated:progress.updated,progress,desktopWorkspaceEvidence,
        desktopReplayPaused:s.clientStoragePausedRunId===runId}));
      return;
    }
    const list=repo.listSessions({limit:100,offset:0,chatTypes:['local_agent'],includeWaitingInput:true});
    const page=repo.getMessagePage(s.id,2,0);
    const position=list.sessions.findIndex(x=>x.id===s.id);
    const last=page.messages.at(-1);
    const run=s.clientLastPromptRunId;
    const live=last?.role==='assistant'?last.contents.at(-1)?.content:null;
    db.exec('COMMIT');
    if(live&&(!run||last.turn_id!==run||last.contents.at(-1)?.turn_id!==run))
      throw Error('Current desktop response belongs to another turn');
    let answer,inputSha256;
    if(args.last!==undefined){
      store.checkHandoff(s);
      if(!run || last?.role!=='assistant' || last.turn_id!==run || live?.status!=='complete' ||
        last.contents.some(item=>item.turn_id!==run || item.content?.replyPending || item.replyPending ||
          (item.content?.status && item.content.status!=='complete')))
        throw Error('No completed response for the latest desktop turn');
      answer=last.contents.filter(item=>item.turn_id===run && item.content?.status==='complete')
        .flatMap(item=>item.content.stages || [])
        .filter(stage=>stage.type==='generate' && typeof stage.content==='string')
        .map(stage=>stage.content).join('');
      if(!answer.trim())throw Error('No saved final text; do not retry automatically');
      const user=page.messages.at(-2);
      const part=user?.contents?.[0];
      if(user?.role==='user' && user.turn_id===run && user.contents.length===1 &&
         part?.turn_id===run && typeof part.content==='string'){
        const text=part.content.replace(/\r\n/g,'\n').replace(/\n+$/,'');
        inputSha256=createHash('sha256').update(text,'utf8').digest('hex');
      }
    }
    let desktopWorkspaceEvidence='unconfirmed';
    try{if(require('./raccoon-handoff.cjs').workspaceReady(s,store.projects()))desktopWorkspaceEvidence='selected-workspace';}
    catch{} // An unreadable project registry cannot grant desktop access or hide a diagnostic.
    console.log(JSON.stringify({desktopId:s.id,title:s.title,sessionId:sid,desktopWorkspaceEvidence,
      desktopReplayPaused:Boolean(run&&run===s.clientStoragePausedRunId),model:s.clientBinding.modelBinding.model,
      workspace:s.workspace_dir,contextWindow:s.clientBinding.modelBinding.contextWindow,thinking:live?.crossAgent?.thinking??null,messages:page.paging.total,positionInFirst100:position<0?null:position+1,
      status:live?.status,progress:store.progress(live),tools:require('./raccoon-timeline.cjs').actualTools(live?.crossAgent?.tools),updated:live?.crossAgent?.updated,
      partial:live?.status==='running'?live.stages.filter(x=>x.type==='generate').map(x=>x.content).join(''):undefined,
      ...store.evidence(sid,run,s.clientBinding.modelBinding.model,{thinking:live?.crossAgent?.thinking,contextWindow:s.clientBinding.modelBinding.contextWindow}),answer,inputSha256},null,2));
  } finally {db.close();}
  process.exit(0);
}
if (!args.acp && !args.ask?.trim()) throw Error('Use --models, --inspect ACP_ID, --ask TEXT [--model ID] [--cwd DIR] [--title TITLE] [--resume ACP_ID], or --acp');
const cwd=store.resolveTarget({project:args.project,cwd:args.cwd??(args.project===undefined?
  (args.resume?lookup(args.resume).workspace_dir:process.cwd()):undefined)}).cwd;
function newChoice(){
  return require('./selection.cjs').policy('raccoon').forSend(store.catalog(),{model:args.model,contextWindow,thinking:args.thinking});
}
if(!args.resume&&!args.acp)newChoice();
const native=spawn(store.exe,[],{cwd,windowsHide:true,stdio:['pipe','pipe','pipe'],
  env:{...require('./environment.cjs')(),BOX_AGENT_HOME:store.agentHome}});
const pending=new Map(),sessions=new Map();
const allowedMethods=new Set(['initialize','session/new','session/load','session/resume','session/close',
  'session/prompt','session/cancel','session/list']);
let inputClosed=false;
const out=obj=>!inputClosed&&process.stdout.write(JSON.stringify(obj)+'\n');
const send=obj=>native.stdin.write(JSON.stringify(obj)+'\n');
const request=(id,method,params)=>incoming({jsonrpc:'2.0',id,method,params});
let result,closing=false,canClose=false,ackTimer;
// The ordinary PC runner routes fd 3 to its own stderr. Never stream ACP
// reasoning, raw tool parameters, output, permission objects or prior history.
let events=!args.acp && args.ask && process.env.CROSS_AGENT_RECEIPT_ID &&
  ['counts','text'].includes(process.env.CROSS_AGENT_RUN_EVENTS) && process.env.CROSS_AGENT_RUN_EVENTS;
function progressEvent(info,turn,event,fields={}){
  if(!events)return;
  const line=Buffer.from(JSON.stringify({event,requestId:process.env.CROSS_AGENT_RECEIPT_ID,
    sessionId:info.sid,desktopId:info.id,runId:turn.run,elapsedMs:Date.now()-turn.start,...fields})+'\n');
  try{
    for(let i=0;i<line.length;){
      const n=fs.writeSync(3,line,i,line.length-i);
      if(!n)throw Error('No progress sink');
      i+=n;
    }
  }catch{events=false} // Losing the observer never starts or cancels a task.
}
function interruptAll(status){
  for(const info of sessions.values()){
    if(!info.turn)continue;
    clearTimeout(info.turn.flushTimer);
    try{store.checkpoint(info,info.turn,status)}catch(e){console.error(e.message)}
    delete info.turn;
  }
}
const callbacks=require('./raccoon-callbacks.cjs').callbacks(send,out);
let cancelTimer;
function cancelTurn(p){
  const info=sessions.get(p?.sessionId),turn=info?.turn;
  if(!turn||turn.cancelRequested||[p._meta?.turnId,p._meta?.turn_id,p._meta?.runId]
    .some(id=>id!=null&&id!==turn.run))return false;
  turn.cancelRequested=true;
  send({jsonrpc:'2.0',method:'session/cancel',params:{sessionId:info.sid}});
  callbacks.finish(turn);
  return true;
}
const timer=args.acp?null:setTimeout(()=>{
  for(const [sessionId] of sessions)if(cancelTurn({sessionId})){
    cancelTimer=setTimeout(()=>fail('Timed out. Cancellation unconfirmed. Inspect the original run.'),10000);
    return;
  }
  fail('Timed out before dispatch. Inspect the original session.');
},timeout*1000);
function close() {
  if(closing)return;
  closing=true;
  interruptAll('interrupted');
  clearTimeout(timer);
  clearTimeout(ackTimer);
  clearTimeout(cancelTimer);
  native.stdin.end();
  setTimeout(()=>native.kill(),4000).unref();
}
function fail(message) {
  console.error(String(message).slice(0,320));
  process.exitCode=1;
  close();
}
function reply(obj) {
  if(args.acp) return out(obj);
  if(obj.method==='session/request_permission'){
    send({jsonrpc:'2.0',id:obj.id,result:{outcome:{outcome:'cancelled'}}});return;
  }
  if(obj.method){
    if(obj.id!=null)send({jsonrpc:'2.0',id:obj.id,error:{code:-32601,message:'Interactive client required'}});
    return;
  }
  if(obj.id===4 && result){
    const confirmed=!obj.error || obj.error.code===-32002;
    const afterClose=store.evidence(result.sessionId,result.runId,result.model,result);
    out({...result,...afterClose,closeAcknowledged:confirmed});
    if(afterClose.modelCheck==='mismatch'||afterClose.runtimeSettingsCheck==='mismatch')process.exitCode=2;
    if(!confirmed)console.error('Answer saved; native close unconfirmed. Check before handoff.');
    return close();
  }
  if(obj.error)return fail(obj.error.message);
  if(obj.id===1){
    canClose=!!obj.result?.agentCapabilities?.sessionCapabilities?.close;
    request(2,args.resume?'session/load':'session/new',{cwd,mcpServers:[],...(args.resume?{sessionId:args.resume}:{})});
  }
  if(obj.id===2)request(3,'session/prompt',{sessionId:args.resume||obj.result.sessionId,prompt:[{type:'text',text:args.ask}]});
  if(obj.id===3){
    if(!result&&obj.result?.stopReason==='cancelled')return fail('Cancellation confirmed by Box Agent. Inspect original history.');
    if(!result)return fail('No completed text reply: '+obj.result?.stopReason);
    clearTimeout(timer);
    if(canClose){
      ackTimer=setTimeout(()=>reply({id:4,error:{code:-1}}),5000);
      return request(4,'session/close',{sessionId:result.sessionId});
    }
    out({...result,closeAcknowledged:false});close();
  }
}
function resumeInfo(sid,dir){
  const s=lookup(sid);
  if(s.clientBinding.taskId!==s.id || s.workspace_dir.toLowerCase()!==dir.toLowerCase())throw Error('Session/workspace mismatch');
  if(args.model && s.clientBinding.modelBinding.model!==args.model)throw Error('Use original session model');
  store.checkHandoff(s);
  store.checkWorkspace(s);
  if(args.after!==undefined && args.after!==s.clientLastPromptRunId)
    throw Error('Unexpected desktop turn. Inspect the session again before resuming.');
  const conn=store.connect();let thinking;
  try{thinking=store.current(conn.repo,s.id).content?.crossAgent?.thinking}finally{conn.db.close()}
  if(contextWindow!=null&&s.clientBinding.modelBinding.contextWindow!==contextWindow)throw Error('Use original session context window');
  if(args.thinking!=null&&args.thinking!==thinking)throw Error('Use original session thinking level');
  return {id:s.id,sid,cwd:dir,thinking,binding:s.clientBinding.modelBinding,persisted:true,started:s.created_at,revision:s.clientBinding.historyRevisionId,
    lastRun:s.clientLastPromptRunId,sessionMode:s.clientTaskType==='code'?'code_agent':s.clientBinding.sessionMode,
    projectRoot:s.clientBinding.workspaceInputKind==='project_workspace'?dir:null};
}
function incoming(obj){
  if(closing||inputClosed)return;
  if(!obj||typeof obj!=='object'||Array.isArray(obj))
    return reply({jsonrpc:'2.0',id:null,error:{code:-32600,message:'Invalid ACP request'}});
  try {
    const {method,id,params:p}=obj;
    if(method===undefined)return callbacks.respond(obj);
    if(method==='session/cancel'){
      if(id!=null)return reply({jsonrpc:'2.0',id,error:{code:-32600,message:'Cancellation must be a notification'}});
      cancelTurn(p);return;
    }
    if(!allowedMethods.has(method)){
      if(id==null)return;
      return reply({jsonrpc:'2.0',id,error:{code:-32601,message:'Unsupported ACP method. Desktop model and permissions are fixed for this session.'}});
    }
    let info,turn;
    if(id==null && ['session/new','session/load','session/resume','session/close','session/prompt'].includes(method))
      throw Error('A request ID is required');
    if(id!=null && pending.has(id))throw Error('Duplicate ACP request ID');
    if(method==='session/close'){
      info=sessions.get(p.sessionId);
      if(!info || info.turn || info.releasing || id==null)
        throw Error('Cannot close unknown, busy or releasing session');
      info.releasing=true;
    }
    if(method==='session/new'||method==='session/load'||method==='session/resume'){
      if(method!=='session/new' && (sessions.has(p.sessionId) ||
        [...pending.values()].some(x=>['session/load','session/resume'].includes(x.method)&&x.info.sid===p.sessionId)))
        throw Error('Session already loaded. Close it before reloading.');
      const target=store.resolveTarget({cwd:p.cwd});
      const dir=target.cwd;
      if(method==='session/new'){
        const choice=newChoice();
        info={id:randomUUID(),...target,binding:store.binding(choice.model,choice.contextWindow,choice.thinking),thinking:choice.thinking,started:Date.now()};
      }else info=resumeInfo(p.sessionId,dir);
      const isProject=info.persisted?!!info.projectRoot:!!target.workspace;
      const mode=info.persisted?(info.sessionMode||'general'):(target.workspace?.taskType==='code'?'code_agent':'general');
      obj.params=store.wire.acpRequestParams(method,{...p,cwd:dir,_meta:{
        taskId:info.id,session_mode:mode,llm_binding:info.binding,permission_mode:'default',
        // Box Agent reads the thinking switch and level at session initialization.
        ...(info.thinking?{deep_think:info.thinking!=='off',raccoon_thinking_level:info.thinking}:{}),
        ...(isProject?{workspace_layout:{selected_root_dir:dir,selected_root_kind:fs.existsSync(path.join(dir,'.git'))?'code':'plain',
          project_root_dir:dir,upgrade_reason:null,fallback_applied:false}}:{}),
        filesystem_policy:{filesystem_scope:'session_workspace',session_workspace_root:dir,allowed_directories:[]}
      }});
    }
    if(method==='session/prompt'){
      info=sessions.get(p.sessionId);
      if(!info||info.turn||info.releasing)throw Error(info?'Busy session':'Load the desktop session before sending');
      if(!Array.isArray(p.prompt)||!p.prompt.length||p.prompt.some(x=>x?.type!=='text'||typeof x.text!=='string'))throw Error('Only text tasks are supported');
      const input=p.prompt.map(x=>x.text).join('\n');
      const title=Array.from((args.title||input).replace(/[\x00-\x1f\x7f]+/g,' ').trim()).slice(0,64).join('');
      if(!title || !input.trim())throw Error('Empty title or prompt');
      turn={input,title,thinking:info.thinking,run:randomUUID(),userId:randomUUID(),start:Date.now(),output:'',tools:[],savedAt:0};
      const {seed}=store.beginTurn(info,turn);
      try{
        obj.params=store.wire.acpRequestParams(method,{...p,_meta:{turnId:turn.run,llm_binding:info.binding,...(info.thinking?{raccoon_thinking_level:info.thinking}:{}),
          ...(seed?{session_continuation:seed}:{})}});
      }catch(e){
        store.checkpoint(info,turn,'error');
        throw e;
      }
      info.turn=turn;info.persisted=true;info.lastRun=turn.run;

      // Publish only identifiers before sending. The parent may be waiting synchronously.
      const receiptId=process.env.CROSS_AGENT_RECEIPT_ID;
      if(!args.acp&&receiptId&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(receiptId)){
        try{
          const file=path.join(require('node:os').homedir(),'AppData','Local','Cross-Agent','oss-raccoon','receipts',receiptId.toLowerCase()+'.json');
          if(JSON.parse(fs.readFileSync(file,'utf8')).status==='reserved')
            fs.writeFileSync(file+'.turn',JSON.stringify({sessionId:info.sid,runId:turn.run}),{flag:'wx',mode:0o600});
        }catch{console.error('Progress link unavailable. Inspect the native session. Do not resend.')}
      }
      progressEvent(info,turn,'dispatch',{model:info.binding.model});
      if(!args.acp)console.error(JSON.stringify({event:'dispatch',sessionId:info.sid,desktopId:info.id,
        runId:turn.run,model:info.binding.model}));
    }
    if(id!=null)pending.set(id,{method,info,turn});
    send(obj);
  } catch(e){reply({jsonrpc:'2.0',id:obj.id,error:{code:-32602,message:e.message}});}
}
function receive(obj){
  if(closing)return;
  if(!obj||typeof obj!=='object'||Array.isArray(obj))return fail('Invalid native ACP frame');
  if(args.acp&&obj.method&&obj.id!=null)return callbacks.receive(obj,sessions.get(obj.params?.sessionId)?.turn);
  if(obj.method==='session/update'){
    const p=obj.params,u=p?.update,info=sessions.get(p?.sessionId),t=info?.turn;
    if(['tool_call','tool_call_update'].includes(u?.sessionUpdate)&&
       require('./raccoon-timeline.cjs').telemetry(u.toolCallId))return;
    if(t && u){
      // Replay and late frames carrying an explicit foreign run must not enter this answer.
      if([p._meta?.turnId,p._meta?.turn_id,p._meta?.runId,u._meta?.turnId,u._meta?.turn_id,u._meta?.runId]
        .some(id=>id!=null && id!==t.run))return;
      if(args.acp)p._meta={...p._meta,turnId:t.run,desktopId:info.id,executionSource:'external-acp',nativeDesktopOwned:false};
      const chunk=u.sessionUpdate==='agent_message_chunk' && u.content?.type==='text';
      if(chunk && typeof u.content.text!=='string')return fail('Invalid native text chunk');
      if(chunk)t.output+=u.content.text;
      if(events&&chunk&&(events==='text'||!t.lastCount||Date.now()-t.lastCount>=500)){
        t.lastCount=Date.now();
        progressEvent(info,t,'answer',{chars:t.output.length,...(events==='text'?{delta:u.content.text}:{})});
      }
      const tool=['tool_call','tool_call_update'].includes(u.sessionUpdate)&&u.toolCallId;
      if(tool){
        const entry=require('./raccoon-timeline.cjs').capture(t,u);
        if(events&&entry){
          const state=entry.status||'unconfirmed';
          t.reported??=new Map();
          if(t.reported.get(entry.id)!==state){
            t.reported.set(entry.id,state);
            progressEvent(info,t,'tool',{ordinal:t.tools.indexOf(entry)+1,
              name:entry.name||entry.kind||'other',status:state});
          }
        }
        if(entry&&Array.isArray(u.locations))entry.files=u.locations.map(x=>store.workspaceFile(info.cwd,x?.path)).filter(Boolean).slice(0,16);
      }
      if(tool||chunk){
        // A terminal tool update can arrive milliseconds after its start.
        // Flush the trailing edge even if the next operation stays quiet.
        const flush=()=>{
          clearTimeout(t.flushTimer);
          t.flushTimer=null;
          if(closing||info.turn!==t)return;
          try{store.checkpoint(info,t);t.savedAt=Date.now()}catch(e){console.error('Progress update: '+e.message)}
        };
        const delay=(tool?150:450)-(Date.now()-t.savedAt);
        if(delay<=0)flush();
        else if(!t.flushTimer)t.flushTimer=setTimeout(flush,delay).unref();
      }
    }
  }
  if(obj.method)return reply(obj);
  // A repeated response (especially session/load) must never trigger another CLI prompt.
  if(!pending.has(obj.id))return;
  const {method,info,turn}=pending.get(obj.id);
  pending.delete(obj.id);
  if(!obj.error && (!obj.result || typeof obj.result!=='object' || Array.isArray(obj.result)))
    obj={jsonrpc:'2.0',id:obj.id,error:{code:-32603,message:'Missing native ACP result. Inspect the original session.'}};
  if(method==='session/close'){
    info.releasing=false;
    if(!obj.error||obj.error.code===-32002)sessions.delete(info.sid);
    if(closing)return;
    return reply(obj);
  }
  if(turn && info.turn!==turn)return;
  if(turn){
    clearTimeout(cancelTimer);
    progressEvent(info,turn,'stopped',{reason:['end_turn','cancelled','max_tokens','max_turn_requests','refusal'].includes(obj.result?.stopReason)?obj.result.stopReason:'unconfirmed',
      chars:turn.output.length,tools:turn.tools.length});
    callbacks.finish(turn);
    if(obj.result)obj.result._meta={...obj.result._meta,turnId:turn.run,desktopId:info.id,executionSource:'external-acp',nativeDesktopOwned:false};
  }
  if(turn && (obj.error||obj.result?.stopReason!=='end_turn'||!turn.output.trim())){
    try{
      store.checkpoint(info,turn,obj.result?.stopReason==='cancelled'?'cancelled':'error');
      if(obj.result)obj.result._meta.historySaved=true;
    }catch(e){
      if(obj.result)obj.result._meta.historySaved=false;
      console.error(e.message);
    }
  }
  if(turn){
    clearTimeout(turn.flushTimer);delete info.turn;
    if(inputClosed&&![...sessions.values()].some(s=>s.turn))queueMicrotask(close);
  }
  if(obj.error){
    if(obj.error.code===-32012 || /SESSION_BUSY|writer_lock/.test(obj.error.message||''))
      obj.error.message='SESSION_BUSY: finish the other writer and inspect the saved turn before resuming. Do not replay.';
    return reply(obj);
  }
  try {
    if(method==='session/new'||method==='session/load'||method==='session/resume'){
      if(info.sid && obj.result?.sessionId && info.sid!==obj.result.sessionId)
        throw Error('Resume returned a different session ID');
      info.sid ||= obj.result.sessionId;
      if(!info.sid || typeof info.sid!=='string')throw Error('Missing ACP session ID');
      if(sessions.has(info.sid))throw Error('Native session ID is already in use');
      info.meta=store.wire.localAcpResult(obj.result,method)._meta;
      if(!info.persisted)info.revision=info.meta?.history_revision_id||'initial';
      sessions.set(info.sid,info);
    }
    if(turn && obj.result.stopReason==='end_turn'){
      if(!turn.output.trim())throw Error('No text to save');
      const saved=store.checkpoint(info,turn,'complete');
      info.persisted=true;
      const evidence=store.evidence(info.sid,turn.run,info.binding.model,{thinking:info.thinking,contextWindow:info.binding.contextWindow});
      result={executionSource:'external-acp',nativeDesktopOwned:false,desktopId:saved.id,sessionId:info.sid,workspace:info.cwd,thinking:info.thinking??null,contextWindow:info.binding.contextWindow,model:info.binding.model,listed:saved.visible,messages:saved.messages,tools:turn.tools,answer:turn.output,...evidence};
      obj.result._meta={...obj.result._meta,historySaved:true,desktopId:saved.id,model:info.binding.model,...evidence};

      if(evidence.modelCheck==='mismatch'||evidence.runtimeSettingsCheck==='mismatch'){
        if(args.acp)throw Error('Model or runtime settings mismatch; original answer saved. Inspect '+info.sid);
        process.exitCode=2;
      }
    }
    reply(obj);
  } catch(e){reply({jsonrpc:'2.0',id:obj.id,error:{code:-32603,message:'Check desktop history before retrying: '+e.message}});}
}
native.stderr.resume();
native.stdin.on('error',e=>{if(!closing)fail(e.message)});
native.on('error',e=>fail(e.message));
// 'exit' can fire while the final answer or close acknowledgement is buffered.
native.on('close',()=>{
  if(closing)return;
  if(!args.acp && result && pending.get(4)?.method==='session/close')
    return reply({id:4,error:{code:-1}});
  fail('Box Agent exited unexpectedly');
});
createInterface({input:native.stdout}).on('line',line=>{
  let event;try{event=JSON.parse(line)}catch{return}
  receive(event);
});
if(args.acp){
  const input=createInterface({input:process.stdin});
  input.on('line',line=>{try{incoming(JSON.parse(line))}catch{fail('Invalid ACP input')}});
  function detach(){
    if(inputClosed||closing)return;
    inputClosed=true;
    input.close();
    if(!native.stdin.writable||![...sessions.values()].some(s=>s.turn))return close();
    for(const sessionId of sessions.keys())cancelTurn({sessionId});
    ackTimer=setTimeout(close,10000);
  }
  process.stdout.on('error',detach);
  input.on('close',detach);
  native.on('close',()=>{input.close();process.stdin.unref?.()});
}else request(1,'initialize',{protocolVersion:1,clientCapabilities:{},clientInfo:{name:'cross-agent',version:'1.0'}});
