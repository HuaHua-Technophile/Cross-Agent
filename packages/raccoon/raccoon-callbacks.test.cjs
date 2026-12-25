'use strict';
const test=require('node:test'), assert=require('node:assert/strict');
const {callbacks}=require('./raccoon-callbacks.cjs');
const {capture,actualTools}=require('./raccoon-timeline.cjs');

test('reused ACP callback IDs cannot carry a late approval to the next turn',()=>{
  const sent=[],forwarded=[];
  const bridge=callbacks(x=>sent.push(x),x=>forwarded.push(x));
  const first={run:'one'},second={run:'two'};
  const request={jsonrpc:'2.0',method:'session/request_permission',params:{sessionId:'s'},id:3};
  bridge.receive(request,first);
  bridge.finish(first);
  assert.equal(sent[0].result.outcome.outcome,'cancelled');
  bridge.receive(request,second);
  assert.notEqual(forwarded[0].id,forwarded[1].id);
  bridge.respond({id:forwarded[0].id,result:{outcome:{outcome:'selected'}}});
  assert.equal(sent.length,1);
  bridge.respond({id:forwarded[1].id,result:{outcome:{outcome:'cancelled'}}});
  assert.equal(sent[1].id,3);
  bridge.receive({...request,params:{_meta:{turnId:'one'}}},second);
  bridge.receive(request,{...second,cancelRequested:true});
  assert.equal(forwarded.length,2);
  assert.equal(sent.length,4);
});

test('non-permission callbacks receive exactly one matching response',()=>{
  const sent=[],forwarded=[];
  const bridge=callbacks(x=>sent.push(x),x=>forwarded.push(x));
  const t={run:'current'};
  bridge.receive({method:'fs/read_text_file',id:42,params:{}},t);
  const response={id:forwarded[0].id,result:{content:'fixture'}};
  bridge.respond(response);bridge.respond(response);bridge.finish(t);
  assert.deepEqual(sent,[{...response,id:42}]);
});

test('tool totals exclude Box activity, output and usage markers including older stored records',()=>{
  const turn={tools:[],output:''};
  const fixtures=['agent-activity-1','llm-output-2','turn-usage-abcd','call_1'];
  for(const toolCallId of fixtures)capture(turn,{toolCallId,status:'in_progress'});
  capture(turn,{toolCallId:'call_1',status:'completed'});
  assert.equal(turn.tools.length,1);
  assert.equal(turn.tools[0].status,'completed');
  assert.deepEqual(actualTools(fixtures.map(id=>({id}))),[{id:'call_1'}]);
});
