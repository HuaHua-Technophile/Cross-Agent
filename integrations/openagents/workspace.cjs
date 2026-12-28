#!/usr/bin/env node
'use strict';
// OpenAgents Workspace v1 HTTP API. The endpoint and credentials are local policy,
// never part of a task, thread message, or receipt.
const isId = s => typeof s === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(s);
const isThread = s => typeof s === 'string' && /^(?:channel|session)-[a-zA-Z0-9-]{4,64}$/.test(s);
const content = (s, max) => typeof s === 'string' && s.trim() && !s.includes('\0') && s.length <= max;

// The v1 API may omit the network in event projections. If it is present,
// it must match the same workspace as the request and channel.
function matchesWorkspace(row,id) {
  return !!row && ['workspaceId','workspace_id','networkId','network_id','network'].every(
    k=>!Object.hasOwn(row,k)||row[k]===id);
}
function matchesIdentity(me,id,machine) {
  if(!matchesWorkspace(me,id)||!['owner','admin','member','viewer','guest'].includes(me.effectiveRole))return false;
  if(machine)return me.tokenAccess===true && !me.authenticated && !me.email && !me.role;
  return !me.tokenAccess && me.authenticated===true && content(me.email,500) &&
    (!me.role||me.effectiveRole===me.role);
}
function validatePage(page,id,seen=new Set()) {
  if(!matchesWorkspace(page,id)||!Array.isArray(page.events)||page.events.length>100||
    (page.has_more!==undefined&&typeof page.has_more!=='boolean'))throw Error('Unexpected OpenAgents event page.');
  for(const event of page.events) {
    if(!matchesWorkspace(event,id)||!isId(event.id)||seen.has(event.id.toLowerCase()))
      throw Error('Unexpected or duplicate OpenAgents event.');
    seen.add(event.id.toLowerCase());
  }
}

function transport(env) {
  const id = env.CROSS_AGENT_OA_WORKSPACE;
  if (!isId(id)) throw Error('Invalid OpenAgents workspace ID.');
  const {CROSS_AGENT_OA_URL:url, CROSS_AGENT_OA_TOKEN:token, CROSS_AGENT_OA_BEARER:bearer} = env;
  const endpoint = URL.parse(url);
  // Registration requires a literal loopback address, even though localhost also permits HTTP.
  const local = ['127.0.0.1','[::1]'].includes(endpoint?.hostname);
  if (!endpoint || ![endpoint.origin,endpoint.origin+'/'].includes(url) ||
      !(endpoint.protocol === 'https:' || (endpoint.protocol === 'http:' &&
      (local || endpoint.hostname === 'localhost')))) throw Error('Expected HTTPS or loopback OpenAgents origin.');
  const credential = token || bearer;
  if (!!token === !!bearer || typeof credential !== 'string' || !/^[!-~]{1,8192}$/.test(credential)) throw Error('Supply one OpenAgents credential.');
  const headers = token ? {'X-Workspace-Token':token} : {Authorization:'Bearer '+bearer};
  async function api(route, body) {
    let r;
    // A long desktop turn can outlive a pooled HTTP connection. Only retry reads.
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        r = await fetch(endpoint.origin+'/v1/'+route, {
          method:body ? 'POST' : 'GET', redirect:'error', signal:AbortSignal.timeout(15000),
          headers:{...headers,'Content-Type':'application/json'}, body:JSON.stringify(body)
        });
        break;
      } catch (error) {
        if (!body && !attempt && ['UND_ERR_SOCKET','ECONNRESET','EPIPE'].includes(error.cause?.code)) continue;
        throw Error('OpenAgents connection failed. Check history before retrying.');
      }
    }
    if (!r.ok) throw Error('OpenAgents HTTP '+r.status);
    let data;
    try {
      const parts = [];
      let size = 0;
      for await (const part of r.body) {
        size += part.length;
        if (size > 8 * 1024 * 1024) throw Error();
        parts.push(part);
      }
      data = JSON.parse(Buffer.concat(parts).toString('utf8'));
    } catch { throw Error('Invalid or oversized OpenAgents response.'); }
    if (data?.code !== 0 || !data.data || data.error || data.success===false ||
        data.data.error || data.data.success===false) throw Error('Invalid OpenAgents response.');
    return data.data;
  }
  return {api,id,token,origin:endpoint.origin,local};
}

