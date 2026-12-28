'use strict';
const fs = require('node:fs');
const path = require('node:path');
const {homedir} = require('node:os');
const {randomUUID} = require('node:crypto');
const {DatabaseSync,backup} = require('node:sqlite');
const {isBuiltin} = require('node:module');
const timeline = require('./raccoon-timeline.cjs');

const root = path.join(process.env.ProgramFiles,'@raccoonoffice-desktop','resources');
const home = path.join(homedir(),'.office-raccoon');
const agentHome = path.join(home,'agent');
const database = path.join(home,'user-data','local-chat.sqlite3');
const exe = path.join(root,'box-agent-runtime','bin','box-agent-acp.exe');

// Resolve the installed client's own storage code, in memory, without modifying its files.
function loadDesktop() {
  const archive = fs.openSync(path.join(root,'app.asar'),'r');
  try {
  const compat=require('./raccoon-compat.cjs');
  compat.check(archive);
  let readEntry=compat.archiveReader(archive);
  const cache = new Map();
  function load(name) {
    if (!name.startsWith('build/') && name!=='node_modules/jwt-decode/build/cjs/index.js') throw Error('Unexpected module '+name);
    if (!name.endsWith('.js')) name+='.js';
    if (cache.has(name)) return cache.get(name).exports;
    if(!readEntry) throw Error('Unloaded module; revalidate desktop loader: '+name);
    const src=readEntry(name);
    const mod = {exports:{}};
    cache.set(name,mod);
    const localRequire = spec => {
      if(spec==='jwt-decode')return load('node_modules/jwt-decode/build/cjs/index.js');
      if (isBuiltin(spec)) return require(spec);
      if (!spec.startsWith('.')) throw Error('Unexpected dependency '+spec);
      return load(path.posix.join(path.posix.dirname(name),spec));
    };
    new Function('require','exports','module',src)(localRequire,mod.exports,mod);
    return mod.exports;
  }
  const modules={desktopVersion:JSON.parse(readEntry('package.json')).version,
    Repository:load('build/electron/main/localChatStorage/repository').LocalChatRepository, wire:load('build/shared/agent/acpWireFields'), continuation:load('build/electron/main/client/conversation/sessionContinuation'),
    history:load('build/electron/main/client/conversation/continuationHistory').continuationHistory,
    logId:load('build/electron/main/agent/boxSessionLogId').boxSessionLogId,
    hasSupplement:load('build/electron/main/conversation/sessionReplay').hasUnconfirmedSupplement,
    taskDefaults:load('build/electron/main/client/conversation/taskDefaults').createTaskDefaults,
  };
  readEntry=null;
  return modules;
  }finally{fs.closeSync(archive)}
}
const {Repository,wire,continuation,taskDefaults,history,logId,hasSupplement,desktopVersion} = loadDesktop();

