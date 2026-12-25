'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {randomUUID}=require('node:crypto');
const {admit,decode,createRoom}=require('./native-room.cjs');

const names=['workbuddy','raccoon','codex'];
const owner='local-operator', workspaceId=randomUUID();
function human(content,targets=['workbuddy'],room='channel-demo'){
  return {type:'workspace.message.posted',id:randomUUID(),source:'human:'+owner,
    target:'channel/'+room,timestamp:Date.now(),metadata:{target_agents:targets},
    payload:{sender_type:'human',sender_id:owner,content}};
}

// Exercise the production room code against an isolated event store and SDK doubles.
// No desktop process, API credentials or network access are used.
async function fixture(t,opts={}){
  const temp=fs.mkdtempDisposableSync(path.join(os.tmpdir(),'ca-room-test-'));
  t.after(()=>temp.remove());
  const root=temp.path,events=[],calls=[],published=[],inbox=[],presence=[],sessions={};
  const journal=()=>fs.readFileSync(path.join(root,'activity.jsonl'),'utf8').trim().split('\n').map(JSON.parse);
  const roster=[...names];
  const config={owner,workspaceId,root,token:randomUUID(),limit:opts.limit??6,
    async readChannel(name){return {workspaceId,name,status:'active',participants:roster,visibility:'public'}},
    client(n){return {
      async joinNetwork(name){assert.equal(name,n);return {session_id:sessions[n]=randomUUID()}},
      async heartbeat(w,name,token,sid,p){assert.equal(w,workspaceId);assert.equal(name,n);assert.equal(sid,sessions[n]);presence.push({name,...p})},
      async getChannelEvents(w,ch){return structuredClone(events.filter(e=>e.target==='channel/'+ch)).reverse()},
      async sendMessage(w,ch,token,msg,a){
        assert.equal(a.senderName,n);
        assert.equal(a.sessionId,sessions[n]);
        const to=a.metadata.explicit_targets;
        const r={type:'workspace.message.posted',id:randomUUID(),target:'channel/'+ch,
          timestamp:Date.now(),source:'openagents:'+n,payload:{message_type:'chat',content:msg},
          metadata:{...a.metadata,target_agents:to.length?to:['__no_response__']}};
        opts.mutatePost?.(r);
        events.push(r);published.push(r);return structuredClone(r);
      },
      async pollPending(w,name,token,{after}){
        inbox.push(name);
        const messages=events.slice(events.findIndex(e=>e.id===after)+1)
          .filter(e=>e.metadata.target_agents.includes(name))
          .map(e=>({messageId:e.id,senderName:e.source.slice(11),senderType:'agent',content:e.payload.content,
            sessionId:e.target.slice(8),metadata:e.metadata,messageType:'chat'}));
        return {messages:opts.drop?[]:messages};
      }
    }},
    async run(n,task,prior,requestId){
      const call={n,task,prior,requestId};
      calls.push(call);
      const answer=await opts.answer?.(call,calls.length)??'done';
      return {sessionId:prior?.sessionId||randomUUID(),runId:randomUUID(),model:'fixture',answer};
    }
  };
  async function start(){
    const room=createRoom(config);
    for(const n of names)await room.register(n);
    return room;
  }
  const room=await start();
  const add=e=>{events.push(e);return room.accept(e)};
  return {room,add,calls,published,presence,inbox,events,roster,journal,start};
}

test('human routing admits only explicitly addressed chat in the local workspace',()=>{
  const good=human('@workbuddy @raccoon 评议',['workbuddy','raccoon']);
  assert.deepEqual(admit(good,owner).asked,['workbuddy','raccoon']);
  for(const e of [human('普通消息'),human('@workbuddy 问题',['codex']),
    {...good,source:'system:timer'},{...good,source:'openagents:codex'},
    {...good,source:'human:outsider'},{...good,target:'openagents:workbuddy'},
    {...good,payload:{...good.payload,sender_id:'other'}},
    {...good,payload:{...good.payload,message_type:'artifact'}},
    {...good,payload:{...good.payload,attachments:[{}]}},
    ...['recalled','ca_request','ca_run','loop_guard','system_notice','edited'].map(k=>({...good,metadata:{...good.metadata,[k]:true}}))
  ])assert.equal(admit(e,owner),undefined);
  assert.deepEqual(decode('@codex 不是转发\nNEXT:codex',['raccoon']),{body:'＠codex 不是转发',next:null});
});

test('three distinct identities hand off through verified inboxes and terminate',async t=>{
  const f=await fixture(t,{answer:({n})=>({
    workbuddy:'先考虑网络超时\nNEXT:raccoon',raccoon:'补充重复扣款风险\nNEXT:codex',codex:'先查原单\nNEXT:STOP'})[n]});
  const e=human('@workbuddy 自主讨论：重试策略');
  assert.ok(f.add(e));await f.room.idle();
  assert.deepEqual(f.calls.map(x=>x.n),names);
  assert.deepEqual(f.inbox,['raccoon','codex']);
  assert.match(f.calls[2].task,/重复扣款风险/);
  assert.deepEqual(f.published.map(x=>x.source),names.map(n=>'openagents:'+n));
  assert.deepEqual(f.published.at(-1).metadata.target_agents,['__no_response__']);
  assert.equal(f.journal().at(-1).phase,'complete');
  for(const n of names){
    const rows=f.presence.filter(x=>x.name===n);
    assert.ok(rows.some(x=>x.presence_state==='working'));
    assert.equal(rows.at(-1).presence_state,'idle');
  }
  assert.equal(f.room.accept(f.published[0]),false);
});

