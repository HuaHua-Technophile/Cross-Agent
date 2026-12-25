'use strict';
const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process');
const {audit,staged}=require('./privacy.cjs');
// Assemble the single-install CLI from explicit, audited sources. No OpenAgents
// engine, SDK, GUI, user profile or bootstrap download belongs in this package.
const connectorFiles=['connect','workspace','consumer','group','native-room','codex-chat'];
function assemble(root,stage){
  function copyPackage(product,destination){
    const from=path.resolve(root,'packages',product);
    const pkg=JSON.parse(fs.readFileSync(path.join(from,'package.json')));
    for(const file of ['package.json',...pkg.files]){
      if(!/^(workbuddy-extension\/)?[a-zA-Z0-9._-]+$/.test(file)||file.includes('..'))throw Error('Unexpected package source');
      const target=path.join(destination,file);
      fs.mkdirSync(path.dirname(target),{recursive:true});
      fs.copyFileSync(path.join(from,file),target,fs.constants.COPYFILE_EXCL);
    }
    return pkg;
  }
  const pkg=copyPackage('cli',stage);
  for(const name of ['workbuddy','raccoon']){
    const adapter=copyPackage(name,path.join(stage,'adapters',name));
    if(adapter.version!==pkg.version)throw Error('Adapter version mismatch');
  }
  fs.mkdirSync(path.join(stage,'openagents'));
  for(const id of connectorFiles)fs.copyFileSync(path.resolve(root,'integrations/openagents',id+'.cjs'),path.join(stage,'openagents',id+'.cjs'));
  pkg.files.push('adapters','openagents');
  fs.writeFileSync(path.join(stage,'package.json'),JSON.stringify(pkg,null,2)+'\n');
}
function pack(root){
  const tmp=fs.mkdtempDisposableSync(path.join(require('node:os').tmpdir(),'cross-agent-pack-'));
  try{assemble(root,tmp.path);packStages(root,tmp.path)}finally{tmp.remove()}
}
function packStages(root,stage){
  const out=path.resolve(process.env.CROSS_AGENT_PACK_DIR||'dist');
  fs.mkdirSync(out,{recursive:true});
  const pnpm=process.env.npm_execpath||'pnpm';
  for(const name of ['cli','workbuddy','raccoon']){
    const cwd=name==='cli'?stage:path.resolve(root,'packages',name);
    const args=['pack','--pack-destination',out];
    if(/\.[cm]?js$/.test(pnpm))args.unshift(pnpm);
    cp.execFileSync(args[0]===pnpm?process.execPath:pnpm,args,{cwd,stdio:'inherit'});
    const version=require(path.join(cwd,'package.json')).version;
    const file=path.join(out,'cross-agent-'+name+'-'+version+'.tgz');
    const tar=(...argv)=>cp.execFileSync('tar',argv,{maxBuffer:16*1024*1024});
    const names=tar('-tzf',file).toString().trim().split(/\r?\n/);
    if(!names.includes('package/index.cjs'))throw Error('Missing package entry');
    const manifest=JSON.parse(tar('-xOzf',file,'package/package.json'));
    if(manifest.name!=='@cross-agent/'+name||manifest.version!==version)throw Error('Package identity mismatch');
    for(const entry of names){
      if(!entry.startsWith('package/')||entry.includes('..')||entry.includes('.test.'))throw Error('Unexpected tar path: '+entry);
      if(entry.endsWith('/'))continue;
      const data=tar('-xOzf',file,entry);
      audit(entry,data);
      if(entry!=='package/package.json'&&!data.equals(fs.readFileSync(path.join(cwd,entry.slice(8)))))
        throw Error('Package content mismatch: '+entry);
    }
    if(name==='cli'){
      for(const entry of fs.readdirSync(stage,{recursive:true})){
        if(fs.statSync(path.join(stage,entry)).isFile()&&!names.includes('package/'+entry.split(path.sep).join('/')))
          throw Error('Missing bundled CLI entry: '+entry);
      }
    }
    console.log('Checked '+path.basename(file)+' ('+names.length+' entries)');
  }

}
if(require.main===module){staged();pack(process.cwd())}
module.exports={pack,assemble};
