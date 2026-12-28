'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const cp=require('node:child_process'),path=require('node:path'),os=require('node:os'),fs=require('node:fs');
const {run,checkTransport}=require('../packages/cli/coding-agents.cjs');
const {PassThrough}=require('node:stream');
const {EventEmitter}=require('node:events');
const win={skip:process.platform!=='win32'};

function fixture(t){
  const temp=fs.mkdtempDisposableSync(path.join(os.tmpdir(),'ca-coding-'));
  const cwd=fs.realpathSync.native(temp.path);
  const home=process.env.USERPROFILE;
  t.after(()=>{process.env.USERPROFILE=home;temp.remove()});
  process.env.USERPROFILE=cwd;
  t.mock.method(os,'homedir',()=>cwd);
  for(const rel of ['AppData/Local/Programs/TraeCLI/bin/traex.exe','.codeartsdoer/installers/bin/codearts.exe']){
    const exe=path.join(cwd,rel);
    fs.mkdirSync(path.dirname(exe),{recursive:true});
    fs.writeFileSync(exe,'mock');
  }
  const task='a sample task',model='exact-model',sessionId=randomUUID();
  const good=()=>[
    {type:'thread.started',thread_id:sessionId},
    {type:'turn.started'},
    {type:'item.started',item:{id:'a',type:'agent_message'}},
    {type:'item.completed',item:{id:'a',type:'agent_message',text:'OK'}},
    {type:'turn.completed'}
  ];
  const f={q:{task,model,cwd,requestId:randomUUID()},sessionId,good,events:good(),answer:'OK',signed:true,version:'0.225.0',
    launches:0,checks:0,reason:null,models:'provider/model',identity:'allowed'};
  const ok=stdout=>({status:0,stdout,stderr:''});
  t.mock.method(cp,'spawnSync',(file,args,options)=>{
    assert.equal(options.shell,false);
    assert.equal(options.windowsHide,true);
    assert(!JSON.stringify(args).includes(task));
    assert(!Object.keys(options.env).some(k=>/TOKEN|SECRET|NODE_OPTIONS|AUTH|HOST_WORKSPACE/i.test(k)));
    if(file.endsWith('powershell.exe'))return {status:f.signed?0:1,stderr:'private'};
    if(args[0]==='--version')return ok(file.endsWith('traex.exe')?'traecli '+f.version+'\ninstallation: public':'26.12.7');
    if(args[0]==='models'){
      if(file.endsWith('codearts.exe')){
        assert.deepEqual(args,['models','--pure']);
        return typeof f.models==='string'?ok(f.models):f.models;
      }
      assert.deepEqual(args,['models','--json']);
      f.onCatalog?.();
      const modelRow={name:'Model',provider:'trae',config_name:model,context_window:350000,
        _meta:{trae:{supportsMaxMode:true,maxContextWindow:1000000,access:{assessment:{type:f.identity}}}}};
      return ok(JSON.stringify([modelRow,{...modelRow,config_name:'auto'}]));
    }
    assert.equal(options.cwd,f.q.cwd);
    if(file===process.execPath){
      assert.equal(options.input,model);assert.equal(args[1],'--trae-acp-check');
      f.checks++;
      f.onPreflight?.();
      return ok(JSON.stringify({initialized:true,sessionReady:!f.reason,reason:f.reason}));
    }
    f.launches++;
    assert.equal(options.input,task);
    assert.deepEqual(args,['-a','never','exec','-C',f.q.cwd,'-m',model,'--sandbox','read-only','--ephemeral',
      '--json','--output-last-message',args.at(-2),'-']);
    if(f.answer!==null)fs.writeFileSync(args.at(-2),f.answer);
    return ok(f.events.map(row=>JSON.stringify(row)).join('\n'));
  });
  return f;
}

test('coding CLI rejects incorrect product, implicit live use, overrides and CodeArts prompts',()=>{
  for(const args of [['send','codearts',{},true],['send','trae-cn',{}],['models','other'],['doctor','trae-cn',{web:true}],
    ['send','trae-cn',{extra:true},true]])assert.throws(()=>run(...args));
});

