'use strict';
const fs=require('node:fs'),path=require('node:path');
const {createHash}=require('node:crypto');
const {directory}=require(fs.existsSync(path.join(__dirname,'package.json'))?'./dispatch.cjs':'../../packages/cli/dispatch.cjs');
const orca=require('./index.cjs');

function binding(cwd){
  const {dev,ino}=fs.statSync(cwd,{bigint:true});
  if(!ino||cwd===path.parse(cwd).root)throw Error('Select a physical workspace below the filesystem root');
  const id=orca.workspaceId(cwd);
  const fingerprint=createHash('sha256').update(JSON.stringify([cwd,String(dev),String(ino),id])).digest('hex');
  return {dev,ino,id,fingerprint};
}

// Orca can offer a plugin to every workspace. Only the launch directory can activate it.
function scope(dir,fingerprint){
  function check(){
    if(process.env.ORCA_SHARED_TOOL_PROCESS_PROVIDER||directory(process.cwd())!==dir)
      throw Error('Expected a dedicated workspace process.');
    const current=binding(dir);
    if(current.fingerprint!==fingerprint||
       process.env.ORCA_WORKSPACE_ID!==undefined&&process.env.ORCA_WORKSPACE_ID!==current.id)
      throw Error('Workspace authorization changed.');
    return current;
  }
  try{
    const {dev,ino}=check();
    return {dev,ino,recheck(){check();return true}};
  }catch{} // Missing or replaced workspace: keep diagnostics only.
}

function manifest(args){
  const [flag,entry,live,allow,dir]=args;
  if(flag!=='--cli'||!entry||!path.isAbsolute(entry)||!/^[a-z]:[\\/]/i.test(entry)||
    !(args.length===2||(args.length===5&&live==='--live'&&allow==='--allow-dir'&&path.isAbsolute(dir))))
    throw Error('Expected --cli ABSOLUTE_ENTRY [--live --allow-dir ABSOLUTE_DIRECTORY]');
  const cli=fs.realpathSync.native(entry);
  const pkg=JSON.parse(fs.readFileSync(path.join(path.dirname(cli),'package.json'),'utf8'));
  if(pkg.name!=='@cross-agent/cli'||!/^\d+\.\d+\.\d+$/.test(pkg.version)||!/^[a-z]:[\\/]/i.test(cli)||
     path.basename(cli)!=='index.cjs'||!fs.statSync(cli).isFile())
    throw Error('Select the installed @cross-agent/cli index.cjs');
  const server={name:'cross-agent',command:process.execPath,args:[cli,'mcp']};
  if(live){
    const cwd=directory(dir);
    if(pkg.version.startsWith('0.')&&Number(pkg.version.split('.')[1])<4)
      throw Error('Workspace dispatch requires Cross-Agent CLI 0.4.0 or later.');
    server.args=[__filename,cli,cwd,binding(cwd).fingerprint];
  }
  return {manifestVersion:2,publisher:'cross-agent',id:'bridge',name:'Cross-Agent',
    version:pkg.version,description:'Local desktop agent tools',
    engines:{orca:'>=1.4.276'},execution:'declarative',contributes:{mcpServers:[server]}};
}
function main(args){console.log(JSON.stringify(manifest(args),null,2))}
module.exports={manifest,main,scope};
if(require.main===module){
  const [cli,dir,fingerprint]=process.argv.slice(2);
  const identity=scope(dir,fingerprint);
  require(cli).main(identity?['mcp','--live','--allow-dir',dir]:['mcp'],identity)
    .catch(()=>{console.error('Unable to start workspace MCP.');process.exitCode=1});
}
