'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {randomUUID}=require('node:crypto');
const {listen}=require('./listen.cjs');

function host(t){
  const dir=fs.mkdtempDisposableSync(path.join(os.tmpdir(),'native-listener-'));
  t.after(()=>dir.remove());
  const abort=new AbortController(),pulses=[];
  return {workspaceId:randomUUID(),token:randomUUID(),owner:'owner',root:dir.path,
    abort,signal:abort.signal,pulses,check:async n=>n!=='raccoon',
    client:()=>({joinNetwork:async()=>({session_id:randomUUID()}),
      heartbeat:async (w,n)=>pulses.push(n)}),
    ready:async ns=>assert.deepEqual(ns,['workbuddy','codex']),
    run:()=>assert.fail('must not execute')};
}
test('the first request after startup uses the head cursor, never the backlog',async t=>{
  const h=host(t),id=randomUUID(),requests=[];
  h.get=async route=>{
    requests.push(route);
    if(requests.length===1)return {events:[{id}]};
    h.abort.abort();
    return {events:[]};
  };
  await listen(h);
  assert.equal(requests.length,2);
  assert.match(requests[0],/sort=desc/);
  assert.ok(requests[1].endsWith('after='+id));
  assert.deepEqual(h.pulses,['workbuddy','codex','workbuddy','codex']);
});
test('an invalid baseline or a revoked session stops the listener',async t=>{
  const h=host(t);
  h.get=async()=>({events:[{}]});
  await assert.rejects(listen(h),/starting cursor/);
  h.get=async url=>{
    if(url.includes('sort=desc'))return {events:[]};
    throw Object.assign(Error('revoked'),{code:'session_revoked'});
  };
  await assert.rejects(listen(h),/revoked/);
});
