#!/usr/bin/env node
'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {spawnSync}=require('node:child_process');
const setup=require('./provision.cjs');
function catalog(){
  if(!setup.inspect().installed)throw Error('Install the WorkBuddy extension first');
  const result=spawnSync(process.execPath,[path.join(__dirname,'workbuddy-extension-client.cjs'),'models'],{encoding:'utf8',env:require('./environment.cjs')(),windowsHide:true,timeout:30000});
  const row=result.status===0?JSON.parse(result.stdout):null;
  if(!row?.ok||!row.catalog?.items?.length)throw Error('WorkBuddy catalog unavailable');
  return row.catalog;
}
function python(file,args,input=''){
  const result=spawnSync('python',['-I','-X','utf8','-B',path.join(__dirname,file),...args],{
    env:require('./environment.cjs')(),windowsHide:true,encoding:'utf8',input,
    timeout:args.includes('--live')?7480000:280000,maxBuffer:8*1024*1024
  });
  if(result.status!==0)throw Error(result.error?.message||result.stderr.trim().split('\n').at(-1)||'WorkBuddy unavailable');
  return JSON.parse(result.stdout);
}
const {policy,flags}=require('./selection.cjs');
const preferences=policy('workbuddy');
function run(action,q={},live=false){
  if(action==='forget')return preferences.forget();
  if(action==='models')return preferences.describe(catalog());
  if(action==='configure')return preferences.configure(catalog(),q);
  if(action==='send'&&!q.sessionId&&live&&!preferences.saved())throw Error('SETUP_REQUIRED: configure this adapter first');
  if(action==='send'&&!live)throw Error('Require --live');

  if(action==='install'||action==='uninstall'){
    if(process.platform!=='win32')throw Error('Windows only');
    return setup[action]();
  }
  if(action==='doctor'){
    let extension;
    try{extension=setup.inspect().installed?'installed':'absent'}catch{extension='conflict'}
    const info=python('workbuddy-desktop.py',['--doctor']);
    return {...info,extension,compatible:info.storage==='ok'&&extension==='installed'};
  }
  if(!['resolve','send','last','progress'].includes(action))throw Error('Unknown action');
  const target=q.cwd??q.project;
  if(typeof target!=='string'||!target.trim()||target.startsWith('-')||(q.project!==undefined&&q.cwd!==undefined)||
    (q.cwd!==undefined&&!path.isAbsolute(target)))throw Error('Supply one project name or absolute cwd');

  if(action==='progress'){
    const uuid=x=>typeof x==='string'&&/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(x);
    let sid=q.sessionId,binding;
    if(q.requestId!==undefined){
      if(!uuid(q.requestId))throw Error('Invalid request ID');
      const id=q.requestId.replaceAll('-','').toLowerCase();
      const file=path.join(require('node:os').homedir(),'AppData','Local','Cross-Agent','oss-workbuddy','receipts',id+'.json');
      if(path.relative(file,fs.realpathSync.native(file)))throw Error('Unexpected receipt path');
      binding=JSON.parse(fs.readFileSync(file,'utf8'));
      if(binding.requestId!==id||sid!==undefined&&sid!==binding.desktopId||!binding.inputSha256||!binding.model)
        throw Error('Unexpected request link');
      sid=binding.desktopId;
    }
    if(!uuid(sid))throw Error('Missing session or request ID');
    const row=python('workbuddy-desktop.py',['--progress',sid,'--project',target]);
    if(row.desktopId!==sid||row.origin!=='workspace'||!/^[0-9a-f]{32}$/.test(row.runId)||
       q.after!==undefined&&q.after!==row.runId||binding&&(row.previous!==binding.after||
       row.inputSha256!==binding.inputSha256||row.model!==binding.model))throw Error('Unconfirmed current turn. Do not resubmit.');
    const {total,results,messages}=row.progress;
    if(![total,results,messages].every(x=>Number.isSafeInteger(x)&&x>=0)||results>total||
       row.status==='complete'&&results!==total||
       !['running','complete','error','cancelled','interrupted','settling','unknown'].includes(row.status))throw Error('Invalid progress');
    return {sessionId:sid,runId:row.runId,status:row.status,updated:Number.isSafeInteger(row.updated)?row.updated:null,
      progress:{source:'workbuddy-history',total,results,messages}};
  }
  const resolved=python('workbuddy-desktop.py',['--resolve',target]);

  if(action==='last'){
    if(typeof q.sessionId!=='string'||!q.sessionId)throw Error('Missing sessionId');
    const row=python('workbuddy-desktop.py',['--handoff',q.sessionId,'--project',target,'--answer']);
    return {...row,sessionId:row.desktopId};
  }
  const data=catalog();
  const select=action==='send'||preferences.saved()?preferences.forSend:preferences.resolve;
  const choice=select(data,q,q.sessionId?run('last',q):null);
  const {model}=choice;
  if(action==='resolve')return {...resolved,...choice};
  if(!q.task?.trim()||typeof q.requestId!=='string'||!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(q.requestId))throw Error('Require --live, requestId and task');
  if(Boolean(q.sessionId)!==Boolean(q.after)||(!q.sessionId&&!q.title?.trim()))throw Error('New title or sessionId + after required');
  const sid=q.sessionId||crypto.randomUUID();
  const args=['--live','workbuddy','--allow-model',...flags(choice),'--request-id',q.requestId,'--desktop-id',sid,'--project',target,
    ...(q.sessionId?['--after',q.after]:['--title',q.title])];
  const row=python('workbuddy-direct.py',args,q.task);
  if(row.requestId!==q.requestId.replaceAll('-','').toLowerCase()||row.ordinaryDirect!==true||
     !(/^[a-f0-9]{32}$/.test(row.runId))||(!q.sessionId&&row.turns!==1)||
     ['thinking','contextWindow'].some(k=>choice[k]!=null&&row[k]!==choice[k])||
     row.origin!=='workspace'||row.clientMode!=='extension'||!row.answer?.trim()||
     row.inputSha256!==crypto.createHash('sha256').update(q.task.replace(/^\uFEFF/,'').replace(/\r\n/g,'\n').replace(/\n+$/,'')).digest('hex')||
     row.desktopId!==sid||row.model!==model||row.modelCheck!=='verified'||row.restarted!==false||
     row.workspace!==resolved.cwd||row.spaceId!==resolved.spaceId||row.status!=='complete'||row.runId===q.after)
    throw Error('WorkBuddy receipt mismatch. Inspect '+sid+' before retrying.');
  return {...row,sessionId:sid,requestId:q.requestId,selectionSource:choice.selectionSource,
    settingsEvidence:'desktop-session',remembered:q.remember===true&&preferences.record(choice,row)};
}
module.exports={run};
if(require.main===module){
  const [action,flag]=process.argv.slice(2);
  try{
    if(!action||action==='--help')console.log('cross-agent-workbuddy install|uninstall|doctor|models|configure|forget|resolve|send --live|last|progress   (JSON stdin)');
    else console.log(JSON.stringify(run(action,['configure','resolve','send','last','progress'].includes(action)?JSON.parse(fs.readFileSync(0,'utf8').replace(/^\uFEFF/,'')):{},flag==='--live')));
  }catch(e){console.error(e.message);process.exitCode=1}
}
