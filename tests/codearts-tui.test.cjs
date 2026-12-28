'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),cp=require('node:child_process');
const {randomUUID}=require('node:crypto');
const {run}=require('../packages/cli/codearts-tui.cjs');
const product=require('../packages/cli/coding-agents.cjs');
const model='huaweicloud-maas/deepseek-v4.1-flash-1017';
const win={skip:process.platform!=='win32'};
function fixture(t){
  const dir=fs.mkdtempDisposableSync(path.join(os.tmpdir(),'ca-huawei-'));
  t.after(()=>dir.remove());
  const cwd=fs.realpathSync.native(dir.path);
  t.mock.method(os,'homedir',()=>cwd);
  t.mock.method(product,'run',(action,id)=>{
    assert.equal(action,'doctor');assert.equal(id,'codearts');return {compatible:true,version:'26.12.7'};
  });
  const f={q:{model,cwd,requestId:randomUUID(),task:'fixture text'},runs:0};
  t.mock.method(cp,'spawnSync',(exe,args,options)=>{
    assert.equal(options.shell,false);assert.equal(options.windowsHide,true);
    assert(!args.join(' ').includes(f.q.task));
    assert(!Object.keys(options.env).some(k=>/TOKEN|PASS|CODEARTS|HOST_WORKSPACE|API_KEY|AUTH/.test(k)));
    const q=JSON.parse(options.input);
    assert.equal(q.cwd,cwd);
    let row;
    if(q.action==='models'){
      row={ptyReady:true,workspaceTrusted:true,items:[{id:model,available:false}],...f.check};
    }else{
      assert.equal(q.action,'send');assert.equal(q.live,true);assert.equal(q.task,f.q.task);assert.equal(q.model,model);
      f.runs++;
      row={model,sessionId:'ses_123',runId:'msg_456',answer:'OK',...f.reply};
    }
    return {status:0,stdout:JSON.stringify(row)};
  });
  return f;
}
test('CodeArts TUI requires a trusted directory, explicit consent, exact model and one line',win,t=>{
  const f=fixture(t);
  assert.throws(()=>run('send',f.q));
  for(const change of [{cwd:'.'},{task:'test\nline'},{task:'\x1b[200~'},{task:'line\u2028new'},{task:'line\u2029new'},{model:'auto'},
    {model:model.toUpperCase()},{requestId:'bad'},{shell:true}]){
    assert.throws(()=>run('send',{...f.q,...change},true));
  }
  for(const check of [{ptyReady:false},{workspaceTrusted:false},{items:[]}]){
    f.check=check;
    assert.throws(()=>run('send',f.q,true));
  }
  assert.equal(f.runs,0);
});
test('CodeArts TUI fails closed on conflicting receipts and strips extra fields',win,t=>{
  const f=fixture(t);
  for(const reply of [{status:'failed'},{success:'false'},{stopReason:'cancelled'},{finish_reason:'error'},
    {isError:true},{error:'private'},{permissionDenials:[1]},{session_id:'wrong'},{requestId:'wrong'},
    {modelCheck:'mismatch'},{desktopVerified:true},{route:'other'},{workspace:'other'},{exitCode:3},
    {sessionId:['ses_123']},{runId:['msg_456']}]){
    f.q.requestId=randomUUID();f.reply=reply;
    assert.throws(()=>run('send',f.q,true),e=>!e.message.includes('private'));
  }
  f.q.requestId=randomUUID();f.reply={api:'private',history:['private']};
  assert(!JSON.stringify(run('send',f.q,true)).includes('private'));
});
test('CodeArts TUI checks new CLI history and never replays a reserved task',win,t=>{
  const f=fixture(t);
  const result=run('send',f.q,true);
  assert.equal(result.modelCheck,'verified');assert.equal(result.sessionEvidence,'tui-history');
  assert.equal(result.desktopVerified,false);assert.equal(result.answer,'OK');
  assert.throws(()=>run('send',f.q,true),/reserved/);
  for(const change of [{sessionId:'bad'},{runId:'bad'},{model:'different'},{answer:'  '},{blocked:'timeout'}]){
    f.q.requestId=randomUUID();f.reply=change;
    assert.throws(()=>run('send',f.q,true));
    assert.throws(()=>run('send',f.q,true),/reserved/);
  }
  assert.equal(f.runs,6);
});
test('CodeArts TUI history requires a unique owner, final state and exact model',()=>{
  const worker=path.resolve(__dirname,'../packages/cli/codearts-tui.py');
  const code=String.raw`
import json, runpy, sqlite3, sys, uuid, os
u=runpy.run_path(sys.argv[1])
label='DeepSeek-V4.1-Flash-1017'
header='Build '+label+' huaweicloud-maas'
assert u['selected'](header,label.lower())
assert u['selected'](header+' Build '+label+' (0.18x) huaweicloud-maas <-',label)
assert not u['selected'](header+' Build '+label+' (0.18x) huaweicloud-maas-other',label)
assert not u['selected'](header+' Build '+label+' (0.18x) other',label)
assert not u['selected'](header+'  Build Other huaweicloud-maas',label)
assert not u['selected'](header+'  build Other huaweicloud-maas',label)
assert not u['selected'](header+'-extra',label)
assert not u['selected'](header+'  Build '+label+' unrelated',label)
assert u['missing_selection']('',label)=='terminal-version-unconfirmed'
assert u['missing_selection']('26.12.7',label)=='build-mode-unconfirmed'
assert u['missing_selection']('26.12.7 Build Other',label)=='model-unconfirmed'
assert u['missing_selection']('26.12.7 '+header,label)=='model-not-stable'
from types import SimpleNamespace
for (alive,failed,screen) in [(False,False,header),(True,True,header),(True,False,'信任此文件夹？'),(True,False,'Trust this folder'),(True,False,'please log in')]:
    try:
        u['check_terminal'](SimpleNamespace(isalive=lambda:alive),SimpleNamespace(is_set=lambda:failed),screen)
        raise AssertionError('blocked terminal accepted')
    except u['Blocked']:
        pass
request=dict(cwd=os.getcwd(),action='send',live=True,task='hello',requestId=str(uuid.uuid4()),model='huaweicloud-maas/'+label.lower())
u['validate'](request)
for bad in [dict(cwd='.'),dict(requestId='no'),dict(model='auto'),dict(live=1),dict(live=False),
            dict(task='hello\u2028there'),dict(task='hello\u2029there'),dict(task='\x1b[200~')]:
    try:
        u['validate']({**request,**bad})
        raise AssertionError('invalid prompt accepted')
    except u['Blocked']:
        pass
db=sqlite3.connect(':memory:')
db.executescript("""
CREATE TABLE session(id TEXT,directory TEXT);
CREATE TABLE message(id TEXT,session_id TEXT,time_created INTEGER,data TEXT);
CREATE TABLE part(id TEXT,session_id TEXT,message_id TEXT,data TEXT);
INSERT INTO session VALUES('ses_1','folder');
INSERT INTO message VALUES('user','ses_1',1,'{"role":"user"}');
INSERT INTO part VALUES('prompt','ses_1','user','{"type":"text","text":"marker input"}');
INSERT INTO part VALUES('meta','ses_1','user','{"type":"text","text":"vendor metadata","synthetic":true}');
INSERT INTO part VALUES('meta2','ses_1','msg_1','{"type":"text","text":"extra metadata","synthetic":true}');
INSERT INTO part VALUES('hidden','ses_1','msg_1','{"type":"reasoning","text":"hidden"}');
INSERT INTO part VALUES('answer','ses_1','msg_1','{"type":"text","text":"result"}');
""")
model='huaweicloud-maas/deepseek-v4.1-flash-1017'
read=lambda:u['read_turn'](db,'folder',1,'marker','marker input',model)
assert read() is None
good=dict(role='assistant',parentID='user',providerID=model.split('/')[0],modelID=model.split('/')[1],finish='stop')
for changes in [dict(modelID='wrong'),dict(error={'type':'failed'}),dict(finish='aborted'),
                dict(cancelled=True),dict(status='failed'),dict(success=False),dict(exitCode=7),
                dict(stopReason='cancelled'),dict(permission_denials=[{}]),{}]:
    db.execute('DELETE FROM message WHERE id=?',('msg_1',))
    db.execute('INSERT INTO message VALUES(?,?,?,?)',('msg_1','ses_1',2,json.dumps({**good,**changes})))
    try:
        row=read()
        assert not changes and row['answer']=='result'
    except u['Blocked']:
        assert changes
db.commit()
assert read()['answer']=='result' and not db.in_transaction
db.execute("INSERT INTO part VALUES('tool','ses_1','msg_1',?)",(json.dumps(dict(type='tool',state=dict(status='running'))),))
try:
    read()
    raise AssertionError('unfinished tool accepted')
except u['Blocked']:
    pass
db.execute("UPDATE part SET data=? WHERE id='tool'",(json.dumps(dict(type='tool',state=dict(status='completed'))),))
assert read()['answer']=='result'
db.execute("INSERT INTO message VALUES('msg_0','ses_1',1,?)",(json.dumps({**good,'finish':'tool-calls'}),))
assert read()['answer']=='result'
db.execute("UPDATE message SET data=? WHERE id='msg_0'",(json.dumps({**good,'finish':None}),))
try:
    read()
    raise AssertionError('unfinished predecessor accepted')
except u['Blocked']:
    pass
db.execute("DELETE FROM message WHERE id='msg_0'")
db.execute('INSERT INTO part SELECT * FROM part WHERE id=?',('prompt',))
try:
    read()
    raise AssertionError('duplicated marker was accepted')
except u['Blocked']:
    pass
`;
  const r=cp.spawnSync('python',['-I','-B','-c',code,worker],{encoding:'utf8',windowsHide:true,timeout:10000});
  assert.equal(r.status,0,r.stderr);
});