test('coding CLI checks installer and version, and distinguishes catalog access from session readiness',win,t=>{
  const f=fixture(t);
  assert.equal(run('doctor','codearts').dispatchSupported,false);
  assert.equal(run('doctor','trae-cn').sessionReady,null);
  assert.equal(run('models','codearts',{cwd:f.q.cwd}).items[0].id,'provider/model');
  f.models={status:1,stderr:'文件夹未被信任: private'};
  const blocked=run('models','codearts');
  assert.equal(blocked.reason,'workspace-not-trusted');
  assert(!JSON.stringify(blocked).includes('private'));
  f.models={status:1,stderr:'AK/SK required'};
  assert.equal(run('models','codearts').reason,'authentication-required');
  f.models={status:0,stdout:'认证失败，没有设置环境变量CODEARTS_CLI_AK/CODEARTS_CLI_SK',stderr:''};
  assert.equal(run('models','codearts').reason,'authentication-required');
  f.version='0.0.0';
  assert.equal(run('doctor','trae-cn').compatible,false);
  f.signed=false;
  assert.throws(()=>run('models','codearts'));
  assert.equal(f.launches,0);
});

test('TRAE preflight fails closed before conveying the task when the sandbox or model is unavailable',win,t=>{
  const f=fixture(t),items=run('models','trae-cn').items;
  assert.equal(items.length,1);
  assert.equal(items[0].maxContextWindow,1000000);
  for(const change of [{task:'/skill'},{cwd:'.'},{requestId:'bad'},{model:'auto'},{model:'other'},{sandbox:'unsafe'}])
    assert.throws(()=>run('send','trae-cn',{...f.q,...change},true));
  f.identity='unknown';
  assert.throws(()=>run('send','trae-cn',f.q,true),/unavailable/);
  assert.equal(f.checks,0);
  f.identity='allowed';f.reason='sandbox-unavailable';
  assert.throws(()=>run('send','trae-cn',f.q,true),/sandbox-unavailable/);
  assert.equal(f.launches,0);
});

test('TRAE resolves an aliased Windows TEMP before verifying the output file',win,t=>{
  const f=fixture(t);
  const parent=path.join(f.q.cwd,'actual-temp'),alias=path.join(f.q.cwd,'temp-link');
  fs.mkdirSync(parent);
  fs.symlinkSync(parent,alias,'junction');
  t.mock.method(os,'tmpdir',()=>alias);
  const row=run('send','trae-cn',f.q,true);
  assert.equal(row.answer,'OK');
  assert.deepEqual(fs.readdirSync(parent),[]);
});

test('TRAE one shot requires final file, model and full turn evidence and deduplicates',win,t=>{
  const f=fixture(t);
  const row=run('send','trae-cn',f.q,true);
  assert.equal(row.answer,'OK');assert.equal(row.sessionId,f.sessionId);
  assert.equal(row.sessionEvidence,'cli-final');assert.equal(row.modelCheck,'unverified');
  assert.equal(row.desktopVerified,false);assert.equal(row.route,'cli-only');
  assert.throws(()=>run('send','trae-cn',f.q,true),/reserve/);
  assert.equal(f.launches,1);
});

test('TRAE rejects directory replacement during lookup and ACP negotiation',win,t=>{
  const f=fixture(t),parent=f.q.cwd;
  for (const point of ['onCatalog','onPreflight']){
    f.q.cwd=path.join(parent,point);
    fs.mkdirSync(f.q.cwd);
    f[point]=()=>{
      fs.renameSync(f.q.cwd,f.q.cwd+'-old');
      fs.mkdirSync(f.q.cwd);
    };
    assert.throws(()=>run('send','trae-cn',f.q,true),/Directory changed/);
    assert.equal(f.launches,0);
    delete f[point];
  }
});