async function workspace(input, env=process.env, seenPageIds) {
  const {action, title, text, requestId, after, thread:existing} = input ?? {};
  const fields = {post:['title','text','requestId'],reply:['thread','text','requestId'],history:['thread','after']};
  const creating = action === 'post', reading = action === 'history';
  if (typeof action !== 'string' || !Object.hasOwn(fields,action) ||
      Object.keys(input).some(k=>k !== 'action' && !fields[action].includes(k)) ||
      (!creating && !isThread(existing)) || (creating && !content(title,120)) ||
      (!reading && (!content(text,12000) || !isId(requestId))) ||
      (after !== undefined && !isId(after))) throw Error('Invalid OpenAgents request or workspace ID.');
  const {api,id:workspaceId,token} = transport(env);
  const root = 'workspaces/'+workspaceId;
  const machine = !!token;
  const me = await api(root+'/me');
  if (!matchesIdentity(me,workspaceId,machine)) throw Error('OpenAgents identity mismatch.');
  if (!reading && !['owner','admin','member'].includes(me.effectiveRole)) throw Error('OpenAgents write access required.');
  const source = machine ? 'openagents:cross-agent' : 'human:'+me.email;
  // Channel creation has no delivery key. A deterministic name prevents
  // creating duplicate threads. Recover partial writes via history + reply.
  const thread = creating ? 'channel-ca-'+requestId.toLowerCase() : existing;
  const target = 'channel/'+thread;
  if (creating) {
    const prior = await api(root+'/channels/'+thread).catch(error=>{
      if (error.message !== 'OpenAgents HTTP 404') throw error;
    });
    if (prior) throw Error('Thread already exists. Check its history before replying.');
    const result = await api('events',{network:workspaceId,type:'network.channel.create',source,target:'core',
      payload:{name:thread,title,title_manually_set:true,visibility:'public',participants:[]}});
    if (!matchesWorkspace(result,workspaceId) || result?.metadata?.channel_name !== thread || result.metadata.visibility !== 'public' ||
        result.source !== source) throw Error('Unexpected OpenAgents thread confirmation.');
  }
  const ch = await api(root+'/channels/'+thread);
  if (!matchesWorkspace(ch,workspaceId) || ch.workspaceId !== workspaceId || ch.name !== thread || ch.status !== 'active')
    throw Error('Unexpected or inactive OpenAgents thread.');
  if (reading) {
    const params = new URLSearchParams({network:workspaceId,channel:thread,type:'workspace.message.posted',
      limit:'100',sort:'asc',...(after ? {after} : {})});
    const page = await api('events?'+params);
    // Track raw IDs across a reviewed scan before omitting recalled or hidden
    // messages. History consumers still receive only the visible projection.
    validatePage(page,workspaceId,seenPageIds);
    const messages = [];
    for (const e of page.events) {
      if (e?.target !== target || e.type !== 'workspace.message.posted' ||
          !content(e.source,512) || !Number.isFinite(e.timestamp)) throw Error('Unexpected OpenAgents event.');
      if (e.metadata?.recalled || !['artifact','chat'].includes(e.payload?.message_type ?? 'chat') ||
          typeof e.payload?.content !== 'string') continue;
      if (e.source.startsWith('human:') &&
          ((e.payload.sender_email&&'human:'+e.payload.sender_email!==e.source)||
           (e.payload.sender_type&&e.payload.sender_type!=='human')))
        throw Error('Conflicting OpenAgents event sender.');
      messages.push({id:e.id,sender:e.source,text:e.payload.content,timestamp:e.timestamp});
    }
    if (page.has_more && (!isId(page.newest_id) || page.newest_id !== page.events.at(-1)?.id ||
        page.newest_id === after)) throw Error('Invalid OpenAgents cursor.');
    return {workspaceId,thread,messages,...(page.has_more ? {next:page.newest_id} : {})};
  }
  // Use a non-routing artifact rather than a human chat prompt. Workspace
  // notifications, integrations and watchers still obey server policy.
  const result = await api('events',{network:workspaceId,type:'workspace.message.posted',source,target,
    payload:{content:text,message_type:'artifact'},metadata:{target_agents:['__no_response__']},
    idempotency_key:requestId});
  const targets = result?.metadata?.target_agents;
  if (!matchesWorkspace(result,workspaceId) || !isId(result?.id) || result.type !== 'workspace.message.posted' || result.target !== target ||
      result.source !== source || result.payload?.content !== text || result.payload?.message_type !== 'artifact' ||
      result.metadata?.recalled ||
      !Array.isArray(targets) || targets.length !== 1 || targets[0] !== '__no_response__')
    throw Error('Unconfirmed OpenAgents message. Check history before retrying.');
  return {workspaceId,thread,messageId:result.id};
}

if (require.main === module) (async()=>{
  let input;
  try { input=JSON.parse(require('node:fs').readFileSync(0,'utf8').replace(/^\uFEFF/,'')); }
  catch { throw Error('Expected JSON on stdin.'); }
  console.log(JSON.stringify(await workspace(input)));
})().catch(e=>{ console.error(e.message); process.exitCode=1; });

module.exports = {workspace, profile:env=>transport(env).api('account/profile'), transport, isId, isThread, matchesWorkspace, matchesIdentity, validatePage};
