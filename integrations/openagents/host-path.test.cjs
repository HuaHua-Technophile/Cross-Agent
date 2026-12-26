'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'), path=require('node:path'), os=require('node:os');
const {randomUUID}=require('node:crypto');
const {spawn}=require('node:child_process');
const {createServer}=require('node:http');

test('connector subprocesses keep workspace access but exclude unrelated credentials and Node startup settings',()=>{
  const {environment}=require('./index.cjs');
  for(const auth of ['CROSS_AGENT_OA_TOKEN','CROSS_AGENT_OA_BEARER']){
    const env=environment({HOME:'home',USERPROFILE:'profile',TMPDIR:'tmp',LOCALAPPDATA:'apps',PATH:'bin',
      [auth]:'fixture',CROSS_AGENT_OA_WORKSPACE:'workspace',CROSS_AGENT_OA_URL:'url',
      CROSS_AGENT_OA_MEMBER_BEARER:'private',OPENAI_API_KEY:'private',GITHUB_TOKEN:'private',
      NODE_OPTIONS:'private',NODE_PATH:'private',PYTHONPATH:'private',HTTP_PROXY:'private'});
    assert.equal(env.HOME,'home');
    assert.equal(env.USERPROFILE,'profile');
    assert.equal(env.TMPDIR,'tmp');
    assert.equal(env.LOCALAPPDATA,'apps');
    assert.equal(env[auth],'fixture');
    assert.equal(env.CROSS_AGENT_OA_WORKSPACE,'workspace');
    assert.equal(env.CROSS_AGENT_OA_URL,'url');
    assert.equal(env.PATH,path.dirname(process.execPath)+path.delimiter+'bin');
    assert(!JSON.stringify(env).includes('private'));
  }
});

function setup(t) {
  const tmp=fs.mkdtempDisposableSync(path.join(os.tmpdir(),'ca-openagents-'));
  t.after(()=>tmp.remove());
  const root=fs.realpathSync.native(tmp.path);
  const scope=path.join(root,'node_modules','@cross-agent');
  const dir=path.join(scope,'openagents');
  const cli=path.join(scope,'cli');
  const nested=path.join(dir,'node_modules','@cross-agent','cli');
  function manifest(folder,name='@cross-agent/cli',version='9.8.7'){
    fs.mkdirSync(folder,{recursive:true});
    fs.writeFileSync(path.join(folder,'package.json'),JSON.stringify({name,version}));
  }
  function host(folder){
    manifest(folder);
    for(const name of ['index.cjs','desktop.cjs'])fs.writeFileSync(path.join(folder,name),'throw Error("must not execute")');
  }
  function copy(folder){
    fs.mkdirSync(folder,{recursive:true});
    for (const name of ['index','host-path','workspace','consumer','group','native-room','connect','codex-chat']){
      fs.copyFileSync(path.join(__dirname,name+'.cjs'),path.join(folder,name+'.cjs'));
    }
    return require(path.join(folder,'host-path.cjs')).hostPath;
  }
  manifest(dir,'@cross-agent/openagents');
  return {root,scope,dir,cli,nested,manifest,copy,host,resolve:copy(dir)};
}

test('OpenAgents resolves only exact packages in the source tree, CLI bundle and fixed peer locations',t=>{
  const f=setup(t);
  assert.equal(require('./host-path.cjs').hostPath(),fs.realpathSync.native(path.resolve(__dirname,'../../packages/cli/index.cjs')));
  f.host(f.cli);
  assert.equal(f.resolve(),path.join(f.cli,'index.cjs'));
  const bundled=f.copy(path.join(f.cli,'openagents'));
  assert.equal(bundled(),path.join(f.cli,'index.cjs'));
  f.host(f.nested);
  assert.equal(f.resolve(),path.join(f.nested,'index.cjs'));
  f.manifest(f.nested,'@cross-agent/cli','9.8.6');
  assert.throws(f.resolve,/matching/);
  f.manifest(f.cli,'unrelated');
  assert.throws(bundled,/matching/);
});

test('OpenAgents rejects unrelated parent entries, arbitrary links and mismatched peers',t=>{
  const f=setup(t);
  f.host(f.scope);
  f.host(path.join(f.root,'packages','cli'));
  assert.throws(f.resolve,/matching/);
  const target=path.join(f.root,'other');
  f.host(target);
  fs.symlinkSync(target,f.cli,'junction');
  assert.throws(f.resolve,/matching/);
  fs.unlinkSync(f.cli);
  f.host(f.cli);
  f.manifest(f.cli,'unrelated');
  assert.throws(f.resolve,/matching/);
  f.manifest(f.cli,'@cross-agent/cli','9.8.8');
  assert.throws(f.resolve,/matching/);
});

