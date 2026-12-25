#!/usr/bin/env node
'use strict';
// Build committed, reviewed files only. Never reuse release files from dist/.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {execFileSync:exec}=require('node:child_process');
const {createHash}=require('node:crypto');
const {staged}=require('./privacy.cjs');
const git=(...args)=>exec('git',args,{encoding:'utf8'}).trim();
const commit=git('rev-parse','HEAD');
if(git('status','--porcelain','--untracked-files=normal'))throw Error('Build from a clean checkout.');
staged();
const files=git('ls-files','-z').split('\0').filter(Boolean);
const py=fs.mkdtempSync(path.join(os.tmpdir(),'cross-build-'));
try{
  for(const file of files){
    if(/\.(?:cjs|mjs|js)$/.test(file))exec(process.execPath,['--check',file],{stdio:'inherit'});
    if(file.endsWith('.py'))exec('python',['-X','pycache_prefix='+py,'-m','py_compile',file],{stdio:'inherit'});
  }
}finally{fs.rmSync(py,{recursive:true,force:true})}
const {stableVersion,materialize}=require('./version.cjs');
const release=stableVersion(process.env.GITHUB_REF);
const version=release||require('../package.json').version;
if(!/^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/.test(version))throw Error('Unexpected version');
const id=commit.slice(0,12);
const out=path.resolve('dist','ci',id,release?'v'+release:'snapshot');
fs.mkdirSync(out,{recursive:true});
process.env.CROSS_AGENT_PACK_DIR=out;
const archive=release?'Cross-Agent-Windows.zip':'Cross-Agent-'+version+'-'+id+'.zip';
const prefix='Cross-Agent-'+version+'-'+id+'/';
materialize(release,(source,tree)=>{
  require('./pack.cjs').pack(source);
  git('archive','--format=zip','--prefix='+prefix,'--output='+path.join(out,archive),tree);
});
const entries=exec('tar',['-tf',path.join(out,archive)],{encoding:'utf8'}).split(/\r?\n/).filter(x=>x&&!x.endsWith('/'));
const known=new Set(files.map(f=>prefix+f));
if(known.size!==entries.length||entries.some(f=>!known.has(f)))throw Error('ZIP content differs from Git');
const products=[archive,...['cli','workbuddy','raccoon'].map(x=>'cross-agent-'+x+'-'+version+'.tgz')];
const sum=f=>createHash('sha256').update(fs.readFileSync(path.join(out,f))).digest('hex');
fs.writeFileSync(path.join(out,'SHA256SUMS.txt'),products.map(f=>sum(f)+'  '+f).join('\n')+'\n');
fs.writeFileSync(path.join(out,'build.json'),JSON.stringify({commit,version,tag:release?'v'+release:null,products},null,2)+'\n');
if(fs.readdirSync(out).length!==6)throw Error('Unexpected files in build output');
console.log('Verified build '+id+' in '+out);
if(process.env.GITHUB_OUTPUT)fs.appendFileSync(process.env.GITHUB_OUTPUT,'release='+(release?'true':'false')+'\nfolder='+path.relative(process.cwd(),out).split(path.sep).join('/')+'\nname=Cross-Agent-'+version+'-'+id+'\n');
