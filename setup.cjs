#!/usr/bin/env node
'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const wb=require('./packages/workbuddy/provision.cjs');
const adapters=['workbuddy','raccoon'];
const hash=p=>crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const marker='.owned.json';
function stat(p){
  const x=fs.lstatSync(p,{throwIfNoEntry:false});
  if(x?.isSymbolicLink())throw Error('Symlink or junction refused: '+p);
  return x;
}
function sourceFiles(dir){
  const spec=JSON.parse(fs.readFileSync(path.join(dir,'package.json'),'utf8'));
  const list=[...spec.files,'package.json'].map(file=>{
    if(!/^(workbuddy-extension\/)?[a-zA-Z0-9._-]+$/.test(file)||file.includes('..')||file===marker)
      throw Error('Invalid package entry');
    const normalized=path.normalize(file);
    if(!stat(path.dirname(path.join(dir,normalized)))?.isDirectory()||!stat(path.join(dir,normalized))?.isFile())
      throw Error('Missing file '+file);
    return normalized;
  });
  if(new Set(list).size!==list.length)throw Error('Duplicate package entry');
  return list.sort();
}
function checkInstall(dest,src){
  if(!stat(dest))return false;
  const record=path.join(dest,marker);
  if(!stat(record)?.isFile())throw Error('Unmanaged destination '+dest);
  const found=JSON.parse(fs.readFileSync(record));
  const names=sourceFiles(src);
  if(found.owner!=='cross-agent/1'||JSON.stringify(names)!==JSON.stringify(Object.keys(found.files)))throw Error('Unknown installation layout');
  for(const name of names){
    const file=path.join(dest,name);
    if(!stat(file)?.isFile()||hash(file)!==found.files[name]||hash(path.join(src,name))!==found.files[name])
      throw Error('File modified or version mismatch: '+name);
  }
  const known=new Set([marker,...names,...names.map(n=>path.dirname(n))]);
  for(const item of fs.readdirSync(dest,{recursive:true})){
    if(!known.has(item))throw Error('Foreign installation file: '+item);
    stat(path.join(dest,item));
  }
  return true;
}
function put(dest,src,chatOwner){
  fs.mkdirSync(dest);
  const files={},created=[];
  try{
    for(const name of sourceFiles(src)){
      const out=path.join(dest,name);
      fs.mkdirSync(path.dirname(out),{recursive:true});
      fs.copyFileSync(path.join(src,name),out,fs.constants.COPYFILE_EXCL);
      created.push(out);files[name]=hash(out);
    }
    fs.writeFileSync(path.join(dest,marker),JSON.stringify({owner:'cross-agent/1',instance:crypto.randomUUID(),chatOwner,files}),{flag:'wx'});
  }catch(e){
    for(const file of created.reverse())fs.unlinkSync(file);
    for(const p of [path.join(dest,'workbuddy-extension'),dest])empty(p);
    throw e;
  }
}
function empty(p){if(stat(p)?.isDirectory()&&!fs.readdirSync(p).length)fs.rmdirSync(p)}
function remove(dest,src){
  if(!checkInstall(dest,src))return;
  for(const name of [...sourceFiles(src),marker])fs.unlinkSync(path.join(dest,name));
  empty(path.join(dest,'workbuddy-extension'));empty(dest);
}
function manage(action,target,profile=os.homedir(),chatOwner){
  if(!['install','uninstall','status'].includes(action)||![...adapters,'all'].includes(target))
    throw Error('Usage: node setup.cjs install|uninstall|status workbuddy|raccoon|all');
  const names=target==='all'?adapters:[target];
  let root=profile;
  for(const part of ['AppData','Local','Cross-Agent','oss','packages']){root=path.join(root,part);stat(root)}
  const src=name=>path.join(__dirname,'packages',name);
  const dest=name=>path.join(root,name);
  const existing=Object.fromEntries(['cli',...adapters].map(n=>[n,stat(dest(n))!==undefined]));
  const report={action,selected:names,changed:[],cli:path.join(dest('cli'),'index.cjs')};
  if(action==='status')return {...report,existing};
  for(const n of ['cli',...names])checkInstall(dest(n),src(n));
  if(names.includes('workbuddy')){
    if(action==='install'&&!existing.workbuddy&&wb.inspect(profile).installed)
      throw Error('WorkBuddy was installed independently. Preserve that installation.');
    if(action==='uninstall'&&existing.workbuddy)wb.removalPlan(profile);
  }
  if(action==='install'){
    fs.mkdirSync(root,{recursive:true});
    try{
      for(const n of ['cli',...names]){
        if(existing[n])continue;
        put(dest(n),src(n),chatOwner);report.changed.push(n);
      }
      if(names.includes('workbuddy'))report.extension=wb.install(profile);
    }catch(e){
      for(const n of report.changed.reverse())remove(dest(n),src(n));
      throw e;
    }
  }else{
    if(names.includes('workbuddy')&&existing.workbuddy)report.extension=wb.uninstall(profile);
    for(const n of names){
      if(existing[n]){remove(dest(n),src(n));report.changed.push(n)}
    }
    if(!adapters.some(n=>stat(dest(n)))&&existing.cli){remove(dest('cli'),src('cli'));report.changed.push('cli')}
    empty(root);empty(path.dirname(root));
  }
  if(action==='install')report.next=names.map(agent=>['node',report.cli,'configure',agent]);
  return report;
}
function identity(profile,name,chatOwner){
  if(!['cli',...adapters].includes(name))throw Error('Invalid product');
  const report=manage('status','all',profile);
  const dir=path.join(path.dirname(path.dirname(report.cli)),name);
  if(!checkInstall(dir,path.join(__dirname,'packages',name)))return null;
  const file=path.join(dir,marker);
  if(chatOwner&&JSON.parse(fs.readFileSync(file)).chatOwner!==chatOwner)throw Error('Adapter ownership changed. Preserved: '+name);
  const id=hash(file);
  if(name!=='workbuddy')return id;
  if(!wb.inspect(profile).installed)throw Error('WorkBuddy extension missing.');
  return id+':'+hash(path.join(wb.locations(profile).ext,'.cross-agent-owner.json'));
}
if(require.main===module&&process.argv[2]==='chat'){
  require('./integrations/openagents/chat-setup.cjs').main(process.argv.slice(3))
    .then(r=>console.log(JSON.stringify(r,null,2))).catch(e=>{console.error(e.message);process.exitCode=1});
}else if(require.main===module){
  try{
    const [action,target='all']=process.argv.slice(2);
    if(process.platform!=='win32'&&action!=='status')throw Error('Windows only');
    console.log(JSON.stringify(manage(action,target),null,2));
  }catch(e){console.error(e.message);process.exitCode=1}
}
module.exports={manage,identity};