test('OpenAgents accepts the same-version sibling inside a pnpm virtual store',t=>{
  const f=setup(t);
  const store=path.join(f.root,'node_modules','.pnpm');
  const scope=path.join(store,'@cross-agent+openagents@9.8.7_peer','node_modules','@cross-agent');
  const dir=path.join(scope,'openagents');
  f.manifest(dir,'@cross-agent/openagents');
  const peer=path.join(store,'@cross-agent+cli@9.8.7','node_modules','@cross-agent','cli');
  f.host(peer);
  fs.symlinkSync(peer,path.join(scope,'cli'),'junction');
  assert.equal(f.copy(dir)(),path.join(peer,'index.cjs'));
});

test('OpenAgents accepts local pnpm tarballs only at the verified scope, version and store depth',t=>{
  const f=setup(t);
  const store=path.join(f.root,'node_modules','.pnpm');
  const scope=path.join(store,'@cross-agent+openagents@fil_fixture','node_modules','@cross-agent');
  const dir=path.join(scope,'openagents');
  f.manifest(dir,'@cross-agent/openagents');
  const resolve=f.copy(dir), link=path.join(scope,'cli');
  const file='@cross-agent+cli@file+..+tarballs+cross-agent-cli-9.8.7.tgz';
  for(const [bucket,version,pass] of [
    [file,'9.8.7',true],
    [file,'9.8.6',false],
    ['@other+cli@file+fixture','9.8.7',false],
    [path.join(file,'nested'),'9.8.7',false],
    [path.join('..','other-store',file),'9.8.7',false]
  ]){
    const peer=path.join(store,bucket,'node_modules','@cross-agent','cli');
    f.host(peer);
    f.manifest(peer,'@cross-agent/cli',version);
    fs.symlinkSync(peer,link,'junction');
    if(pass)assert.equal(resolve(),path.join(peer,'index.cjs'));
    else assert.throws(resolve,/matching/);
    fs.unlinkSync(link);
  }
});

test('standalone check and history use only workspace HTTP, never the host CLI',async t=>{
  const f=setup(t);
  const workspaceId=randomUUID(), token=randomUUID(), thread='channel-fixture';
  const calls=[];
  const server=createServer((req,res)=>{
    const pathname=new URL(req.url,'http://localhost').pathname;
    calls.push(pathname);
    const data={
      ['/v1/workspaces/'+workspaceId+'/me']:{tokenAccess:true,effectiveRole:'owner'},
      ['/v1/workspaces/'+workspaceId+'/channels/'+thread]:{workspaceId,name:thread,status:'active'},
      '/v1/profile':{id:workspaceId,status:'active'},
      '/v1/discover':{agents:[],channels:[]},
      '/v1/events':{events:[]}
    }[pathname];
    if(req.method!=='GET'||req.headers['x-workspace-token']!==token||!data)res.writeHead(403);
    res.end(JSON.stringify({code:0,data}));
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>server.close());
  const env={...process.env,CROSS_AGENT_OA_URL:'http://127.0.0.1:'+server.address().port,
    CROSS_AGENT_OA_WORKSPACE:workspaceId,CROSS_AGENT_OA_TOKEN:token,CROSS_AGENT_OA_BEARER:''};
  function run(args,input=''){
    return new Promise((resolve,reject)=>{
      const child=spawn(process.execPath,[path.join(f.dir,'index.cjs'),...args],
        {env,cwd:f.root,timeout:15000,windowsHide:true});
      let out='',error='';
      child.stdout.on('data',chunk=>out+=chunk);
      child.stderr.on('data',chunk=>error+=chunk);
      child.on('error',reject);
      child.on('close',code=>resolve({code,out,error}));
      child.stdin.end(input);
    });
  }
  const check=await run(['check']);
  assert.equal(check.code,0,check.error);
  assert.equal(JSON.parse(check.out).connected,true);
  assert(!check.out.includes(token));
  const history=await run(['workspace'],JSON.stringify({action:'history',thread}));
  assert.equal(history.code,0,history.error);
  assert.deepEqual(JSON.parse(history.out),{workspaceId,thread,messages:[]});
  const before=calls.length;
  for(const action of ['consumer','listen','group']){
    const blocked=await run([action]);
    assert.notEqual(blocked.code,0);
    assert.match(blocked.error,/matching @cross-agent\/cli/);
  }
  assert.equal(calls.length,before);
});