function connect(file=database,readOnly=true) {
  const db = new DatabaseSync(file,{readOnly,allowExtension:false,enableForeignKeyConstraints:true,timeout:3500});
  return {db,repo:new Repository(file,db)};
}
function hosted(){
  const raw=JSON.parse(fs.readFileSync(path.join(agentHome,'config','model-profiles.json'),'utf8'));
  return Object.values(raw.profiles).filter(p=>p.profileId?.startsWith('hosted:')&&typeof p.defaultModel==='string')
    .sort((a,b)=>String(a.createdAt).localeCompare(String(b.createdAt)));
}
function desktopDefault(){
  const file=path.join(home,'user-data','default-session-model-binding.json');
  if(!fs.existsSync(file))return {};
  const b=JSON.parse(fs.readFileSync(file,'utf8')).modelBinding;
  return {model:b?.model,contextWindow:b?.contextWindow};
}
function catalog(){
  const profiles=hosted(),def=desktopDefault();
  const items=[...new Set(profiles.map(p=>p.defaultModel))].map(id=>{
    const variants=profiles.filter(p=>p.defaultModel===id);
    const latest=variants.at(-1);
    const cap=profiles.at(-1)?.raccoonThinkingModels?.[id]??latest.raccoonThinkingModels?.[id];
    const levels=cap?.managed&&cap.supported?(cap.display_levels||[]).filter(x=>/^level_[1-5]$/.test(x.value)):[];
    const thinkingLevels=levels.map(x=>x.value);
    if(cap?.can_disable&&levels.length)thinkingLevels.unshift('off');
    const contextWindows=[...new Set(variants.map(p=>p.contextWindow).filter(x=>Number.isSafeInteger(x)&&x>0))];
    const defaultContext=def.model===id&&contextWindows.includes(def.contextWindow)?def.contextWindow:latest.contextWindow;
    const windows=contextWindows.map(contextWindow=>({contextWindow,maxOutputTokens:variants.findLast(p=>p.contextWindow===contextWindow).maxTokens}));
    return {id,available:true,thinkingLevels,thinkingLabels:Object.fromEntries(levels.map(x=>[x.value,x.label])),
      defaultThinking:cap?.default_level??null,contextWindows,defaultContext,windows,maxOutputTokens:windows.find(w=>w.contextWindow===defaultContext)?.maxOutputTokens};
  });
  const current=items.find(x=>x.id===def.model);
  return {source:'local-profiles',default:current?.id??(items.length===1?items[0].id:null),items,localProfiles:items.map(x=>x.id)};
}
function models(){
  return new Map(catalog().items.map(m=>[m.id,binding(m.id)]));
}
function binding(model,contextWindow,thinking){
  const data=catalog();
  model??=data.default;
  const item=data.items.find(x=>x.id===model);
  if(!item)throw Error('Select an available hosted model using --models');
  if(thinking!=null&&!item.thinkingLevels.includes(thinking))throw Error('Unsupported thinking level');
  contextWindow??=item.defaultContext;
  const p=hosted().findLast(x=>x.defaultModel===model&&x.contextWindow===contextWindow);
  if(!p)throw Error('Unsupported context window');
  return {source:'profile',version:2,profileId:p.profileId,profileRevision:p.profileRevision,
    routingMode:'manual',model,contextWindow:p.contextWindow,maxTokens:p.maxTokens,bindingId:randomUUID()};
}

async function snapshot(file) {
  if (fs.existsSync(file)) throw Error('Backup already exists');
  const {db}=connect();
  try { await backup(db,file); } finally { db.close(); }
  const copy=connect(file);
  try {if(copy.db.prepare('PRAGMA quick_check').get().quick_check!=='ok') throw Error('Invalid snapshot');}
  finally { copy.db.close(); }
}
function projects(){
  const entries=[];
  function add(name,dir,origin,workspace) {
    let resolved;
    try {
      resolved=fs.realpathSync.native(dir);
      if(!fs.statSync(resolved).isDirectory())return;
    } catch {return;}
    entries.push({name,path:resolved,origin,workspace});
  }
  const settings=path.join(home,'user-data','task-workspaces.json');
  if(fs.existsSync(settings)){
    for(const w of JSON.parse(fs.readFileSync(settings,'utf8'))){
      if(typeof w.path!=='string'||!path.isAbsolute(w.path))continue;
      add(w.name||path.basename(w.path),w.path,'desktop',w);
    }
  }
  return entries;
}
function resolveTarget({project,cwd},entries=projects()){
  if(project!==undefined && cwd!==undefined)throw Error('Use --project or --cwd, not both');
  if(project!==undefined){
    const matches=entries.filter(x=>x.name.toLowerCase()===project.trim().toLowerCase() || x.workspace?.id===project);
    if(new Set(matches.map(x=>x.path.toLowerCase())).size!==1)
      throw Error('Unknown or ambiguous project; use --projects or an absolute --cwd');
    cwd=matches[0].path;
  }
  if(!cwd)throw Error('Missing working directory');
  if(!path.isAbsolute(cwd))throw Error('Expected an absolute working directory');
  const dir=fs.realpathSync.native(cwd);
  if(!fs.statSync(dir).isDirectory())throw Error('Expected working directory');
  const match=entries.find(x=>x.path.toLowerCase()===dir.toLowerCase());
  return {cwd:dir,project:match?.name||path.basename(dir),origin:match?.origin||'directory',
    workspace:match?.workspace?.explicitlySelected===true ? match.workspace : undefined};
}
module.exports={catalog,Repository,taskDefaults,wire,continuation,connect,models,binding,snapshot,exe,agentHome,database,projects,resolveTarget,desktopVersion};


