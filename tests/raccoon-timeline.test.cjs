'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{randomUUID}=require('node:crypto');
const tl=require('../packages/raccoon/raccoon-timeline.cjs');

test('preserve every public text boundary and tool in first-seen order',()=>{
  const turn={output:'first 🐾',tools:[]};
  for(let i=0;i<431;i++){
    const event={toolCallId:'id-'+i,kind:'execute',status:'in_progress',title:'private command',rawInput:'private'};
    tl.capture(turn,event);
    if(i===88)turn.output+='\nsecond';
    tl.capture(turn,{toolCallId:event.toolCallId,status:i%2?'completed':'failed'});
  }
  turn.output+='final';
  const stages=tl.render(turn.output,turn.tools,'complete',null);
  assert.equal(stages.length,434);
  assert.equal(stages[0].content,'first 🐾');
  assert.equal(stages[90].content,'\nsecond');
  assert.equal(stages.at(-1).content,'final');
  assert.equal(tl.textOf(stages),turn.output);
  assert.deepEqual(stages.filter(s=>s.type==='local_agent_tool_call').map(s=>s.content.toolCallId),turn.tools.map(t=>t.id));
  assert.doesNotMatch(JSON.stringify(stages),/private/);
});

test('ambiguous tool state remains unknown and does not add spaces during continuation',()=>{
  const stages=tl.render('ABC',[{offset:1,id:'one',status:'pending'},{offset:2,id:'two',status:'in_progress'}],'complete',null);
  assert.equal(stages.filter(s=>s.type==='local_agent_progress').length,2);
  const page={messages:[{role:'assistant',contents:[{content:{crossAgent:{},stages}}]}]};
  assert.deepEqual(tl.seedPage(page).messages[0].contents[0].content.stages,[{type:'generate',content:'ABC'}]);
});

test('replay requires matching session, complete main output and one response per tool',()=>{
  const opts={run:randomUUID(),sid:randomUUID(),output:'startend',tools:[{id:'a',kind:'read',status:'completed'}]};
  const row=(event,data={})=>({session_id:opts.sid,acp_session_id:opts.sid,turn_id:opts.run,llm_call_id:'main',tool_call_id:'a',event,data});
  const events=[row('turn.input'),row('llm.request',{call_kind:''}),
    row('llm.response',{content:'start',thinking:'private'}),
    row('tool.request',{tool_name:'read_file',user_visible:true,arguments:'private'}),
    row('tool.response',{success:true,duration_ms:130,user_visible:true,content:'private'}),
    row('turn.output',{content:'end'}),row('turn.end',{stop_reason:'end_turn'})];
  const tools=tl.fromLog(events,opts);
  assert.equal(tools[0].offset,5);
  const stages=tl.render(opts.output,tools,'complete',null);
  assert.match(stages[1].content.title,/130 ms/);
  assert.doesNotMatch(JSON.stringify(stages),/private/);
  for(const change of [e=>e.pop(),e=>e.splice(4,1),e=>e[4].data.success=false,
    e=>e[3].data.user_visible=false,e=>e[3].tool_call_id='other',e=>e[2].data.content='wrong',
    e=>e[4].acp_session_id='wrong',e=>e.push(e[4])]){
    const copy=structuredClone(events);change(copy);
    assert.throws(()=>tl.fromLog(copy,opts));
  }
});
