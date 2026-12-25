#!/usr/bin/env node
'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),os=require('node:os');
const {spawnSync}=require('node:child_process');
function invoke(args,input=''){
  const r=spawnSync(process.execPath,[path.join(__dirname,'raccoon.cjs'),...args],{
    input,encoding:'utf8',env:require('./environment.cjs')(),windowsHide:true,timeout:args.includes('--ask')?630000:180000,maxBuffer:8*1024*1024});
  // Exit 2 still carries the completed turn. Save its receipt before rejecting.
  if(r.status===2&&args.includes('--ask')){
    const failed=JSON.parse(r.stdout);
    if(failed?.sessionId&&failed.runId)return {...failed,failedCheck:true};
  }
  if(r.status!==0)throw Error(r.error?.message||r.stderr.split('\n').find(s=>/^Error:/.test(s))||'Raccoon unavailable. Check client, workspace and model.');
  return JSON.parse(r.stdout);
}
const catalog=()=>invoke(['--models']);
const {policy,flags}=require('./selection.cjs');
const preferences=policy('raccoon');
function run(action,q={},live=false){
  if(action==='forget')return preferences.forget();
  if(action==='models')return preferences.describe(catalog());
  if(action==='configure')return preferences.configure(catalog(),q);
  if(action==='send'&&!q.sessionId&&live&&!preferences.saved())throw Error('SETUP_REQUIRED: configure this adapter first');
  if(action==='send'&&!live)throw Error('Require --live');

  if(action==='doctor')return JSON.parse(spawnSync(process.execPath,[path.join(__dirname,'raccoon.cjs'),'--compat'],{encoding:'utf8',env:require('./environment.cjs')(),windowsHide:true,timeout:30000}).stdout||'{"compatible":false}');

  if(!['resolve','send','last','progress'].includes(action))throw Error('Unknown action');
  if((q.cwd!==undefined)===(q.project!==undefined))throw Error('Specify either cwd or project');
  if(q.cwd!==undefined&&!path.isAbsolute(q.cwd))throw Error('Absolute cwd required');
  const ref=q.cwd?['--cwd',q.cwd]:['--project',q.project];

  if(action==='last'||action==='progress'){
    if(typeof q.sessionId!=='string'||!q.sessionId)throw Error('Missing sessionId');
    if(action==='progress'&&!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(q.sessionId))throw Error('Invalid session ID');
    const row=invoke([action==='last'?'--last':'--inspect',q.sessionId]);
    const target=invoke(['--resolve',...ref,'--model',row.model]);
    if(path.relative(row.workspace,target.cwd))throw Error('Session does not belong to the requested directory');
    if(action==='progress'){
      if(row.sessionId!==q.sessionId||!row.runId||q.after&&q.after!==row.runId)
        throw Error('Unexpected session or turn. Do not resubmit.');
      // No business text, paths, tool arguments or output in a progress poll.
      const {sessionId,runId,status,updated,progress,desktopWorkspaceEvidence,desktopReplayPaused,modelCheck}=row;
      return {sessionId,runId,status,updated,progress,desktopWorkspaceEvidence,desktopReplayPaused,modelCheck};
    }
    return row;
  }
  const data=catalog();
  const select=action==='send'||preferences.saved()?preferences.forSend:preferences.resolve;
  const prior=q.sessionId?run('last',q):null;
  if(prior&&action==='send')checkContinuation(q,prior);
  const choice=select(data,q,prior);
  const target=invoke(['--resolve',...ref,...flags(choice)]);
  if(action==='resolve')return {...target,selectionSource:choice.selectionSource};
  if(!live||!q.task?.trim()||!(/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(q.requestId)))
    throw Error('Require --live, UUID requestId and task');
  if(Boolean(q.sessionId)!==Boolean(q.after)||(!q.sessionId&&!q.title?.trim()))throw Error('New title or sessionId + after required');
  const dir=path.join(os.homedir(),'AppData','Local','Cross-Agent','oss-raccoon','receipts');
  fs.mkdirSync(dir,{recursive:true,mode:0o700});
  const record=path.join(dir,q.requestId.toLowerCase()+'.json');
  fs.writeFileSync(record,JSON.stringify({status:'reserved'}),{flag:'wx',mode:0o600});
  const args=['--cwd',target.cwd,...flags(choice),'--timeout','600','--ask','-',...(q.sessionId?['--resume',q.sessionId,'--after',q.after]:['--title',q.title])];
  const reply=invoke(args,q.task);
  const receipt={sessionId:reply.sessionId,desktopId:reply.desktopId,runId:reply.runId};
  fs.writeFileSync(record,JSON.stringify(receipt));
  if(reply.failedCheck)throw Error('Model or runtime settings mismatch. Do not retry. Inspect '+reply.sessionId);
  const saved=invoke(['--last',reply.sessionId]);
  const digest=crypto.createHash('sha256').update(q.task.replace(/^\uFEFF/,'').replace(/\r\n/g,'\n').replace(/\n+$/,'')).digest('hex');
  if(reply.model!==choice.model||reply.workspace!==target.cwd||(prior&&reply.desktopId!==prior.desktopId)||
     saved.sessionId!==reply.sessionId||saved.status!=='complete'||!saved.answer?.trim()||!reply.listed||reply.modelCheck!=='verified'||saved.inputSha256!==digest||saved.model!==choice.model||saved.modelCheck!=='verified'||
     saved.answer!==reply.answer||saved.runId!==reply.runId||saved.desktopId!==reply.desktopId||path.relative(target.cwd,saved.workspace)||
     (q.sessionId&&(reply.sessionId!==q.sessionId||reply.runId===q.after)))throw Error('Raccoon receipt mismatch. Inspect '+reply.sessionId);
  if((choice.thinking!=null&&saved.thinking!==choice.thinking)||(choice.contextWindow!=null&&saved.contextWindow!==choice.contextWindow))throw Error('Stored settings mismatch');
  if(saved.runtimeSettingsCheck==='mismatch'||reply.runtimeSettingsCheck==='mismatch')
    throw Error('Runtime settings mismatch. Answer saved. Do not retry. Inspect '+reply.sessionId);
  return {...receipt,requestId:q.requestId,modelCheck:saved.modelCheck,thinking:saved.thinking,contextWindow:saved.contextWindow,
    selectionSource:choice.selectionSource,settingsEvidence:'local-binding-and-request',desktopWorkspaceEvidence:saved.desktopWorkspaceEvidence,
    runtimeEvidence:saved.runtimeEvidence,runtimeSettingsCheck:saved.runtimeSettingsCheck,
    remembered:q.remember===true&&preferences.record(choice,saved),workspace:saved.workspace,model:saved.model,answer:saved.answer,closeAcknowledged:reply.closeAcknowledged};
}
// Check before reserving a request. The native adapter rechecks under its own lock.
function checkContinuation(q,prior){
  if(prior.sessionId!==q.sessionId||!q.after||prior.runId!==q.after||
     prior.status!=='complete'||prior.writerProbe!=='readable'||prior.modelCheck!=='verified'||
     prior.runtimeSettingsCheck==='mismatch')
    throw Error('Stale, busy or inconsistent Raccoon session. Check the latest native turn.');
}
module.exports={run,checkContinuation};
if(require.main===module){
  const [action,flag]=process.argv.slice(2);
  try{
    if(!action||action==='--help')console.log('cross-agent-raccoon doctor|models|configure|forget|resolve|send --live|last|progress   (JSON stdin)');
    else console.log(JSON.stringify(run(action,['configure','resolve','send','last','progress'].includes(action)?JSON.parse(fs.readFileSync(0,'utf8').replace(/^\uFEFF/,'')):{},flag==='--live')));
  }catch(e){console.error(e.message);process.exitCode=1}
}
