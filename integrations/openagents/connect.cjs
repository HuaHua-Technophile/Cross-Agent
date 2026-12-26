#!/usr/bin/env node
'use strict';
// Access a workspace that already exists. No installer, local server, workspace
// creation, permissions changes, or trusted SDK code supplied by the endpoint.
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {createHash,randomBytes}=require('node:crypto');
const {createInterface}=require('node:readline');
const {createRoom,admit}=require('./native-room.cjs');
const {matchesWorkspace,matchesIdentity,validatePage}=require('./workspace.cjs');
const products=['workbuddy','raccoon','codex'];
const isId=s=>typeof s==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(s);
const isThread=s=>typeof s==='string'&&/^(channel|session)-[a-zA-Z0-9-]{4,64}$/.test(s);
const valid=s=>typeof s==='string'&&s.trim()&&!s.includes('\0');
const only=(obj,keys)=>obj&&typeof obj==='object'&&!Array.isArray(obj)&&Object.keys(obj).every(k=>keys.includes(k));
const requireTrue=(ok,message)=>{if(!ok)throw Error(message)};
const hash=(...items)=>createHash('sha256').update(JSON.stringify(items)).digest('hex');
const query=args=>new URLSearchParams(args).toString();
const {hostPath}=require('./host-path.cjs');

