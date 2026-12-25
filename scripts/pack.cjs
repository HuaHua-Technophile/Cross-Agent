'use strict';
const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process');
const {audit,staged}=require('./privacy.cjs');
function pack(root){
  const out=path.resolve(process.env.CROSS_AGENT_PACK_DIR||'dist');
  fs.mkdirSync(out,{recursive:true});
  const pnpm=process.env.npm_execpath||'pnpm';
  for(const name of ['cli','workbuddy','raccoon']){
    const cwd=path.resolve(root,'packages',name);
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
    console.log('Checked '+path.basename(file)+' ('+names.length+' entries)');
  }

}
if(require.main===module){staged();pack(process.cwd())}
module.exports={pack};
