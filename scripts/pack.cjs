'use strict';
const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process');
const {isDeepStrictEqual}=require('node:util');
const {audit,staged}=require('./privacy.cjs');
// Assemble the single-install CLI from explicit, audited sources. No OpenAgents
// engine, SDK, GUI, user profile or bootstrap download belongs in this package.
const connectorFiles=['connect','workspace','consumer','group','native-room','codex-chat','host-path'];
const drivers={doubao:'doubao',codearts:'coding-agents','trae-cn':'coding-agents',qwenwork:'office-agents',astudio:'office-agents'};
const independent=[...Object.keys(drivers),'openagents'];
const packages=['cli','workbuddy','raccoon',...independent];
function standalone(root,name,stage){
  if(!independent.includes(name))throw Error('Unknown connector');
  const source=path.join(root,'packages','cli');
  const {version,engines,license,repository,homepage,bugs,publishConfig}=JSON.parse(fs.readFileSync(path.join(source,'package.json')));
  const bin='cross-agent-'+name;
  const files=['index.cjs','README.md','LICENSE'];
  fs.mkdirSync(stage,{recursive:true});
  const copy=(base,file)=>fs.copyFileSync(path.join(base,file),path.join(stage,file),fs.constants.COPYFILE_EXCL);
  copy(source,'LICENSE');
  const pkg={name:'@cross-agent/'+name,version,main:'index.cjs',bin:{[bin]:'index.cjs'},files,engines,license,repository,homepage,bugs,publishConfig};
  if(name==='openagents'){
    const base=path.join(root,'integrations','openagents');
    pkg.repository.directory='integrations/openagents';
    for(const id of connectorFiles)files.push(id+'.cjs');
    for(const f of files)if(f!=='LICENSE')copy(base,f);
    pkg.peerDependencies={'@cross-agent/cli':version};
    pkg.peerDependenciesMeta={'@cross-agent/cli':{optional:true}};
  }else{
    const file=drivers[name]+'.cjs';
    files.push(file,'standalone.cjs');
    copy(root+'/scripts','standalone.cjs');
    copy(source,file);
    const extras=name==='codearts'?['codearts-tui.cjs','codearts-tui.py']:name==='doubao'?['doubao-desktop.cjs']:[];
    if(drivers[name]!=='office-agents')extras.push('dispatch.cjs');
    for(const extra of extras){
      files.push(extra);
      copy(source,extra);
    }
    const call=name==='doubao'?'driver.run':"(action,input,live)=>driver.run(action,'"+name+"',input,live)";
    fs.writeFileSync(path.join(stage,'index.cjs'),`#!/usr/bin/env node
'use strict';
const driver=require('./${file}');
const entry=require('./standalone.cjs')('${name}',${call}${name==='codearts'?",require('./codearts-tui.cjs').run":''});
module.exports={run:entry.run};
if(require.main===module)try{entry.main(process.argv.slice(2))}catch(e){console.error(e.message);process.exitCode=1}
`,{flag:'wx'});
    fs.writeFileSync(path.join(stage,'README.md'),`# ${pkg.name}

Run \`${bin} doctor\` for local compatibility, then \`${bin} models\` to check the catalog. A successful executable check does not establish login, model access or desktop history. No app, desktop automation, account or workspace is bundled.

${name==='codearts'?'For an already trusted folder and a signed-in TUI, install Python and pywinpty 3.1.2, then use models --tui with JSON {cwd} on stdin. Check the exact model with probe --tui and {cwd,model}. Use send --tui --cli-only --live with {cwd,model,requestId,task} only after approval. Do not send secrets.': ['doubao','trae-cn'].includes(name)?'For explicitly approved CLI-only work, pipe one JSON object with requestId (UUID), task, exact model and absolute cwd to '+bin+' send --cli-only --live. Never retry an uncertain result.':'This connector supports diagnostics only. Task submission is disabled.'}
${name==='doubao'?'With the matching signed desktop app, add --desktop-view to open the CLI reply in the desktop. This can bring it to the foreground. The adapter checks fresh desktop log events for the returned message; CLI ownership is unchanged.':''}
`,{flag:'wx'});
  }
  fs.writeFileSync(path.join(stage,'package.json'),JSON.stringify(pkg,null,2)+'\n',{flag:'wx'});
}
function assemble(root,stage){
  function copyPackage(product,destination){
    const from=path.resolve(root,'packages',product);
    const pkg=JSON.parse(fs.readFileSync(path.join(from,'package.json')));
    for(const file of ['package.json',...pkg.files]){
      if(!/^(workbuddy-extension\/)?[a-zA-Z0-9._-]+$/.test(file)||file.includes('..'))throw Error('Unexpected package source');
      const target=path.join(destination,file);
      fs.mkdirSync(path.dirname(target),{recursive:true});
      // Ship the shared implementations inside each independently installable package.
      const source=['environment.cjs','selection.cjs'].includes(file)?path.join(root,'packages','shared'):from;
      fs.copyFileSync(path.join(source,file),target,fs.constants.COPYFILE_EXCL);
    }
    return pkg;
  }
  const pkg=copyPackage('cli',stage);
  for(const name of ['workbuddy','raccoon']){
    const adapter=copyPackage(name,path.join(stage,'adapters',name));
    if(adapter.version!==pkg.version)throw Error('Adapter version mismatch');
  }
  fs.mkdirSync(path.join(stage,'openagents'));
  for(const id of ['index',...connectorFiles])fs.copyFileSync(path.resolve(root,'integrations/openagents',id+'.cjs'),path.join(stage,'openagents',id+'.cjs'));
  pkg.files.push('adapters','openagents');
  fs.writeFileSync(path.join(stage,'package.json'),JSON.stringify(pkg,null,2)+'\n');
}
function pack(root){
  const tmp=fs.mkdtempDisposableSync(path.join(require('node:os').tmpdir(),'cross-agent-pack-'));
  try{
    const stage=path.join(tmp.path,'cli');
    assemble(root,stage);
    for(const name of independent)standalone(root,name,path.join(tmp.path,name));
    packStages(stage);
  }finally{tmp.remove()}
}
// Even with package.files, pnpm automatically includes README.* and LICENSE.*.
// Pack native adapters from the same clean, explicit copies as the bundled CLI.
function stagePath(stage,name){
  if(!packages.includes(name))throw Error('Unknown package');
  if(name==='cli')return stage;
  return independent.includes(name)?path.join(path.dirname(stage),name):path.join(stage,'adapters',name);
}
function verifyArchive(cwd,names,read){
  const expected=new Set();
  for(const entry of fs.readdirSync(cwd,{recursive:true})){
    const stat=fs.lstatSync(path.join(cwd,entry));
    if(stat.isDirectory())continue;
    if(!stat.isFile())throw Error('Invalid package source');
    expected.add('package/'+entry.split(path.sep).join('/'));
  }
  for(const entry of names){
    if(!entry.startsWith('package/')||entry.includes('..')||entry.includes('.test.'))throw Error('Unexpected tar path: '+entry);
    if(entry.endsWith('/'))continue;
    if(!expected.delete(entry))throw Error('Unexpected or duplicate package entry: '+entry);
    const data=read(entry);
    audit(entry,data);
    const source=fs.readFileSync(path.join(cwd,entry.slice(8)));
    const matches=entry==='package/package.json'
      ? isDeepStrictEqual(JSON.parse(data),JSON.parse(source)) : data.equals(source);
    if(!matches)throw Error('Package content mismatch: '+entry);
  }
  if(expected.size)throw Error('Missing package entry: '+expected.values().next().value);
}
function packStages(stage){
  const out=path.resolve(process.env.CROSS_AGENT_PACK_DIR||'dist');
  fs.mkdirSync(out,{recursive:true});
  const pnpm=process.env.npm_execpath||'pnpm';
  for(const name of packages){
    const cwd=stagePath(stage,name);
    const args=['pack','--pack-destination',out];
    if(/\.[cm]?js$/.test(pnpm))args.unshift(pnpm);
    cp.execFileSync(args[0]===pnpm?process.execPath:pnpm,args,{cwd,stdio:'inherit'});
    const version=require(path.join(cwd,'package.json')).version;
    const file=path.join(out,'cross-agent-'+name+'-'+version+'.tgz');
    const tar=(...argv)=>cp.execFileSync('tar',argv,{maxBuffer:16*1024*1024});
    const names=tar('-tzf',file).toString().trim().split(/\r?\n/);
    if(!names.includes('package/index.cjs'))throw Error('Missing package entry');
    if(require(path.join(cwd,'package.json')).name!=='@cross-agent/'+name)throw Error('Package identity mismatch');
    verifyArchive(cwd,names,entry=>tar('-xOzf',file,entry));
    console.log('Checked '+path.basename(file)+' ('+names.length+' entries)');
  }

}
if(require.main===module){staged();pack(process.cwd())}
module.exports={pack,assemble,standalone,packages,stagePath,verifyArchive};
