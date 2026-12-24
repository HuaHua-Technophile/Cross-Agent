'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {spawnSync}=require('node:child_process');
const {manage}=require('../setup.cjs');
const wb=require('../packages/workbuddy/provision.cjs');
function fixture(t){
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'cross-agent-test-'));
  t.after(()=>fs.rmSync(home,{recursive:true,force:true}));
  return {home,...wb.locations(home),act:(action,what='all')=>manage(action,what,home)};
}
test('Install twice, verify signing pair, remove one adapter, preserve native history',t=>{
  const {home,act,ext,data}=fixture(t);
  const original=path.join(home,'.workbuddy','workbuddy.db');
  fs.mkdirSync(path.dirname(original),{recursive:true});fs.writeFileSync(original,'user history');
  const first=act('install');
  assert.deepEqual(first.changed,['cli','workbuddy','raccoon']);
  const key=fs.readFileSync(path.join(ext,'public.pem'),'utf8');
  assert.deepEqual(act('install').changed,[]);
  assert.equal(fs.readFileSync(path.join(ext,'public.pem'),'utf8'),key);
  assert.equal(wb.inspect(home).installed,true);
  const child=spawnSync(process.execPath,[first.cli,'--help'],{encoding:'utf8'});
  assert.equal(child.status,0);assert.match(child.stdout,/cross-agent/);
  act('uninstall','workbuddy');
  assert.ok(!fs.existsSync(ext)&&!fs.existsSync(data)&&fs.existsSync(first.cli));
  assert.deepEqual(act('status').existing,{cli:true,raccoon:true,workbuddy:false});
  act('uninstall');
  assert.ok(!fs.existsSync(first.cli));
  assert.deepEqual(act('uninstall').changed,[]);
  assert.equal(fs.readFileSync(original,'utf8'),'user history');
});
test('Existing desktop extension is never adopted or overwritten',t=>{
  const {act,ext}=fixture(t);
  fs.mkdirSync(ext,{recursive:true});
  const original=path.join(ext,'extension.json');fs.writeFileSync(original,'foreign');
  assert.throws(()=>act('install'),/Unmanaged/);
  act('uninstall');
  assert.equal(fs.readFileSync(original,'utf8'),'foreign');
  assert.equal(act('status').existing.cli,false);
});
test('Modified or unknown files stop uninstall before changes',t=>{
  const {act,ext,data}=fixture(t);const {cli}=act('install');
  const extra=path.join(data,'inbox','keep');fs.writeFileSync(extra,'important');
  assert.throws(()=>act('uninstall'),/unknown/i);fs.unlinkSync(extra);
  fs.appendFileSync(path.join(ext,'service.cjs'),'modified');
  assert.throws(()=>act('uninstall'),/Modified/);
  assert.ok(fs.existsSync(cli)&&fs.existsSync(path.join(data,'private.pem')));
});
test('Independent adapter install does not change the other adapter',t=>{
  const {act,ext}=fixture(t);
  act('install','raccoon');
  assert.ok(!fs.existsSync(ext));
  act('install','workbuddy');act('uninstall','raccoon');
  assert.ok(fs.existsSync(ext));act('uninstall','workbuddy');
});
test('Refuse junction in managed tree',t=>{
  const {home,act}=fixture(t);
  fs.symlinkSync(home,path.join(home,'AppData'),process.platform==='win32'?'junction':'dir');
  assert.throws(()=>act('install'),/junction/);
});
test('Isolated installation can hand a signed task to the simulated extension and uninstall cleanly',t=>{
  const {act,home,ext,data}=fixture(t);
  const {cli}=act('install','workbuddy');
  const script=String.raw`
    const path=require('node:path'),os=require('node:os'),assert=require('node:assert/strict');
    const {spawn}=require('node:child_process');
    const crypto=require('node:crypto');
    const [base,ext,home]=process.argv.slice(1);
    assert.equal(os.homedir(),home);
    const req={op:'send',requestId:crypto.randomUUID().replaceAll('-',''),sid:crypto.randomUUID(),
      model:'deepseek-v4.1-flash',cwd:'X:\\fixture',spaceId:crypto.randomUUID(),task:'offline'};
    let delivered=0;
    const info={id:req.sid,kind:'task',conversationOrigin:'local',transport:'local',state:'idle',space:{cwd:req.cwd,spaceId:req.spaceId}};
    (async()=>{
      const service=await require(path.join(ext,'service.cjs')).activate({models:{list:async()=>({items:[{id:req.model}]})},conversations:{
        get:async()=>({info}),sendPrompt:async(sid,blocks)=>{assert.equal(sid,req.sid);assert.equal(blocks[0].text,req.task);delivered++}
      }});
      const proc=spawn(process.execPath,[path.join(base,'workbuddy-extension-client.cjs')],{windowsHide:true});
      let output='';proc.stdout.on('data',d=>output+=d);
      proc.stdin.end(JSON.stringify(req));
      const code=await new Promise(resolve=>proc.on('close',resolve));
      service.dispose();
      assert.equal(code,0);assert.equal(JSON.parse(output).ok,true);assert.equal(delivered,1);
    })().catch(e=>{console.error(e);process.exit(1)});
  `;
  const child=spawnSync(process.execPath,['-e',script,path.resolve(path.dirname(cli),'../workbuddy'),ext,home],
    {timeout:12000,windowsHide:true,encoding:'utf8',env:{...process.env,USERPROFILE:home,HOME:home}});
  assert.equal(child.status,0,child.stderr);
  assert.equal(fs.readdirSync(path.join(data,'used')).length,1);
  act('uninstall');assert.ok(!fs.existsSync(ext)&&!fs.existsSync(data));
});
