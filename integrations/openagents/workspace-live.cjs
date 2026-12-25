#!/usr/bin/env node
'use strict';
// Explicit, opt-in integration check against a disposable OpenAgents workspace.
// Three independently signed-in test accounts. No agent credentials or prompts.
const {randomUUID} = require('node:crypto');
const {workspace, profile} = require('./workspace.cjs');
const {consumer} = require('./consumer.cjs');

async function check(env) {
  if (env.CROSS_AGENT_OA_TOKEN) throw Error('Use individual test accounts only.');
  const contexts = ['BEARER','MEMBER_BEARER','OUTSIDER_BEARER'].map(key=>({
    CROSS_AGENT_OA_URL:env.CROSS_AGENT_OA_URL,
    CROSS_AGENT_OA_WORKSPACE:env.CROSS_AGENT_OA_WORKSPACE,
    CROSS_AGENT_OA_BEARER:env['CROSS_AGENT_OA_'+key]
  }));
  const [owner,member,outsider] = contexts;
  const names = await Promise.all(contexts.map(async ctx=>(await profile(ctx)).email));
  if (names.some(n=>typeof n !== 'string' || !n.trim()) || new Set(names.map(n=>n.toLowerCase())).size !== 3)
    throw Error('Expected three distinct signed-in users.');

  async function denied(input) {
    try { await workspace(input,outsider); }
    catch (e) { if (/^OpenAgents HTTP (401|403)$/.test(e.message)) return; throw e; }
    throw Error('Unexpected non-member access.');
  }
  const requestId = randomUUID();
  const first = {action:'post',title:'Cross-Agent · workspace check',requestId,text:'doctor raccoon'};
  await denied({action:'history',thread:'channel-ca-'+requestId});
  const {workspaceId,thread,messageId} = await workspace(first,owner);
  const read = {action:'history',thread};
  const shared = await workspace(read,member);
  if (shared.messages[0]?.id !== messageId || shared.messages[0].sender !== 'human:'+names[0] ||
      shared.messages[0].text !== first.text) throw Error('Member did not see the original task.');
  const receipt = await consumer(['doctor','raccoon'],{workspaceId,thread,eventId:messageId,
    sender:shared.messages[0].sender,text:first.text},member);
  if (receipt.tool !== 'cross_agent_doctor' || typeof receipt.result?.compatible !== 'boolean')
    throw Error('Invalid read-only MCP result.');
  const answer = {action:'reply',thread,requestId:randomUUID(),text:'Raccoon compatible: '+receipt.result.compatible};
  const reply = await workspace(answer,member);
  const retry = await workspace(answer,member);
  if (reply.messageId !== retry.messageId) throw Error('Reply delivery was not idempotent.');
  const page = await workspace(read,owner);
  if (page.messages.length !== 2 || page.messages[1].id !== reply.messageId ||
      page.messages[1].sender !== 'human:'+names[1] || page.messages[1].text !== answer.text)
    throw Error('The reply did not round-trip.');
  await denied(read);
  await denied({...answer,requestId:randomUUID(),text:'Access check'});
  return {workspaceId,thread,distinctUsers:3,messages:2,tool:receipt.tool,replyDeduplicated:true,outsiderDenied:true};
}
if (require.main === module) (async()=>{
  if (process.argv.length !== 3 || process.argv[2] !== '--live') throw Error('Use --live with an isolated test workspace.');
  console.log(JSON.stringify(await check(process.env)));
})().catch(e=>{console.error(e.message);process.exitCode=1;});

module.exports = {check};
