'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {summarize,settingsCheck,readEvidence}=require('../packages/raccoon/raccoon-evidence.cjs');
const config={sid:'session',run:'turn',expected:'model',settings:{thinking:'level_5',contextWindow:1000},record:{limits:[780]}};
const row=(event,data={},id='main')=>({session_id:'session',acp_session_id:'session',turn_id:'turn',llm_call_id:id,event,data});
const request={model:'model',call_kind:'',thinking_enabled:true};
const response={model:'model',provider_response_id:'secret',provider_request_id:'secret',thinking:'private',usage:{prompt_tokens:75,completion_tokens:23}};
const sample=()=>[
  row('session.start',{context_window:512,context_token_limit:320}),
  row('session.start',{context_window:1000,context_token_limit:780}),
  row('turn.input',{prompt:'private'}),
  row('llm.request',{...request,call_kind:'title_generate',thinking_enabled:false},'title'),
  row('llm.request',request),
  row('llm.response',{...response,usage:{prompt_tokens:999}},'title'),
  row('llm.response',response),
  row('turn.end',{stop_reason:'end_turn'})
];
test('Main response telemetry is scoped, minimized and distinct from proof of server settings',()=>{
  const proof=summarize(sample(),config);
  assert.equal(settingsCheck(proof),'matched-local');
  assert.equal(proof.calls,1);
  assert.equal(proof.inputBudget,780);
  assert.equal(proof.maxPromptTokens,75);
  assert.equal(proof.reasoningObserved,true);
  assert.equal(proof.reasoningTokens,null);
  assert.equal(proof.serverThinkingLevel,'unverified');
  assert.equal(proof.serverContextWindow,'unverified');
  assert.doesNotMatch(JSON.stringify(proof),/secret|private/);
});
test('No inference from failed, duplicate, wrong-model, wrong-turn or unrelated responses',()=>{
  for(const change of [{turn_id:'other'},{session_id:'other'},{acp_session_id:'other'},{llm_call_id:'title'},{data:{model:'other'}}]){
    const events=sample();
    Object.assign(events[6],change);
    assert.equal(summarize(events,config).status,'unverified');
  }
  const events=sample();
  events.splice(6,0,events[6]);
  assert.equal(summarize(events,config).status,'unverified');
  assert.equal(summarize(sample().slice(0,-1),config).status,'unverified');
  assert.equal(readEvidence({sid:'../unsafe',verified:true}).status,'unverified');
});
test('Mixed switch, context mismatch and budget mismatch are visible',()=>{
  const events=sample();
  events.splice(7,0,row('llm.request',{...request,thinking_enabled:false},'other'),row('llm.response',response,'other'));
  assert.equal(settingsCheck(summarize(events,config)),'mismatch');
  assert.equal(settingsCheck(summarize(sample(),{...config,settings:{contextWindow:512}})),'mismatch');
  assert.equal(settingsCheck(summarize(sample(),{...config,record:{limits:[420]}})),'mismatch');
  assert.equal(settingsCheck(summarize(sample(),{...config,record:{}})),'unverified');
});
test('Only explicit provider counters count as reasoning tokens',()=>{
  const events=sample();
  events[6].data={...response,thinking:null,usage:{...response.usage,completion_tokens_details:{reasoning_tokens:12}}};
  const proof=summarize(events,config);
  assert.equal(proof.reasoningTokens,12);
  assert.equal(proof.reasoningObserved,true);
  assert.equal(proof.completionTokens,23);
});
