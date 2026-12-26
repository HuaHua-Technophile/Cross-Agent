'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const cp=require('node:child_process');
const {PassThrough}=require('node:stream');
const {EventEmitter}=require('node:events');
const desktop=require('../packages/cli/doubao-desktop.cjs');

// Purely synthetic, deliberately outside the JS safe-integer range.
const sid='90071992547409931',mid='90071992547409933';
const trace='trace_1';
function event(name,meta,options={}){
  const prefix='[123:456:0101/000001.123:INFO:FRONTEND(1)] [neotix] [office-api-logger] '+
    '[page_load_metrics][doubao-chat][traceId-'+(options.trace??trace)+'][AhaPageLoadMetricsObserverPtr: 0x1] '+
    '"[webview][unknown][flow-web][logifier-report]: ';
  const payload=JSON.stringify({version:1,type:'event',level:'info',eventName:name,meta,...options.envelope});
  return prefix+payload+'", source: fixture';
}
const list=(extra={},o)=>event('message_list_render',{conversation_id:sid,success:1,target_exists:1,
  render_phase:'success',message_count:2,...extra},o);
const end=(extra={},o)=>event('message_render_end',{conversation_id:sid,message_id:mid,type:'receive',
  is_finish:true,render_status:'1',block_count:1,raw_root_block_count:1,report_root_node_count:1,
  text_block_char_length:7,timestamp:Date.now(),...extra},o);
function inspect(...lines){
  const state={};
  for(const line of lines)desktop.observe(state,line,sid,mid);
  return state;
}

test('a later failed render invalidates an earlier success for the same message',()=>{
  for(const failure of [{isError:true},{status:'FAILED'},{cancelled:true},{exitCode:1},{render_status:'0'},
    {status:'interrupted'},{status:'timed_out'},{stop_reason:'cancelled'},{permission_denials:[{}]}]){
    assert.equal(inspect(list(),end(),end(failure)).length,undefined);
    assert.equal(inspect(list(),end(),end({...failure,message_id:sid})).length,7);
  }
  assert.equal(inspect(list(),end(),end({},{envelope:{isError:true}})).length,undefined);
});
test('links preserve decimal IDs without coercion, paths or extra parameters',()=>{
  assert.equal(desktop.link(sid,mid),'doubao://chat/'+sid+'/'+mid);
  for(const bad of [null,undefined,'',false,1,Number(mid),'012','0','-1','1.2','/','1?','1#','1 2','1'.repeat(33)]){
    assert.throws(()=>desktop.link(sid,bad));
    assert.throws(()=>desktop.link(bad,mid));
  }
});
test('render evidence requires the matched list, target and completed received message on one trace',()=>{
  const state=inspect(list(),end());
  assert.equal(state.listed,true);assert.equal(state.length,7);
  assert.equal(inspect(list(),list({}, {trace:'new'})).listGeneration,2);
  for(const line of [
    list({conversation_id:mid}),list({conversation_id:Number(sid)}),list({conversation_id:'8'+sid}),
    list({target_exists:0}),list({success:false}),list({render_phase:'pending'}),
    list({message_count:0}),list({message_count:'2'}),list({}, {envelope:{type:'error'}}),
    list({}, {envelope:{version:2}}),list({}, {envelope:{error:'failed'}}),list({error:'failed'}),
    list().replace('[doubao-chat]','[another-page]'),list().replace(':INFO:',':ERROR:'),
    list().replace('traceId-'+trace,'traceId-'),list().slice(0,-20),'invalid'
  ])assert(!inspect(line,end()).length);
  for(const line of [
    end({conversation_id:mid}),end({conversation_id:'2'+sid}),end({message_id:sid}),end({message_id:mid+'8'}),
    end({message_id:Number(mid)}),end({message_id:undefined,local_message_id:mid}),
    end({is_finish:false}),end({type:'send'}),end({render_status:'0'}),end({is_finish:1}),
    end({block_count:0}),end({block_count:'1'}),end({success:false}),end({success:0}),end({timestamp:Date.now()+99999}),end({}, {envelope:{success:false}}),end({text_block_char_length:-1}),end({text_block_char_length:0}),
    end({text_block_char_length:'7'}),end({text_block_char_length:2.5}),end({error:'failed'}),
    end({},{trace:'trace_2'}),end({},{envelope:{error:'error'}}),end().slice(0,-20)
  ])assert(!inspect(list(),line).length);
  assert(!inspect(end(),list()).length);
  assert(!inspect(list(),end().split('", source:')[0]+' junk').length);
  assert(!inspect(list(),end(),list({}, {trace:'next'})).length);
  assert(!inspect(list(),end(),list({success:0})).length);
  const other=inspect(list());
  desktop.observe(other,end({conversation_id:mid}),mid,mid);
  assert(!other.length);
  desktop.observe(other,end({message_id:sid}),sid,sid);
  assert(!other.length);
});

function temp(t){
  const home=fs.mkdtempDisposableSync(path.join(os.tmpdir(),'ca-render-test-'));
  t.after(()=>home.remove());
  const real=fs.realpathSync.native(home.path);
  t.mock.method(os,'homedir',()=>real);
  const base=path.join(real,'AppData','Local');
  const dir=path.join(base,'Doubao','User Data','sdk_storage','log');
  fs.mkdirSync(dir,{recursive:true});
  return {base,dir,log:path.join(dir,'saman_frontend_2000.0101.0.log')};
}