function getRecord(info, title) {
  const {id,sid,cwd,binding:b,meta,started}=info;
  const w=info.workspace;
  return {id,title,chat_type:'local_agent',available:true,workspace_dir:cwd,
    ...(w?{clientTaskType:w.taskType,clientWorkspaceGrant:{version:1,kind:'selected-workspace',path:cwd,workspaceId:w.id}}:{}),
    created_at:started,updated_at:started,last_chatted_at:started,
    desktopCreationRequestId:id,
    clientBinding:{taskId:id,acpSessionId:sid,modelBinding:b,workspaceDir:cwd,
      workspaceInputKind:w?'project_workspace':'session_workspace',...(w?{selectedWorkspaceDir:cwd}:{}),expertSelection:null,
      continuationSupported:continuation.supportsLocalAgentContinuation(meta),
      historyRevisionId:meta?.history_revision_id || 'initial'},
    modelSelection:{version:1,model:b.model,revision:1,label:b.model}
  };
}

// The desktop restores external running turns as interrupted when its own
// runtime is idle. Keep the real status; never synthesize its boot/session IDs.
const toolKinds=new Set(['read','edit','delete','move','search','execute','think','fetch','switch_mode','other']);
function toolState(tool,active){
  const kind=toolKinds.has(tool?.kind)?tool.kind:'other';
  let status=['completed','failed','cancelled'].includes(tool?.status)?tool.status:'unknown';
  if(active&&['in_progress','running'].includes(tool?.status))status='running';
  return {kind,status};
}
function progress(content){
  if(!content?.crossAgent)return;
  const active=content.status==='running', {owner:pid,updated,tools}=content.crossAgent;
  let owner=active?'unknown':'finished';
  if(active&&Number.isSafeInteger(pid)&&pid>0){
    try{process.kill(pid,0);owner='alive'}catch(e){if(e.code==='ESRCH')owner='gone'}
  }
  const p={source:'external-acp',total:0,completed:0,failed:0,cancelled:0,running:0,unknown:0,
    updated,owner,lastTool:null};
  for(const tool of timeline.actualTools(Array.isArray(tools)?tools:[])){
    p.total++;
    p.lastTool=toolState(tool,active&&owner==='alive');
    p[p.lastTool.status]++;
  }
  return p;
}
module.exports.progress=progress;

