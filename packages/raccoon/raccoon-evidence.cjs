'use strict';
const fs=require('node:fs');
const path=require('node:path');
const positive=x=>Number.isSafeInteger(x)&&x>0;
const present=x=>typeof x==='string'&&x.trim().length>0;
const missing=()=>({
  source:'box-agent-log',status:'unverified',
  serverThinkingLevel:'unverified',serverContextWindow:'unverified'
});

// Only report scalar evidence. Never return bodies, IDs, prompts, or reasoning.
function summarize(events,{sid,run,expected,settings={},record}){
  let start,active=false,completed=false;
  const calls=new Map();
  for(const {session_id,acp_session_id,turn_id,event,llm_call_id:id,data} of events){
    if(session_id!==sid||acp_session_id!==sid)continue;
    if(event==='session.start'){
      if(active)return missing();
      start={context_window:data.context_window,context_token_limit:data.context_token_limit};
      continue;
    }
    if(turn_id!==run)continue;
    if(event==='turn.input'){
      if(active||!start)return missing();
      active=true;
    }
    if(!active)continue;
    if(event==='turn.end'){
      completed=data.stop_reason==='end_turn';
      break;
    }
    if(event==='llm.request' && data.call_kind===''){
      if(!present(id)||calls.has(id)||data.model!==expected||calls.size>=4096)return missing();
      calls.set(id,{enabled:data.thinking_enabled});
    }
    // The same turn can include independent title, memory and utility calls.
    if(event==='llm.response'&&calls.has(id)){
      const call=calls.get(id);
      if(call.answered||data.model!==expected)return missing();
      call.answered=true;
      call.ids=present(data.provider_response_id)&&present(data.provider_request_id);
      call.reasoningTokens=data.usage?.completion_tokens_details?.reasoning_tokens??data.usage?.reasoning_tokens;
      call.reasoning=present(data.thinking)||positive(call.reasoningTokens);
      call.prompt=data.usage?.prompt_tokens;
      call.completion=data.usage?.completion_tokens;
    }
  }
  const rows=[...calls.values()];
  if(!completed||!rows.length||rows.some(c=>!c.answered))return missing();
  const levels=new Set(rows.map(c=>c.enabled));
  const enabled=levels.size===1&&typeof rows[0].enabled==='boolean'?rows[0].enabled:null;
  const window=positive(start.context_window)?start.context_window:null;
  const budget=positive(start.context_token_limit)?start.context_token_limit:null;
  const limits=record.limits||[];
  const check=(actual,requested)=>actual==null||requested==null?'unverified':actual===requested?'matched':'mismatch';
  const usage=rows.every(c=>positive(c.prompt)&&Number.isSafeInteger(c.completion)&&c.completion>=0);
  const reasoning=rows.some(c=>c.reasoning);
  const counted=rows.every(c=>Number.isSafeInteger(c.reasoningTokens)&&c.reasoningTokens>=0);
  const requested=settings.thinking==null?null:settings.thinking!=='off';
  const wrongSwitch=requested!=null&&rows.some(c=>typeof c.enabled==='boolean'&&c.enabled!==requested);
  return {...missing(),status:'paired',calls:rows.length,
    providerIdsPresent:rows.every(c=>c.ids),thinkingEnabled:enabled,reasoningObserved:reasoning,
    thinkingSwitchCheck:wrongSwitch||(requested===false&&reasoning)?'mismatch':check(enabled,requested),
    reasoningTokens:counted?rows.reduce((n,c)=>n+c.reasoningTokens,0):null,
    contextWindow:window,contextWindowCheck:check(window,settings.contextWindow),
    inputBudget:budget,inputBudgetCheck:limits.length>1?'mismatch':check(budget,limits[0]),
    maxPromptTokens:usage?Math.max(...rows.map(c=>c.prompt)):null,
    completionTokens:usage?rows.reduce((n,c)=>n+c.completion,0):null
  };
}

function readEvidence(options){
  const {agentHome,sid,verified,evidenceLines}=options;
  if(!verified||typeof sid!=='string'||!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(sid))return missing();
  const file=path.join(agentHome,'log','sessions',sid+'.jsonl');
  let fd;
  try{
    if(!fs.lstatSync(file).isFile())return missing();
    fd=fs.openSync(file,'r');
    const events=/"event"\s*:\s*"(session\.start|llm\.(request|response)|turn\.(input|end))"/;
    return summarize(evidenceLines(fd,events),options);
  }catch{return missing()}
  finally{if(fd!==undefined)fs.closeSync(fd)}
}
function settingsCheck(proof){
  const checks=[proof.thinkingSwitchCheck,proof.contextWindowCheck,proof.inputBudgetCheck];
  if(checks.includes('mismatch'))return 'mismatch';
  return checks.every(c=>c==='matched')?'matched-local':'unverified';
}
module.exports={readEvidence,summarize,settingsCheck};
