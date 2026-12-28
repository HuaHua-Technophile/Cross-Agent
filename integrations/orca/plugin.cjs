'use strict';
const fs=require('node:fs'),path=require('node:path');
const {directory}=require(fs.existsSync(path.join(__dirname,'package.json'))?'./dispatch.cjs':'../../packages/cli/dispatch.cjs');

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
    if(cwd===path.parse(cwd).root)
      throw Error('Select a physical workspace below the filesystem root');
    server.args.push(live,allow,cwd);
  }
  return {manifestVersion:2,publisher:'cross-agent',id:'bridge',name:'Cross-Agent',
    version:pkg.version,description:'Local desktop agent tools',
    engines:{orca:'>=1.4.276'},execution:'declarative',contributes:{mcpServers:[server]}};
}
function main(args){console.log(JSON.stringify(manifest(args),null,2))}
module.exports={manifest,main};