function transport(env){
  const {CROSS_AGENT_OA_WORKSPACE:id,CROSS_AGENT_OA_URL:url,CROSS_AGENT_OA_TOKEN:token,CROSS_AGENT_OA_BEARER:bearer}=env;
  const u=URL.parse(url);
  const local=u&&['127.0.0.1','[::1]'].includes(u.hostname);
  requireTrue(isId(id)&&u&&[u.origin,u.origin+'/'].includes(url)&&
    (u.protocol==='https:'||(u.protocol==='http:'&&(local||u.hostname==='localhost'))),'Expected workspace UUID and HTTPS or loopback origin');
  requireTrue(!!token!==!!bearer&&/^[!-~]{1,8192}$/.test(token||bearer),'Supply one OpenAgents credential');
  const headers=token?{'X-Workspace-Token':token}:{Authorization:'Bearer '+bearer};
  async function api(route,body){
    let data;
    try{
      const r=await fetch(u.origin+'/v1/'+route,{method:body?'POST':'GET',redirect:'error',
        headers:{...headers,'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined,
        signal:AbortSignal.timeout(15000)});
      if(!r.ok)throw Error();
      const chunks=[];let bytes=0;
      for await(const part of r.body){
        if((bytes+=part.length)>8*1024*1024)throw Error();
        chunks.push(part);
      }
      data=JSON.parse(Buffer.concat(chunks).toString('utf8'));
    }catch{throw Error('OpenAgents HTTP request unconfirmed')}
    requireTrue(data?.code===0&&data.data!=null&&!data.error&&data.success!==false&&
      !data.data.error&&data.data.success!==false,'Unexpected OpenAgents response');
    return data.data;
  }
  return {api,id,token,local,origin:u.origin};
}

async function inspect(connection){
  const {api,id,token}=connection;
  const me=await api('workspaces/'+id+'/me');
  requireTrue(matchesIdentity(me,id,!!token),'OpenAgents identity mismatch');
  const profile=await api('profile?network='+id);
  requireTrue(matchesWorkspace(profile,id)&&profile.id===id&&profile.status==='active','Wrong or inactive workspace');
  const result=await api('discover?network='+id);
  requireTrue(matchesWorkspace(result,id)&&Array.isArray(result.agents)&&Array.isArray(result.channels),'Discovery unavailable');
  for(const list of [result.agents,result.channels]){
    const seen=new Set();
    for(const entry of list){
      requireTrue(matchesWorkspace(entry,id)&&valid(entry.address)&&!seen.has(entry.address),'Ambiguous discovery');
      seen.add(entry.address);
    }
  }
  return {agents:result.agents,channels:result.channels,me};
}

async function check(env=process.env){
  const connection=transport(env);
  const {agents}=await inspect(connection);
  const members=products.map(agent=>{
    const found=agents.find(a=>a.address==='openagents:'+agent);
    const status=!found?'absent':found.status==='online'?'online':found.status==='offline'?'offline':'unknown';
    return {agent,status};
  });
  return {connected:true,readOnly:true,credential:connection.token?'machine':'user',
    mode:connection.local&&connection.token?'local-review':'review-only',members};
}

function approveConfig(raw,connection){
  const cfg=structuredClone(raw);
  requireTrue(connection.local&&connection.token&&only(cfg,['workspaceId','owner','agents','limit','confirmPrivate','confirmShare','codex'])&&
    cfg.workspaceId===connection.id&&cfg.confirmPrivate===true&&cfg.confirmShare===true&&
    valid(cfg.owner)&&/^[^\s@]+@[^\s@]+$/.test(cfg.owner)&&cfg.owner===cfg.owner.toLowerCase()&&
    Array.isArray(cfg.agents)&&cfg.agents.length&&cfg.agents.every(n=>products.includes(n))&&
    new Set(cfg.agents).size===cfg.agents.length&&Number.isInteger(cfg.limit)&&cfg.limit>0&&cfg.limit<=6&&
    (cfg.agents.includes('codex')?!!cfg.codex:cfg.codex===undefined),'Expected a confirmed, private local machine workspace');
  if(cfg.codex)require('./codex-chat.cjs').createCodex(cfg.codex);
  return cfg;
}

// A machine credential can choose the source of an event. Even on loopback
// validate memberships AND require a separate local approval for every root.
async function exclusiveWorkspace(connection,cfg){
  const {api,id}=connection;
  const view=await inspect(connection);
  const team=await api('workspaces/'+id+'/team');
  const humans=await api('workspaces/'+id+'/collaborators');
  requireTrue(view.me.effectiveRole==='owner'&&Array.isArray(team)&&team.every(p=>p.email===cfg.owner&&p.role==='owner')&&
    Array.isArray(humans.collaborators)&&humans.collaborators.every(p=>p.email===cfg.owner)&&
    (!humans.owner||humans.owner===cfg.owner),'Shared workspace; use reviewed single-event mode');
  return view;
}

function makeClient(connection,cfg,marker,bound){
  const {api,id,token}=connection;
  async function available(name){
    const {agents}=await exclusiveWorkspace(connection,cfg);
    const row=agents.find(a=>a.address==='openagents:'+name);
    // Never claim a pre-existing name from another setup, including an
    // inactive desktop or a locally stopped agent with the same product name.
    requireTrue(!row||row.status==='offline'&&row.agent_type===name&&row.server_host===marker&&
      (!row.owner_email||row.owner_email===cfg.owner)&&!row.node_id&&!row.is_shared,'Existing agent name is unavailable');
  }
  async function readChannel(thread){
    requireTrue(isThread(thread),'Invalid thread');
    const {channels}=await exclusiveWorkspace(connection,cfg);
    const item=channels.find(c=>c.address==='channel/'+thread);
    const channel=await api('workspaces/'+id+'/channels/'+thread);
    requireTrue(item?.visibility==='private'&&item.owner_email===cfg.owner&&item.human_count===1&&
      matchesWorkspace(channel,id)&&channel.name===thread&&channel.workspaceId===id&&channel.visibility==='private'&&
      channel.ownerEmail===cfg.owner&&channel.status==='active'&&channel.orchestrationMode==='dynamic'&&
      !channel.workflowId&&Array.isArray(channel.participants)&&channel.participants.length&&
      channel.participants.every(n=>cfg.agents.includes(n)),'Require a private thread owned only by the approved operator');
    return channel;
  }
  async function history(thread,after){
    requireTrue(isThread(thread)&&(!after||isId(after)),'Invalid thread history');
    const target='channel/'+thread;
    const result=await api('events?'+query({network:id,channel:thread,type:'workspace.message.posted',
      limit:100,sort:'desc',...(after?{after}:{})}));
    validatePage(result,id);
    requireTrue(result.events.every(e=>e.target===target&&e.type==='workspace.message.posted'),'Unexpected thread events');
    return result.events;
  }
  function client(name){
    requireTrue(cfg.agents.includes(name),'Product not selected');
    return {
      async joinNetwork(){
        await available(name);
        const r=await api('join',{network:id,token,agent_name:name,agent_type:name,server_host:marker,capabilities:[]});
        requireTrue(matchesWorkspace(r,id)&&r.network_id===id&&r.agent_name===name&&r.status==='online'&&valid(r.session_id),'Unconfirmed registration');
        return r;
      },
      async heartbeat(w,n,_,session_id,presence){
        requireTrue(w===id&&n===name&&valid(session_id),'Session mismatch');
        const r=await api('heartbeat',{network:id,agent_name:name,session_id,...presence});
        requireTrue(matchesWorkspace(r,id)&&r.status==='online'&&r.agent_name===name&&
          (!Object.hasOwn(r,'session_id')||r.session_id===session_id),'Unconfirmed heartbeat');
      },
      getChannelEvents(w,ch){requireTrue(w===id,'Workspace mismatch');return history(ch)},
      async sendMessage(w,ch,_,content,opts){
        requireTrue(w===id&&opts.senderName===name&&valid(opts.sessionId)&&isId(opts.idempotencyKey),'Invalid delivery');
        await readChannel(ch);
        bound();
        const ack=await api('events',{network:id,type:'workspace.message.posted',source:'openagents:'+name,
          target:'channel/'+ch,payload:{message_type:'chat',content},idempotency_key:opts.idempotencyKey,
          metadata:{...opts.metadata,session_id:opts.sessionId}});
        requireTrue(matchesWorkspace(ack,id)&&
          (ack.metadata?.session_id===undefined||ack.metadata.session_id===opts.sessionId),
          'Conflicting message confirmation');
        return ack;
      },
      async pollPending(w,n,_,{after}){
        requireTrue(w===id&&n===name&&isId(after),'Invalid receipt request');
        const data=await api('events?'+query({network:id,type:'workspace.message.posted',sort:'asc',target_agents:name,after,limit:100}));
        validatePage(data,id);
        const messages=data.events.filter(e=>e.type==='workspace.message.posted'&&e.source?.startsWith('openagents:')&&
          e.target?.startsWith('channel/')&&e.metadata?.target_agents?.includes(name)).map(e=>({
            messageId:e.id,sessionId:e.target.slice(8),senderName:e.source.slice(11),content:e.payload.content,metadata:e.metadata
          }));
        return {messages};
      }
    };
  }
  return {available,client,readChannel,history};
}

function localState(connection,cfg,dir,base){
  const scope=hash(connection.origin,connection.id,cfg.owner);
  const location=path.join(base,scope);
  fs.mkdirSync(location,{recursive:true,mode:0o700});
  requireTrue(!path.relative(location,fs.realpathSync.native(location)),'Use a physical state directory');
  const identity=path.join(location,'instance');
  if(!fs.existsSync(identity))fs.writeFileSync(identity,'ca-'+randomBytes(16).toString('hex'),{flag:'wx',mode:0o600});
  const marker=fs.readFileSync(identity,'utf8');
  requireTrue(/^ca-[a-f0-9]{32}$/.test(marker),'Unknown bridge instance');
  return {marker,location,root:path.join(location,hash(dir))};
}

function adapters(cfg,dir){
  const cli=hostPath();
  const desktop=cfg.agents.some(n=>n!=='codex')&&require(path.join(path.dirname(cli),'desktop.cjs')).createDesktop({cwd:dir,cli});
  const codex=cfg.codex&&require('./codex-chat.cjs').createCodex(cfg.codex);
  return {
    async check(n){return n==='codex'?(await codex.check()).compatible:desktop.check(n)},
    run(n,task,prior,id,title){return n==='codex'?codex.run(task):desktop.run(n,task,prior,id,title)}
  };
}

async function listenReviewed(raw,directory,approvals,options={}){
  const c=transport(options.env||process.env),cfg=approveConfig(raw,c);
  requireTrue(path.isAbsolute(directory)&&fs.statSync(directory).isDirectory(),'Absolute workspace directory required');
  const dir=fs.realpathSync.native(directory);
  const bound=require('./consumer.cjs').bindDirectory(directory,dir);
  requireTrue(!path.relative(dir,directory),'Use a physical directory');
  const local=localState(c,cfg,dir,options.state||path.join(os.homedir(),'.cross-agent','openagents'));
  const remote=makeClient(c,cfg,local.marker,bound);
  const runner=options.runner||adapters(cfg,dir);
  const db=new (require('node:sqlite').DatabaseSync)(path.join(local.location,'host.sqlite'));
  let room,timer,lost=false;
  try{
    db.exec('BEGIN EXCLUSIVE');
    for(const n of cfg.agents)await remote.available(n);
    for(const n of cfg.agents)requireTrue(await runner.check(n)===true,'Local adapter unavailable');
    room=createRoom({workspaceId:c.id,token:c.token,owner:cfg.owner,limit:cfg.limit,root:local.root,
      reservationRoot:local.location,client:remote.client,readChannel:remote.readChannel,
      async run(...args){ bound(); const result=await runner.run(...args); bound(); return result; },
      requestFor(name,root,eventId){
        if(name==='codex')return require('node:crypto').randomUUID();
        // Share the first reservation with consumer and group, even when the
        // approved event is reintroduced using another local working directory.
        return require('./consumer.cjs').plan(['send',name,'--live','--allow-dir',dir],
          {workspaceId:c.id,thread:root.ch,eventId,sender:'human:'+cfg.owner,text:root.text,
            title:'Discussion',confirmed:true}).args.requestId;
      }});
    for(const n of cfg.agents)await room.register(n);
    timer=setInterval(async()=>{
      try{await Promise.all(room.members().map(n=>room.pulse(n)))}
      catch{lost=true;room.stop();options.stop?.()}
    },15000);
    options.emit?.({status:'ready',agents:room.members()});
    for await(const input of approvals){
      if(lost)throw Error('Registration expired');
      const q=structuredClone(input);
      if(only(q,['stop'])&&q.stop===true)break;
      requireTrue(only(q,['thread','eventId','text'])&&isThread(q.thread)&&isId(q.eventId)&&valid(q.text),'Expected local event approval');
      await remote.readChannel(q.thread);
      const e=(await remote.history(q.thread)).find(row=>row.id===q.eventId);
      const plan=admit(e,cfg.owner);
      requireTrue(plan&&!plan.stop&&(!e.payload.sender_email||e.payload.sender_email===cfg.owner)&&e.payload.content===q.text&&plan.asked.every(n=>cfg.agents.includes(n)),'Event missing, changed or unapproved');
      requireTrue(room.accept(e),'Event already processed or unavailable');
      await room.idle();
      const record=fs.readFileSync(path.join(local.root,'activity.jsonl'),'utf8').trim().split('\n').at(-1);
      const receipt=JSON.parse(record);
      requireTrue(receipt.rootId===q.eventId&&receipt.phase==='complete','Inspect existing receipts before any retry');
      options.emit?.({status:'complete',turns:receipt.turns});
    }
    if(lost)throw Error('Registration expired');
  }finally{
    clearInterval(timer);
    room?.stop();
    db.close();
    // /leave accepts only a name. Never risk disconnecting a newer session;
    // the upstream presence timeout marks this host offline.
  }
}

async function main(argv){
  if(argv.length===1&&argv[0]==='check')return console.log(JSON.stringify(await check()));
  requireTrue(argv.length===4&&argv[0]==='listen'&&argv[1]==='--live'&&argv[2]==='--allow-dir','Use check or listen --live --allow-dir ABSOLUTE_PATH');
  const rl=createInterface({input:process.stdin,crlfDelay:Infinity});
  const lines=rl[Symbol.asyncIterator]();
  function input(row){try{return JSON.parse(row)}catch{throw Error('Invalid approval JSON')}}
  async function* approvals(){for await(const row of lines)yield input(row)}
  try{
    const first=await lines.next();
    requireTrue(!first.done,'Expected listener config');
    await listenReviewed(input(first.value.replace(/^\uFEFF/,'')),argv[3],approvals(),
      {emit:result=>console.log(JSON.stringify(result)),stop:()=>rl.close()});
  }finally{rl.close()}
}
module.exports={check,listenReviewed,main};
if(require.main===module)main(process.argv.slice(2)).catch(()=>{
  console.error('Unconfirmed OpenAgents operation. Check local approval, current agent sessions and workspace history before retrying.');
  process.exitCode=1;
});
