'use strict';
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const uuid=x=>typeof x==='string'&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(x);
const text=x=>typeof x==='string'&&x.trim().length>0&&!x.includes('\0');

const turn = (name,id) => name === 'workbuddy' ? text(id) && /^[a-f0-9]{32}$/.test(id) : uuid(id);

// Keep each CLI's additional variables explicit. Never copy the host's credentials.
function cliEnvironment(...extra){
  const env={};
  for(const key of ['SystemRoot','WINDIR','ProgramFiles','TEMP','TMP','LOCALAPPDATA','APPDATA',
    'HOMEDRIVE','HOMEPATH','USERPROFILE','COMPUTERNAME','USERDOMAIN','USERNAME','SystemDrive','ComSpec','PATHEXT',...extra])
    if(process.env[key])env[key]=process.env[key];
  return env;
}

function directory(cwd){
  if(!text(cwd)||!/^[a-z]:[\\/]/i.test(cwd)||!path.isAbsolute(cwd))throw Error('Require an absolute local directory.');
  try{
    const actual=fs.realpathSync.native(cwd);
    if(path.relative(cwd,actual)||!fs.statSync(actual).isDirectory())throw Error();
    return actual;
  }catch{throw Error('Require an existing physical directory.')}
}

function guardDirectory(cwd){
  let before;
  try{before=fs.statSync(cwd,{bigint:true})}catch{throw Error('Cannot verify working directory.')}
  return ()=>{
    try{
      const current=fs.statSync(cwd,{bigint:true});
      if(directory(cwd)!==cwd||before.dev!==current.dev||before.ino!==current.ino)throw Error();
    }catch{throw Error('Directory changed. No dispatch.')}
  };
}

function reserve(agent,id){
  if(!uuid(id)||!['codearts','trae-cn','doubao','orca'].includes(agent))throw Error('Invalid request identity.');
  let folder=os.homedir();
  try{
    for(const part of ['AppData','Local','Cross-Agent','oss-'+agent,'receipts']){
      folder=path.join(folder,part);
      if(!fs.existsSync(folder))fs.mkdirSync(folder,{mode:0o700});
      const stat=fs.lstatSync(folder);
      if(!stat.isDirectory()||stat.isSymbolicLink())throw Error();
    }
    const file=path.join(folder,id.toLowerCase()+'.json');
    fs.writeFileSync(file,JSON.stringify({status:'reserved'}),{mode:0o600,flag:'wx'});
    return file;
  }catch{throw Error('Request already reserved or unavailable. Inspect the original task. Do not resubmit.')}
}

module.exports={uuid,text,turn,cliEnvironment,directory,guardDirectory,reserve};