test('directed turns cannot chain and use one native session per scope',async t=>{
  const f=await fixture(t,{answer:()=> '@codex 检查\nNEXT:raccoon'});
  for(const e of [human('@workbuddy 回答'),human('@workbuddy 继续'),human('@workbuddy 新串',['workbuddy'],'channel-other')]){
    f.add(e);await f.room.idle();
  }
  assert.equal(f.calls.length,3);
  assert.ok(f.calls[1].prior?.runId);
  assert.ok(!f.calls[2].prior);
  assert.ok(f.published.every(m=>m.metadata.target_agents[0]==='__no_response__'&&!m.payload.content.startsWith('@')));
});

test('duplicate events are rejected during execution and after restart',async t=>{
  const f=await fixture(t),e=human('@workbuddy 一次');
  assert.ok(f.add(e));
  assert.equal(f.room.accept(e),false);
  await f.room.idle();f.room.stop();
  const second=await f.start();
  assert.equal(second.accept(e),false);
  await second.idle();
  assert.equal(f.calls.length,1);
});

test('stop suppresses a late answer and queued tasks in that room only',async t=>{
  const gate=Promise.withResolvers(),started=Promise.withResolvers();
  const f=await fixture(t,{answer:async()=>{started.resolve();await gate.promise;return 'reply'}});
  f.add(human('@workbuddy 旧话题'));await started.promise;
  f.add(human('@workbuddy 旧队列'));
  f.add(human('@raccoon 另一个房间',['raccoon'],'channel-other'));
  assert.ok(f.add(human('停止讨论',['__no_response__'])));
  gate.resolve();await f.room.idle();
  assert.deepEqual(f.calls.map(c=>c.n),['workbuddy','raccoon']);
  assert.deepEqual(f.published.map(m=>m.target),['channel/channel-other']);
  assert.ok(f.journal().some(x=>x.phase==='stopped'));
});

test('changed roster or recalled message prevents publication',async t=>{
  for(const change of [f=>f.roster.pop(),f=>f.events[0].metadata.recalled=true]){
    const f=await fixture(t,{answer:()=>{change(f);return 'private'}});
    f.add(human('@workbuddy 评议'));await f.room.idle();
    assert.equal(f.published.length,0);assert.equal(f.journal().at(-1).phase,'review');
  }
});

test('loop guard, lost delivery or turn cap prevent another execution',async t=>{
  for(const opts of [{drop:true},{mutatePost:e=>e.metadata.loop_guard='agent_handoff'},{limit:1}]){
    const f=await fixture(t,{...opts,answer:()=> '补充\nNEXT:raccoon'});
    f.add(human('@workbuddy 自主讨论：复盘'));await f.room.idle();
    assert.equal(f.calls.length,1);
  }
});
test('autonomy requires an explicit leading command, exact targets and a valid sender',()=>{
  for(const text of ['请不要自主讨论','解释一下自主讨论','自由讨论的意思']){
    assert.equal(admit(human('@workbuddy '+text),owner).auto,false);
  }
  assert.equal(admit(human('@workbuddy 自主讨论：开会'),owner).auto,true);
  for(const targets of [['workbuddy','codex'],['workbuddy','__no_response__'],['workbuddy','workbuddy']]){
    assert.equal(admit(human('@workbuddy 回答',targets),owner),undefined);
  }
  const e=human('@workbuddy 回答');
  assert.equal(admit({...e,payload:undefined},owner),undefined);
  delete e.payload.sender_id;
  assert.equal(admit(e,owner),undefined);
});

test('only verified local history survives, and changing the roster starts a fresh scope',async t=>{
  const f=await fixture(t,{answer:()=> 'registered-answer'});
  f.events.push(human('@workbuddy unrelated'));
  f.add(human('@workbuddy prior-topic'));await f.room.idle();
  f.add(human('@workbuddy again'));await f.room.idle();
  assert.match(f.calls[1].task,/registered-answer/);
  assert.doesNotMatch(f.calls[1].task,/unrelated/);
  f.roster.pop();
  f.add(human('@workbuddy clean-slate'));await f.room.idle();
  assert.ok(!f.calls[2].prior);
  assert.doesNotMatch(f.calls[2].task,/registered-answer|prior-topic/);
});

test('changed root targets and unexpected room handoffs fail closed',async t=>{
  const f=await fixture(t,{answer:()=>{
    f.events[0].metadata.target_agents=['workbuddy','codex'];
    return 'late';
  }});
  f.add(human('@workbuddy review'));await f.room.idle();
  assert.equal(f.published.length,0);
  assert.equal(f.journal().at(-1).phase,'review');
  const g=await fixture(t,{mutatePost:event=>event.metadata.target_agents=['codex']});
  g.add(human('@workbuddy review'));await g.room.idle();
  assert.equal(g.calls.length,1);
  assert.equal(g.journal().at(-1).phase,'review');
});
test('native Stop quarantines the late completion and new input starts cleanly',async t=>{
  const gate=Promise.withResolvers(),started=Promise.withResolvers();
  const f=await fixture(t,{answer:async()=>{started.resolve();await gate.promise;return 'answer'}});
  f.add(human('@workbuddy first'));await started.promise;
  const control={type:'workspace.agent.control',source:'human:user',id:randomUUID(),
    target:'openagents:workbuddy',payload:{channel:'channel-demo',action:'stop'}};
  assert.ok(f.room.accept(control));gate.resolve();await f.room.idle();
  assert.equal(f.published.length,0);
  f.add(human('@workbuddy second'));await f.room.idle();
  assert.equal(f.calls.length,2);
  assert.ok(!f.calls[1].prior);
  assert.equal(f.published.length,1);
});
