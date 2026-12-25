'use strict';
// Explicit, non-billable integration test. Builds the real upstream engine in a
// disposable Windows profile. Only the inference providers are test doubles.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {execFileSync}=require('node:child_process');
const {setTimeout:wait}=require('node:timers/promises');
const {randomBytes,randomUUID}=require('node:crypto');
const assert=require('node:assert/strict');
const setup=require('../integrations/openagents/chat-setup.cjs');

async function main(){
  const [flag,archive,...extra]=process.argv.slice(2);
  if(flag!=='--build'||extra.length||archive&&!path.isAbsolute(archive))throw Error('Use --build [absolute archive path]');
  const tmp=fs.mkdtempDisposableSync(path.join(os.tmpdir(),'ca-群聊 smoke-'));
  try { await exercise(tmp.path,archive) } finally { tmp.remove() }
}
async function exercise(profile,archive){
  const p=setup.layout(profile);
  const options={profile,closed(){},builder(dest){
    execFileSync('pwsh.exe',['-NoProfile','-NonInteractive','-File',
      path.resolve(__dirname,'../integrations/openagents/bootstrap/build.ps1'),'-Destination',dest,
      '-PrivatePython',...(archive?['-Archive',archive]:[])],{stdio:'inherit'});
  }};
  const agents=['workbuddy','raccoon','codex'];
  console.log('Installing in disposable Windows profile');
  assert.ok(setup.install(agents,options).changed);
  assert.ok(!setup.install(agents,options).changed);
  const host=require(path.join(p.app,'chat-host.cjs'));
  const settings=host.validate({version:1,agents,limit:3,live:true,
    port:20000+randomBytes(2).readUInt16LE()%24000,codex:{model:'fixture',effort:'low'}});
  host.write(p.settings,settings);
  const calls=[];
  const fake=async agent=>{
    calls.push(agent);
    const target={workbuddy:'raccoon',raccoon:'codex',codex:'STOP'}[agent];
    return {model:'fixture',answer:'hello\nNEXT:'+target,runId:randomUUID(),sessionId:randomUUID()};
  };
  const fixture={desktop:{check:async()=>true,run:fake},codex:{check:async()=>({compatible:true}),run:()=>fake('codex')}};
  const url='http://127.0.0.1:'+settings.port;
  async function start(){
    const run=host.serve(p,settings,fixture);
    try{
      for(let i=0;i<160;i++){
        if(setup.live(p)?.status==='online')return {run};
        if(fs.existsSync(p.failure))break;
        await wait(250);
      }
      throw Error('Isolated service failed to start');
    }catch(err){await setup.stop(p);await run;throw err}
  }
  const {run}=await start();
  const {workspaceId:w,token}=host.read(p.profile);
  const {WorkspaceClient}=require(path.join(p.app,'engine/connector/src/workspace-client.js'));
  const client=new WorkspaceClient(url);
  const id='operator@local.invalid';
  try{
    assert.equal((await client.getAgents(w,token)).filter(x=>x.status==='online').length,3);
    const html=await (await fetch(url)).text();
    assert.ok(html.includes(url)&&!html.includes(token));
    for(const n of agents)assert.equal((await fetch(url+'/cross-agent/icons/'+n+'.svg')).status,200);
    assert.equal((await fetch(url,{headers:{origin:'https://example.invalid'}})).status,403);
    const nonce=randomBytes(24).toString('hex');
    fs.writeFileSync(path.join(p.data,'launch-'+nonce),String(Math.floor(Date.now()/1000)+45));
    const route=url+'/cross-agent/open/'+nonce;
    const page=await fetch(route);
    assert.equal(page.status,200);
    assert.ok((await page.text()).includes('sessionStorage'));
    assert.equal((await fetch(route)).status,410);
    const post=(type,target,payload)=>client.sendEvent(w,{type,target,source:'human:'+id,payload,visibility:'channel'},token);
    const created=await post('network.channel.create','core',{title:'smoke',sender_id:id,visibility:'private',participants:agents});
    const channel=created.metadata.channel_name;
    await post('workspace.message.posted','channel/'+channel,{content:'@workbuddy 自主讨论：测试',sender_type:'human',sender_id:id,sender_email:id});
    for(let i=0;i<40;i++){
      const rows=await client.getChannelEvents(w,channel,token,{sort:'asc'});
      if(rows.length===4){
        assert.deepEqual(rows.slice(1).map(e=>e.source),agents.map(n=>'openagents:'+n));
        assert.deepEqual(rows.at(-1).metadata.target_agents,['__no_response__']);
        break;
      }
      await wait(500);
    }
    assert.deepEqual(calls,agents);
    assert.equal((await client.getChannelEvents(w,channel,token)).length,4);
    console.log('Passed registration, icons, local-only access, single-use login and native handoffs');
  }finally{await setup.stop(p);await run}
  fs.unlinkSync(p.stop);
  const again=await start();
  try{
    assert.equal(host.read(p.profile).workspaceId,w);
    await wait(2300);
    assert.equal(calls.length,3);
  }finally{await setup.stop(p);await again.run}
  assert.ok((await setup.uninstall(options)).changed);
  assert.ok(!fs.existsSync(p.app)&&!fs.existsSync(p.cli));
  assert.ok(fs.existsSync(path.join(p.data,'workspace.sqlite3')));
  assert.equal(host.read(p.profile).workspaceId,w);
  assert.equal((await setup.uninstall(options)).changed,false);
  console.log('Passed restart, no replay, uninstall, workspace retention and second uninstall');
}
main().catch(e=>{console.error(e.name,e.code||'',e.stack.split('\n').filter(l=>l.includes('chat-smoke.cjs:')).slice(0,2));process.exitCode=1});