test('only new complete records count; rotated files still require the same target and trace',t=>{
  const {log,dir}=temp(t);
  fs.writeFileSync(log,list()+'\n'+end()+'\n');
  const scan=desktop.follow(sid,mid);
  assert(!scan().listed);
  fs.writeFileSync(path.join(dir,'other.log'),list()+'\n'+end()+'\n');
  assert(!scan().listed);
  fs.appendFileSync(log,list().slice(0,50));
  assert(!scan().listed);
  fs.appendFileSync(log,list().slice(50)+'\r\n'+end({message_id:sid})+'\n');
  assert.equal(scan().listed,true);assert(!scan().length);
  fs.appendFileSync(log,end({timestamp:Date.now()-600000})+'\n');
  assert(!scan().length);
  const next=path.join(dir,'saman_frontend_2000.0102.0.log');
  fs.writeFileSync(next,end({},{trace:'foreign'})+'\n');
  assert(!scan().length);
  fs.appendFileSync(next,end());
  assert(!scan().length);
  fs.appendFileSync(next,'\n');
  assert.equal(scan().length,7);
});

test('log truncation cannot replay old evidence',t=>{
  const {log}=temp(t);
  fs.writeFileSync(log,list()+'\n'+end()+'\n');
  const scan=desktop.follow(sid,mid);
  fs.truncateSync(log,0);
  assert.throws(scan);
});

function streamFixture(t){
  const {base,log}=temp(t);
  const exe=path.join(base,'DoubaoLinkRouter','bin','2.41.16','DoubaoLinkRouter.exe');
  const app=path.join(base,'Doubao','Application','app','Doubao.exe');
  for(const file of [app,exe]){
    fs.mkdirSync(path.dirname(file),{recursive:true});
    fs.writeFileSync(file,'fixture');
  }
  const init={type:'system',subtype:'init',session_id:sid};
  const update={type:'stream_event',session_id:sid,message_id:mid};
  const last={type:'result',subtype:'success',session_id:sid,message_id:mid,is_error:false,result:{type:'text',content:'example'}};
  const f={init,update,last,invocations:0,links:0,versions:true,frames:[init,update,last],exit:0};
  t.mock.method(cp,'spawnSync',(file,args,opts)=>{
    assert.equal(opts.windowsHide,true);
    assert.equal(opts.shell,false);
    if(file.endsWith('powershell.exe'))return {status:f.versions?0:1};
    assert.equal(file,exe);
    assert.deepEqual(args,['--single-argument',desktop.link(sid,mid)]);
    f.links++;
    if(f.declined)return {status:1};
    fs.appendFileSync(log,list()+'\n'+end()+'\n');
    return {status:0};
  });
  t.mock.method(cp,'spawn',(file,args,opts)=>{
    assert.equal(opts.shell,false);
    assert.equal(opts.windowsHide,true);
    assert(!args.includes('private task'));
    const proc=Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough()});
    f.invocations++;
    process.nextTick(()=>{
      proc.stdout.end(f.frames.map(x=>typeof x==='string'?x:JSON.stringify(x)).join('\n')+'\n');
      proc.emit('close',f.exit);
    });
    return proc;
  });
  f.invoke=()=>desktop.send(path.join(base,'fixture.exe'),[],{SystemRoot:base},'private task',
    ()=>{},raw=>({answer:f.answer??'example',sessionId:f.confirmedId??JSON.parse(raw).session_id}));
  return f;
}

test('an exact CLI and render match proves a final display event, never native ownership',async t=>{
  const f=streamFixture(t);
  f.frames=[f.init,f.update,f.update,f.last];
  const result=await f.invoke();
  assert.equal(f.links,1);
  assert.equal(f.invocations,1);
  assert.equal(result.nativeDesktopOwned,false);
  assert.equal(result.desktopView.linkAccepted,true);
  assert.equal(result.desktopView.conversationRendered,true);
  assert.equal(result.desktopView.finalMessageMatched,true);
  assert(!JSON.stringify(result).includes('private task'));
  f.frames=[f.init,f.update,{...f.update,message_id:'234'},f.last];
  assert.equal((await f.invoke()).desktopView.finalMessageMatched,false);
  f.frames=[f.init,f.last];
  f.answer='different';
  assert.equal((await f.invoke()).desktopView.finalMessageMatched,false);
  f.declined=true;
  const unconfirmed=await f.invoke();
  assert.equal(unconfirmed.desktopView.linkAccepted,false);
  assert.equal(unconfirmed.desktopView.finalMessageMatched,false);
});

test('a failed handler check prevents dispatch and malformed streams never produce a verified result',async t=>{
  const f=streamFixture(t);
  f.versions=false;
  await assert.rejects(f.invoke());
  assert.equal(f.invocations,0);
  f.versions=true;
  for(const frames of [
    [], [f.init],[f.update,f.last], [f.init,'bad json',f.last],
    [f.init,{...f.last,session_id:mid}],[f.init,{...f.last,message_id:'0'}],
    [f.init,{...f.update,success:false},f.last],[f.init,{...f.update,permission_denials:[{}]},f.last],
    [f.init,{...f.update,permissionDenials:{}},f.last],[f.init,f.last,f.last],
  ]){
    f.frames=frames;
    await assert.rejects(f.invoke());
  }
  f.frames=[f.init,f.last];f.exit=1;
  await assert.rejects(f.invoke());
  f.exit=0;f.confirmedId=mid;
  await assert.rejects(f.invoke());
});
