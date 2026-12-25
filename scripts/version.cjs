'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {execFileSync}=require('node:child_process');
function stableVersion(ref){
  return /^refs\/tags\/v(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/.test(ref||'')?ref.slice(11):null;
}
// Stamp only the isolated build copy. Tag-only releases do not rewrite the branch.
function stamp(dir,version){
  if(stableVersion('refs/tags/v'+version)!==version)throw Error('Use a stable semantic version');
  const read=name=>fs.readFileSync(path.join(dir,name),'utf8');
  const write=(name,value)=>fs.writeFileSync(path.join(dir,name),value);
  const previous=JSON.parse(read('package.json')).version;
  for(const file of ['package.json',...['cli','workbuddy','raccoon'].map(x=>'packages/'+x+'/package.json')]){
    const pkg=JSON.parse(read(file));
    if(pkg.version!==previous)throw Error('Workspace version mismatch: '+file);
    pkg.version=version;
    write(file,JSON.stringify(pkg,null,2)+'\n');
  }
  for(const file of ['README.md','README.en.md','docs/installation.md'])
    write(file,read(file).replaceAll(previous,version));
}
function materialize(version,callback){
  if(!version)return callback(process.cwd(),'HEAD');
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'cross-tag-'));
  try{
    const src=path.join(tmp,'source');
    fs.mkdirSync(src);
    const index=path.join(tmp,'index');
    const git=(...args)=>execFileSync('git',['--work-tree='+src,...args],{encoding:'utf8',env:{...process.env,GIT_INDEX_FILE:index}}).trim();
    git('read-tree','HEAD');
    git('checkout-index','--all','--force');
    stamp(src,version);
    git('add','-u','--',':/');
    return callback(src,git('write-tree'));
  }finally{fs.rmSync(tmp,{recursive:true,force:true})}
}
module.exports={stableVersion,stamp,materialize};
