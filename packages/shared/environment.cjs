'use strict';
const path=require('node:path');
function environment() {
  const env = {PYTHONDONTWRITEBYTECODE:'1', PYTHONIOENCODING:'utf-8'};
  for (const k of ['SystemRoot','SystemDrive','WINDIR','COMSPEC','TEMP','TMP','PATH','PATHEXT',
    'USERPROFILE','HOMEDRIVE','HOMEPATH','USERDOMAIN','USERNAME','LOCALAPPDATA','APPDATA',
    'ProgramFiles','ProgramW6432','ProgramFiles(x86)','ProgramData','AllUsersProfile',
    'PROCESSOR_ARCHITECTURE','COMPUTERNAME','SESSIONNAME','PUBLIC']) {
    if (process.env[k]) env[k] = process.env[k];
  }
  env.PATH=[path.dirname(process.execPath),env.PATH].filter(Boolean).join(path.delimiter);
  return env;
}

module.exports=environment;