function responseBody(turn,status,now){
  const crossAgent={thinking:turn.thinking,owner:process.pid,tools:turn.tools||[],updated:now};
  const p=progress({status,crossAgent});
  const summary=crossAgent.tools.length||status!=='complete'?
    'Cross-Agent ACP · '+status+' · '+new Date(now).toISOString()+
    ' · tools '+p.total+' / completed '+p.completed+' / failed '+p.failed+' / cancelled '+p.cancelled+
    ' / running '+p.running+' / unknown '+p.unknown:null;
  const stages=timeline.render(turn.output||'',turn.timeline||crossAgent.tools,status,summary);
  return {status,timestamp:now,startedAt:turn.start,durationMs:now-turn.start,stages,crossAgent};
}
function current(repo,id){
  const message=repo.getMessagePage(id,1,0).messages.at(-1);
  const content=message?.role==='assistant'?message.contents.at(-1)?.content:null;
  const unsettled=message?.contents?.some(item=>item.turn_id!==message.turn_id ||
    item.replyPending || item.content?.replyPending ||
    ['running','cancelling','paused','pending'].includes(item.content?.status));
  return {runId:message?.turn_id,content,unsettled};
}
function checkHandoff(s) {
  if(!s?.available || s.readonly || s.clientPendingHistoryRunId || s.clientBinding?.historyEdit ||
    (s.modelSelection?.model && s.modelSelection.model!==s.clientBinding?.modelBinding?.model) ||
    s.clientReplayTimeout || s.clientBinding?.recovery?.replayAbandoned ||
    s.pendingModelBinding || hasSupplement(s.clientSupplementDrafts))
    throw Error('Desktop changes pending or unavailable. Finish or reconcile the desktop turn first.');
}
function assertBinding(s,info) {
  const b=s?.clientBinding;
  if(!s?.available || b?.acpSessionId!==info.sid || b.taskId!==info.id ||
     s.workspace_dir?.toLowerCase()!==info.cwd.toLowerCase() ||
     b.workspaceDir?.toLowerCase()!==info.cwd.toLowerCase() ||
     (info.revision!==undefined && b.historyRevisionId!==info.revision) ||
     ['bindingId','model','profileId','profileRevision','contextWindow','maxTokens'].some(k=>b.modelBinding?.[k]!==info.binding[k]))
    throw Error('Desktop session, history or model changed. Reload before continuing.');
}
function checkWorkspace(s,entries){
  if((s.clientBinding?.workspaceInputKind==='project_workspace'||s.clientWorkspaceGrant?.kind==='selected-workspace') &&
    !require('./raccoon-handoff.cjs').workspaceReady(s,entries??projects()))
    throw Error('Desktop workspace grant changed. Recheck the selected project before resuming.');
}
function continuationSeed(repo,s) {
  if(!s?.clientBinding?.continuationSupported)return;
  const page=repo.getMessagePage(s.id,12,0);
  const messages=history(timeline.seedPage(page));
  if(messages.at(-1)?.replyPending)throw Error('Desktop reply pending');
  const seed=continuation.buildLocalAgentSessionContinuation({
    productSessionId:logId(s.clientBinding.acpSessionId||s.id),messages
  });
  if(seed && page.paging.total>page.messages.length)seed.truncated=true;
  return seed;
}
function beginTurn(info, turn, file=database) {
  const {id,sid}=info;
  const {db,repo}=connect(file,false);
  try {
    return repo.transaction(()=>{
      const previous=repo.getSession(id);
      if(previous)assertBinding(previous,info);
      if (!previous && info.persisted) throw Error('Desktop session missing');
      if(previous) {
        checkHandoff(previous);
        checkWorkspace(previous);
        const {content,runId,unsettled}=current(repo,id);
        if(unsettled)
          throw Error('Desktop session busy. Inspect it before continuing.');
        if(!info.persisted || !info.lastRun || runId!==info.lastRun||previous.clientLastPromptRunId!==info.lastRun)
          throw Error('Newer desktop turn found. Reload before sending.');
        if(!content || content.replyPending || !['complete','cancelled','error','interrupted'].includes(content.status))
          throw Error('Desktop reply not settled. Reload before continuing.');
      }else repo.createSession(getRecord(info,turn.title));
      // Capture only prior messages within the same transaction as the new turn.
      const seed=continuationSeed(repo,previous);
      const now=Date.now();
      const base={turn_id:turn.run,runId:turn.run};
      const pair=[
        {...base,uuid:turn.userId,role:'user',type:'text',created_at:turn.start,content:turn.input,attachments:[]},
        {...base,uuid:turn.run,role:'assistant',type:'text',created_at:now,content:responseBody(turn,'running',now)}
      ];
      repo.appendMessages(id,pair,true);
      repo.updateSession(id,{last_chatted_at:now,updated_at:now,clientLastPromptRunId:turn.run});
      const visible=repo.listSessions({limit:100,offset:0,chatTypes:['local_agent']}).sessions.some(s=>s.id===id);
      const latest=current(repo,id);
      if(!visible||latest.runId!==turn.run||latest.content?.status!=='running')
        throw Error('Desktop start readback failed');
      return {id,visible,seed};
    });
  } finally {db.close();}
}
function checkpoint(info,turn,status='running',file=database) {
  if(status==='complete'&&turn.tools?.length){
    // A verified log adds native tool names and durations. If unavailable, use
    // real-time ACP offsets. Never replace the caller's text with log contents.
    try{turn.timeline=timeline.replay(agentHome,{
      sid:info.sid,run:turn.run,tools:turn.tools,output:turn.output})}catch{delete turn.timeline}
  }
  const {db,repo}=connect(file,false);
  try{
    return repo.transaction(()=>{
      const s=repo.getSession(info.id);
      assertBinding(s,info);
      if(!s?.available || s.clientBinding?.acpSessionId!==info.sid ||
          s.clientLastPromptRunId!==turn.run) throw Error('Session changed while agent was running');
      const last=current(repo,info.id);
      if(last.runId!==turn.run||last.content?.status!=='running'||last.content?.crossAgent?.owner!==process.pid)
        throw Error('Another writer owns this turn');
      const content=responseBody(turn,status,Date.now());
      const changed=repo.updateAssistantByRunId(info.id,turn.run,{content});
      if(!changed.changed)throw Error('Assistant update not applied');
      if(status==='running')return;
      const page=repo.getMessagePage(info.id,2,0);
      const saved=current(repo,info.id);
      const text=saved.content?.stages==null?undefined:timeline.textOf(saved.content.stages);
      if(page.messages.length!==2||saved.content?.status!==status||text!==turn.output||
         !page.messages[0]?.contents?.some(x=>x.content===turn.input))
        throw Error('Desktop history readback failed');
      const visible=repo.listSessions({limit:100,offset:0,chatTypes:['local_agent']}).sessions.some(x=>x.id===info.id);
      return {id:info.id,visible,messages:page.paging.total};
    });
  }finally{db.close();}
}
function lookup(sid,connection){
  const {db,repo}=connection||connect();
  try {
    if(!connection)db.exec('BEGIN');
    const rows=db.prepare("select id from sessions where available=1 and chat_type='local_agent' and json_extract(payload_json,'$.clientBinding.acpSessionId')=? limit 2").all(sid);
    if(rows.length!==1)throw Error('Desktop binding missing or ambiguous');
    const session=repo.getSession(rows[0].id);
    if(session?.id!==rows[0].id||session.clientBinding?.acpSessionId!==sid)throw Error('Desktop binding changed');
    return session;
  } finally {if(!connection)db.close();}
}
function recover(sid,runId){
  const {db,repo}=connect(database,false);
  try{
    return repo.transaction(()=>{
      const session=lookup(sid,{db,repo});
      const id=session.id;
      checkHandoff(session);
      const last=current(repo,id);
      const pid=last.content?.crossAgent?.owner;
      if(session.clientBinding?.taskId!==id || session.clientLastPromptRunId!==runId ||
         last.runId!==runId||last.content?.status!=='running'||!Number.isSafeInteger(pid)||pid<=0)
        throw Error('Not an interrupted Cross-Agent turn');
      try{process.kill(pid,0);throw Error('Agent owner is still active');}
      catch(e){if(e.code!=='ESRCH')throw e;}
      if(runtimeEvidence(sid,runId,true).writerProbe==='busy')throw Error('Native writer is still active');
      const content=responseBody({thinking:last.content.crossAgent.thinking,tools:last.content.crossAgent.tools,
        start:last.content.startedAt,output:timeline.textOf(last.content.stages)},
        'interrupted',Date.now());
      content.crossAgent.owner=pid;
      if(!repo.updateAssistantByRunId(id,runId,{content}).changed)throw Error('Recovery failed');
      return {sessionId:sid,runId,status:'interrupted'};
    });
  }finally{db.close();}
}
module.exports.saveTurn=(info,turn,file)=>{beginTurn(info,turn,file);return checkpoint(info,turn,'complete',file)};
Object.assign(module.exports,{beginTurn,checkpoint,current,lookup,recover,checkHandoff,checkWorkspace});