test('TRAE rejects failure, ID drift, missing terminal evidence and inconsistent output',win,t=>{
  const f=fixture(t);
  for(const change of [
    x=>x.events.pop(),
    x=>x.events.push({type:'turn.completed'}),
    x=>{x.events[3].item.status='error'},
    x=>{x.events[3].item.type='error'},
    x=>{x.events[3].item.model_id='switched'},
    x=>{x.events[3].item.modelId='switched'},
    x=>{x.events[4].exit_code=1},
    x=>{x.events[1].permissionDenials=[{}]},
    x=>{x.events[4].cancelled=true},
    x=>{x.events[4].threadId=randomUUID()},
    x=>{x.events[1].turn_id='a';x.events[4].turnId='b'},
    x=>{x.events[3].item.is_error=true},
    x=>{x.events[3].item.isError=true},
    x=>{x.events[3].item.success=false},
    ...[0,null,'false'].map(value=>x=>{x.events[4].success=value}),
    x=>{x.events[3].item.permission_denials=[{}]},
    x=>{x.events[3].item.permission_denials='invalid'},
    x=>{x.events[3].item.thread_id=randomUUID()},
    x=>{x.events[2].turn_id='first';x.events[3].item.turn_id='other'},
    x=>{x.events[3].item.stop_reason='cancelled'},
    x=>{x.events[2].item.type='command_execution'},
    x=>{x.events[4].model='other'},
    x=>{x.events[4].thread_id=randomUUID()},
    x=>{x.events[4].status='failed'},
    x=>{x.events[4].status='started'},
    x=>{x.events[4].status='in_progress'},
    x=>{x.events[4].stop_reason='cancelled'},
    x=>{x.events.at(-1).item={status:'failed'}},
    x=>{x.events.at(-1).finishReason='cancelled'},
    x=>{x.events[1].item={type:'error'}},
    x=>{x.answer='private'},
    x=>{x.answer=null}
  ]){
    f.q.requestId=randomUUID();f.events=f.good();f.answer='OK';change(f);
    const before=f.launches;
    assert.throws(()=>run('send','trae-cn',f.q,true),e=>/Do not resubmit/.test(e.message)&&!e.message.includes('private'));
    assert.throws(()=>run('send','trae-cn',f.q,true),/reserve/);
    assert.equal(f.launches,before+1);
  }
});

test('ACP probes send no prompt, deny reverse requests and require a positive close acknowledgement',async()=>{
  for(const [ack,expected] of [
    [{},true],[{_meta:{extra:'ignored'}},true],
    [{_meta:{success:true,status:'closed',closed:true,model:'exact-model'}},true],
    [{_meta:{status:'completed',success:true}},true],
    [null,false],[true,false],[1,false],['success',false],[[],false],
    [{error:'private details'},false],[{success:false},false],[{closed:false},false],
    [{status:'failed'},false],[{_meta:{error:'private details'}},false],
    [{_meta:[]},false],[{isError:true},false],
    [{_meta:{status:'failed'}},false],[{_meta:{closed:false}},false],
    [{_meta:{permission_denials:[{}]}},false],[{_meta:{modelId:'wrong'}},false],
    [{_meta:{status:'in_progress'}},false],[{_meta:{status:'timeout'}},false],
    [{_meta:{status:'FAILED'}},false],[{_meta:{status:123}},false],
    [{_meta:{model:'wrong'}},false],[{_meta:{success:'false'}},false],
    [{_meta:{success:0}},false],[{_meta:{closed:'false'}},false],
    [{_meta:{closed:1}},false],[{_meta:{sessionId:randomUUID()}},false],
    [{_meta:null},false]
  ]){
    const child=Object.assign(new EventEmitter(),{
      stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough(),
      kill(){setImmediate(()=>child.emit('close',1))}
    });
    const written=[],sessionId=randomUUID(),model='exact-model';
    child.stdin.on('data',data=>written.push(JSON.parse(data)));
    child.stdin.on('finish',()=>child.emit('close',0));
    const send=frame=>child.stdout.write(JSON.stringify({jsonrpc:'2.0',...frame})+'\n');
    const result=checkTransport(child,model);
    send({id:1,result:{protocolVersion:1,agentInfo:{name:'traecli-acp',version:'0.225.0'}}});
    send({id:98,method:'session/request_permission',params:{private:'never echo'}});
    send({id:2,result:{sessionId,configOptions:[{id:'model',currentValue:model}]}});
    send({id:3,result:ack});
    const row=await result;
    assert.equal(row.sessionReady,expected);
    assert.deepEqual(written.map(m=>m.method),['initialize','session/new',undefined,'session/close']);
    assert.equal(written[2].error.code,-32601);
    assert.deepEqual(written[1].params,{cwd:process.cwd(),mcpServers:[]});
    assert.deepEqual(written[3].params,{sessionId});
    assert.doesNotMatch(JSON.stringify([written,row]),/private details|never echo|session\/prompt/);
    child.stdin.destroy();child.stdout.destroy();child.stderr.destroy();
  }
});
