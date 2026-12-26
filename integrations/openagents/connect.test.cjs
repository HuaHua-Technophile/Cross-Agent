'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {randomUUID}=require('node:crypto');
const {check,listenReviewed}=require('./connect.cjs');

function fixture(t){
  const tmp=fs.mkdtempDisposableSync(path.join(os.tmpdir(),'cross-agent-connect-'));
  t.after(()=>tmp.remove());
  const physical=fs.realpathSync.native(tmp.path);
  const id=randomUUID(),token=randomUUID(),owner='user@example.invalid',thread='channel-fixture';
  const env={CROSS_AGENT_OA_URL:'http://127.0.0.1:18000',CROSS_AGENT_OA_TOKEN:token,CROSS_AGENT_OA_WORKSPACE:id};
  const cfg={workspaceId:id,owner,agents:['workbuddy','raccoon'],confirmShare:true,confirmPrivate:true,limit:3};
  const review={thread,eventId:randomUUID(),text:'@workbuddy 自主讨论：讨论两个建议'};
  const channel={workspaceId:id,name:thread,status:'active',visibility:'private',ownerEmail:owner,
    orchestrationMode:'dynamic',participants:[...cfg.agents]};
  const group={address:'channel/'+thread,visibility:'private',owner_email:owner,human_count:1};
  const messages=[{id:review.eventId,type:'workspace.message.posted',source:'human:'+owner,target:group.address,
    payload:{sender_type:'human',sender_id:owner,content:review.text},metadata:{target_agents:['workbuddy']}}];
  const apiCalls=[],posts=[],native=[],reports=[],agents=[],ids=[];
  const f={id,token,owner,thread,env,cfg,review,channel,group,messages,apiCalls,posts,native,reports,agents,ids,root:physical,
    team:[],collaborators:[{email:owner}],wrongWorkspace:false};
  const runner={check:async()=>true,async run(n,task,prior,id){
    ids.push(id);
    native.push(n);
    assert.ok(!task.includes(token));
    return {model:'fixture',sessionId:randomUUID(),runId:randomUUID(),answer:n==='workbuddy'?'proposal\nNEXT:raccoon':'review'};
  }};
  f.run=(events=[review],directory=physical)=>listenReviewed(cfg,directory,events,{env,state:path.join(physical,'state'),runner,emit:r=>reports.push(r)});
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    const path=new URL(url).pathname.slice(4);
    apiCalls.push(path);
    assert.equal(options.redirect,'error');
    assert.equal(options.headers['X-Workspace-Token'],token);
    const payload=options.body&&JSON.parse(options.body);
    if(payload)posts.push(path);
    let data;
    if(path==='profile')data={id:f.wrongWorkspace?randomUUID():id,status:'active'};
    else if(path==='discover')data={agents,channels:[group]};
    else if(path==='workspaces/'+id+'/me')data={tokenAccess:true,effectiveRole:'owner'};
    else if(path==='workspaces/'+id+'/team')data=f.team;
    else if(path==='workspaces/'+id+'/collaborators')data={collaborators:f.collaborators};
    else if(path==='workspaces/'+id+'/channels/'+thread)data=channel;
    else if(path==='join'){
      const agent={address:'openagents:'+payload.agent_name,status:'online',agent_type:payload.agent_type,
        server_host:payload.server_host,node_id:null,is_shared:false,owner_email:owner};
      const prior=agents.find(row=>row.address===agent.address);
      if(prior)Object.assign(prior,agent);
      else agents.push(agent);
      data={network_id:id,agent_name:payload.agent_name,status:'online',session_id:randomUUID()};
    }else if(path==='heartbeat')data={status:'online',agent_name:payload.agent_name};
    else if(path==='events'&&!payload)data={events:messages};
    else if(path==='events'&&payload){
      assert.equal(payload.target,group.address);
      assert.ok(payload.metadata.session_id);
      assert.ok(!JSON.stringify(payload).includes(token));
      const target_agents=payload.metadata.explicit_targets.length?payload.metadata.explicit_targets:['__no_response__'];
      data={...payload,id:randomUUID(),metadata:{...payload.metadata,target_agents}};
      messages.push(data);
    }else throw Error('Unexpected route '+path);
    return Response.json({code:0,data});
  });
  return f;
}