// Read only the header of unrelated sessions. Never emit prompts, tool payloads or traces.
// Windows mandatory byte-range locks block even reads. Never create, unlock or
// unlink a lock file. A successful probe is not a reservation; ACP still arbitrates.
function writerProbe(file){
  if(process.platform!=='win32')return 'unknown';
  let fd;
  try {
    const lock=path.join(path.dirname(file),'.writer.lock');
    if(!fs.lstatSync(lock).isFile())return 'unknown';
    fd=fs.openSync(lock,'r');
    fs.readSync(fd,Buffer.alloc(1),0,1,0);
    return 'readable';
  }catch(e){
    return e.code==='EBUSY'?'busy':'unknown';
  }finally{if(fd!==undefined)fs.closeSync(fd);}
}
// Stream one bounded event at a time. Skip irrelevant events before parsing.
const mainEvents=/^\s*\{\s*"type"\s*:\s*"(turn\/binding|request\/header|request\/context|turn\/end|tool\/call)"/;
function* evidenceLines(fd,wanted=mainEvents) {
  const block=Buffer.allocUnsafe(65536);
  let parts=[],bytes=0,discard=false,n;
  while((n=fs.readSync(fd,block))>0){
    let offset=0;
    const view=block.subarray(0,n);
    while(offset<n){
      const nl=view.indexOf(10,offset);
      const segment=view.subarray(offset,nl===-1?n:nl);
      offset=nl===-1?n:nl+1;
      if(!discard){
        const previous=bytes;
        bytes+=segment.length;
        if(previous<512 && (nl!==-1||bytes>=512)){
          // Prefixes may straddle a block boundary.
          const prefix=parts.length?Buffer.concat([...parts,segment],Math.min(512,bytes)):segment;
          if(!wanted.test(prefix.toString('utf8',0,512)))discard=true;
        }
        if(!discard){
          if(bytes>16*1024*1024)throw Error('Oversized execution record');
          parts.push(Buffer.from(segment));
        }
      }
      if(nl!==-1){
        if(!discard && parts.length) {
          const line=Buffer.concat(parts).toString('utf8');
          if(wanted.test(line))yield JSON.parse(line);
        }
        parts=[];bytes=0;discard=false;
      }
    }
  }
  if(!discard && parts.length){
    const line=Buffer.concat(parts).toString('utf8');
    if(wanted.test(line))yield JSON.parse(line);
  }
}
function workspaceFile(cwd,target){
  if(typeof target!=='string' || !target || typeof cwd!=='string' || !path.isAbsolute(cwd))return;
  const full=path.resolve(cwd,target);
  const relative=path.relative(cwd,full);
  if(relative && relative!=='..' && !relative.startsWith('..'+path.sep) && !path.isAbsolute(relative))return full;
}
module.exports.workspaceFile=workspaceFile;
function runtimeEvidence(sid, run,probeOnly=false) {
  const base=path.join(agentHome,'sessions');
  if(!sid||!run||!fs.existsSync(base))return {completed:false,models:[]};
  const candidates=[];
  for(const dir of fs.readdirSync(base,{withFileTypes:true})){
    if(!dir.isDirectory() || dir.isSymbolicLink()) continue;
    const file=path.join(base,dir.name,'session.jsonl');
    try{
      const stat=fs.lstatSync(file);
      if(stat.isFile()) candidates.push({file,mtime:stat.mtimeMs});
    }catch{}
  }
  for(const {file} of candidates.sort((a,b)=>b.mtime-a.mtime)){
    let fd;
    try{
      fd=fs.openSync(file,'r');
      const buf=Buffer.alloc(8192);
      const size=fs.readSync(fd,buf,0,buf.length,0);
      const header=JSON.parse(buf.toString('utf8',0,size).split('\n',1)[0]);
      if(header.type!=='session'||header.id!==sid)continue;
      if(probeOnly)return {writerProbe:writerProbe(file)};
      let active=false,done=false,incomplete=false;
      const calls=[];
      const seen=new Set(),limits=new Set();
      // Read bounded chunks, even for long conversations with large tool results.
      for(const event of evidenceLines(fd)){
          if(event.type==='turn/binding'){
            if(active)break;
            active=event.data.turn_id===run;
          }
          if(!active)continue;
          if(event.type==='tool/call'){
            const {name,callId,arguments:input}=event.data;
            const target=input?.path||input?.file_path||input?.filePath;
            const item={id:callId,name};
            const full=workspaceFile(header.cwd,target);
            if(full)item.file=full;
            calls.push(item);
          }
          if(event.type==='request/context' && Number.isSafeInteger(event.data.tokenLimit) && event.data.tokenLimit>0)
            limits.add(event.data.tokenLimit);
          if(event.type==='request/header'){
            const model=event.data.header?.config?.model;
            if(typeof model==='string' && model.trim())seen.add(model);
            else incomplete=true;
          }
          if(event.type==='turn/end'){
            done=!incomplete && (!event.data.turn_id || event.data.turn_id===run) && event.data.reason?.kind==='completed';
            break;
          }
      }
      return {completed:done,models:[...seen],limits:[...limits],calls,writerProbe:writerProbe(file)};
    }catch{}finally{if(fd!==undefined)fs.closeSync(fd);}
  }
  return {completed:false,models:[]};
}
function evidence(sid,run,expected,settings) {
  const record=runtimeEvidence(sid,run);
  const state=record.models.some(m=>m!==expected)?'mismatch':
    (record.completed && record.models.length===1?'verified':'unverified');
  const {readEvidence,settingsCheck}=require('./raccoon-evidence.cjs');
  const proof=readEvidence({
    agentHome,sid,run,expected,settings,record,verified:state==='verified',evidenceLines
  });
  return {runId:run,runtimeModels:record.models,modelCheck:state,runtimeSettingsCheck:settingsCheck(proof),runtimeEvidence:proof,runtimeTools:record.calls||[],writerProbe:record.writerProbe||'unknown'};
}
module.exports.evidence=evidence;
