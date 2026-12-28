'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {discuss,reservation}=require('./group.cjs');
const {plan}=require('./consumer.cjs');

function fixture(t,mode='debate'){
  const tmp=fs.mkdtempDisposableSync(path.join(os.tmpdir(),'ca-discuss-'));
  const root=tmp.path;
  t.after(()=>tmp.remove());
  const q={workspaceId:randomUUID(),thread:'channel-test',eventId:randomUUID(),sender:'human:member',
    text:'@workbuddy review',confirmed:true,shareAnswers:true,maxRounds:2,budget:4,timeoutSeconds:10,mode};
  const messages=[{id:q.eventId,sender:q.sender,text:q.text}],calls=[];
  const options={root,env:{CROSS_AGENT_OA_TOKEN:randomUUID(),CROSS_AGENT_OA_WORKSPACE:q.workspaceId},
    now:()=>1,
    async workspace(input){
      const base={workspaceId:q.workspaceId,thread:q.thread};
      if(input.action==='history')return {...base,messages};
      const id=randomUUID();
      messages.push({id,sender:'openagents:cross-agent',text:input.text});
      return {...base,messageId:id};
    },
    async mcp({name,args,dir}){
      if(name==='cross_agent_doctor')return {compatible:true};
      if(name==='cross_agent_models')return {configured:true};
      calls.push(args);
      const answer=options.answer?.(args)??('answer-'+calls.length);
      return {model:'test',workspace:dir,sessionId:args.sessionId||randomUUID(),runId:randomUUID(),
        requestId:args.requestId,answer,modelCheck:'verified',closeAcknowledged:true};
    }};
  return {root,q,options,calls,messages,run:()=>discuss(q,root,options)};
}

test('parallel first round is independent and reuses separate native sessions',async t=>{
  const {run,calls,messages,options}=fixture(t,'parallel');
  const remote=options.workspace;
  let scans=0;
  options.workspace=input=>{
    if(input.action==='history')scans++;
    return remote(input);
  };
  assert.equal((await run()).status,'completed');
  assert.equal(messages.length,5);
  assert.equal(scans,11); // One preflight, two rounds and two reads per publication.
  assert.doesNotMatch(calls[1].task,/answer-1/);
  assert.match(calls[2].task,/answer-2/);
  assert.notEqual(calls[2].sessionId,calls[3].sessionId);
  assert.ok(calls[2].after&&calls[3].after);
  await assert.rejects(run(),/reserved/);
});
test('mention uses the same reservation ID as a direct handoff',async t=>{
  const {root,q,run,calls}=fixture(t,'mention');
  assert.equal((await run()).used,1);
  const {workspaceId,thread,eventId,sender,text}=q;
  assert.equal(calls[0].requestId,plan(['send','workbuddy','--live','--allow-dir',root],
    {workspaceId,thread,eventId,sender,text,title:'Test',confirmed:true}).args.requestId);
});
test('free abstentions stop the group without a post',async t=>{
  const {options,run,messages}=fixture(t,'free');
  options.answer=()=> 'PASS';
  assert.equal((await run()).status,'all-passed');
  assert.equal(messages.length,1);
});
test('chair follows local order and publishes only a host-supplied verdict',async t=>{
  const {options,q,run,calls,messages}=fixture(t,'chair');
  q.order=['raccoon','workbuddy'];
  options.chair=async items=>items.length===2?'approved':'';
  assert.equal((await run()).status,'completed');
  assert.equal(calls[0].agent,'raccoon');
  assert.match(messages.at(-1).text,/approved/);
});
test('audit requires a second round and verifies earlier posts',async t=>{
  const {options,q,run,calls,messages}=fixture(t,'audit');
  q.maxRounds=1;
  await assert.rejects(run(),/two rounds/);
  q.maxRounds=2;
  options.answer=()=>{if(calls.length===2)messages[1].text='recalled';return 'review'};
  assert.equal((await run()).status,'needs-review');
  assert.equal(calls.length,2);
});
test('unit budget prevents partial rounds',async t=>{
  const {run,q,calls}=fixture(t);
  q.cost={raccoon:2,workbuddy:1};q.maxCost=4;
  const r=await run();
  assert.equal(r.status,'budget');assert.equal(r.spent,3);
  assert.equal(calls.length,2);assert.match(calls[1].task,/answer-1/);
});
test('stop, timeout and uncertain execution prevent further dispatch',async t=>{
  for(const reason of ['stopped','timeout','needs-review']){
    const {options,q,run,calls,messages,root}=fixture(t);
    let clock=1;options.now=()=>clock;
    options.answer=()=>{
      if(reason==='stopped')fs.writeFileSync(path.join(reservation(q,root),'STOP'),'');
      if(reason==='timeout')clock=12000;
      if(reason==='needs-review')throw Error('No receipt');
      return 'answer';
    };
    assert.equal((await run()).status,reason);
    assert.equal(calls.length,1);assert.equal(messages.length,1);
    if(reason==='stopped')assert.equal((await run()).status,'stopped');
    else await assert.rejects(run(),/reserved/);
  }
});
test('unavailable products and missing sharing consent cannot consume a turn',async t=>{
  const {options,q,run,calls,root}=fixture(t);
  q.shareAnswers=false;await assert.rejects(run());
  q.shareAnswers=true;options.mcp=async ({args})=>({compatible:args.agent==='workbuddy',configured:true});
  await assert.rejects(run(),/Incompatible/);
  assert.equal(fs.existsSync(reservation(q,root)),false);
  assert.equal(calls.length,0);
});

test('stop during preflight persists without a single send',async t=>{
  const {q,root,run,options,calls}=fixture(t);
  const initial=options.mcp;
  options.mcp=async request=>{
    require('./group.cjs').stopDiscussion(q,root);
    return initial(request);
  };
  assert.equal((await run()).status,'stopped');
  assert.equal((await run()).status,'stopped');
  assert.equal(calls.length,0);
});
test('a mismatched chair acknowledgement requires manual review',async t=>{
  const {q,run,options}=fixture(t,'chair');
  q.order=['raccoon'];
  options.chair=async ()=>'summary';
  const original=options.workspace;
  options.workspace=async input=>input.text?.startsWith('[chair]')?{messageId:'bad'}:original(input);
  assert.equal((await run()).status,'needs-review');
});
test('a discussion may not execute from a replaced directory or share a stale result',async t=>{
  for (const when of ['before','after']){
    const {root,options,q,calls,messages}=fixture(t,'mention');
    const wd=path.join(root,'project');
    fs.mkdirSync(wd);
    const swap=()=>{fs.renameSync(wd,wd+'-prior');fs.mkdirSync(wd)};
    const initial=options.mcp;
    options.mcp=async request=>{
      if(when==='before'&&request.name==='cross_agent_models')swap();
      return initial(request);
    };
    if(when==='after')options.answer=()=>{swap();return 'private'};
    const receipt=await discuss(q,wd,options);
    assert.equal(receipt.status,'needs-review');
    assert.equal(calls.length,when==='before'?0:1);
    assert.equal(messages.length,1);
  }
});