test('existing workspace check uses only GET and redacts contacts and credentials',async t=>{
  const f=fixture(t);
  f.agents.push({address:'openagents:codex',status:'online',owner_email:f.owner});
  const result=await check(f.env);
  assert.equal(result.connected,true);
  assert.equal(result.members[2].status,'online');
  assert.ok(!JSON.stringify(result).includes(f.owner));
  assert.ok(!JSON.stringify(result).includes(f.token));
  f.wrongWorkspace=true;
  await assert.rejects(check(f.env),/inactive/);
  assert.deepEqual(f.posts,[]);
});

test('registration needs opt-in and an exclusive local operator, never a remote server',async t=>{
  const f=fixture(t);
  for(const url of ['https://remote.example.invalid','http://localhost:17800','http://127.0.0.1/path','http://user@127.0.0.1']){
    await assert.rejects(checkOrOpen(url));
  }
  async function checkOrOpen(url){
    const old=f.env.CROSS_AGENT_OA_URL;
    try {f.env.CROSS_AGENT_OA_URL=url;return await f.run()}finally{f.env.CROSS_AGENT_OA_URL=old}
  }
  assert.equal(f.apiCalls.length,0);
  f.cfg.confirmShare=false;
  await assert.rejects(f.run(),/confirmed/);
  f.cfg.confirmShare=true;
  f.team.push({email:'someone@example.invalid',role:'member'});
  await assert.rejects(f.run(),/Shared/);
  f.team=[];
  f.collaborators.push({email:'someone@example.invalid'});
  await assert.rejects(f.run(),/Shared/);
  assert.deepEqual(f.posts,[]);
});

test('one reviewed root reaches two local identities; no SDK, mutation or replay',async t=>{
  const f=fixture(t);
  await f.run();
  assert.deepEqual(f.native,['workbuddy','raccoon']);
  assert.deepEqual(f.reports.at(-1),{status:'complete',turns:2});
  assert.deepEqual(f.messages.slice(1).map(m=>m.source),['openagents:workbuddy','openagents:raccoon']);
  assert.ok(f.posts.every(route=>['join','heartbeat','events'].includes(route)));
  assert.equal(f.posts.filter(x=>x==='events').length,2);
  const key=require('./consumer.cjs').plan(['send','workbuddy','--live','--allow-dir',f.root],
    {...f.review,workspaceId:f.id,sender:'human:'+f.owner,title:'first',confirmed:true}).args.requestId;
  assert.equal(f.ids[0],key);
  await assert.rejects(f.run(),/agent name/);
  f.agents.forEach(a=>a.status='offline');
  const other=path.join(f.root,'other');
  fs.mkdirSync(other);
  await assert.rejects(f.run([f.review],other),/already processed/);
  assert.equal(f.native.length,2);
});

test('foreign offline agents and online agents are never claimed',async t=>{
  const f=fixture(t);
  f.agents.push({address:'openagents:raccoon',agent_type:'raccoon',owner_email:f.owner,status:'offline',server_host:'another'});
  await assert.rejects(f.run(),/agent name/);
  f.agents[0].status='online';
  await assert.rejects(f.run(),/agent name/);
  assert.deepEqual(f.posts,[]);
});

for(const [reason,alter] of [
  ['ambiguous channel address',f=>{f.group.address='channel/other'}],
  ['duplicate event IDs',f=>f.messages.push({...f.messages[0],source:'human:other'})],
  ['wrong event network',f=>{f.messages[0].network=randomUUID()}],
  ['another thread owner',f=>{f.channel.ownerEmail='other@example.invalid'}],
  ['another human',f=>{f.group.human_count=2}],
  ['public thread',f=>{f.channel.visibility='public'}],
  ['extra participant',f=>{f.channel.participants.push('codex')}],
  ['different event',f=>{f.review.eventId=randomUUID()}],
  ['altered content',f=>{f.review.text+='!'}],
  ['inconsistent sender',f=>{f.messages[0].payload.sender_email='other@example.invalid'}],
  ['system message',f=>{f.messages[0].source='system:timer'}],
  ['recalled event',f=>{f.messages[0].metadata.recalled=true}]
]){
  test('no desktop invocation for '+reason,async t=>{
    const f=fixture(t);
    alter(f);
    await assert.rejects(f.run());
    assert.deepEqual(f.native,[]);
    assert.ok(!f.posts.includes('events'));
  });
}

test('duplicate agent addresses cannot authorize an identity takeover',async t=>{
  const f=fixture(t);
  f.agents.push({address:'openagents:workbuddy',status:'offline'},{address:'openagents:workbuddy',status:'online'});
  await assert.rejects(f.run(),/Ambiguous/);
  assert.deepEqual(f.posts,[]);
});
