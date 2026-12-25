'use strict';
const {execFileSync}=require('node:child_process');
const fs=require('node:fs'),path=require('node:path');
const rules=[
  ['private path',/(?:[A-Za-z]:[\\/]+Users[\\/]+(?!Public\b)|\/(?:home|Users)\/[a-z0-9_.-]+\/)/i],
  ['private key',/-----BEGIN (?:OPENSSH |RSA |EC )?PRIVATE KEY-----/],
  ['token',/(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{22,}|Bearer\s+[a-zA-Z0-9._~-]{18,})/],
  ['fixed session identifier',/\b[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\b/i],
  ['credential literal',/(?:api[_-]?key|access[_-]?token|password)\s*[:=]\s*['"][^'"]{12,}['"]/i]
];
function audit(name,bytes){
  if(/(^|\/)(\.env(?:\.|$)|node_modules|runtime|chat-state|chat-data|chat-app(?:-[^/]*)?|\.git|\.codex|\.workbuddy|\.office-raccoon)(\/|$)|\.(pem|key|sqlite3?|db|log|jsonl|pyc|exe|asar|zip|tgz)$/i.test(name)||name.includes('..'))
    throw Error('Forbidden path: '+name);
  if (/(^|\/)(?:workspace\.json|\.chat-install\.json|\.cross-agent-owner\.json|launch-[a-f0-9]{48})$/i.test(name))
    throw Error('Local chat state: '+name);
  const body=bytes.toString('utf8');
  if (/["'](?:token|api[_-]?key|access[_-]?token|password)["']\s*:\s*["'][^"'\r\n]{12,}["']/i.test(body) ||
      /(?:[?#&]token=|X-Workspace-Token:\s*)[A-Za-z0-9._~-]{12,}/i.test(body))
    throw Error('Workspace credential in '+name);
  if(bytes.includes(0))throw Error('Unexpected binary: '+name);
  for(const [kind,re] of rules){
    if(re.test(body))throw Error(kind+' in '+name);
  }
}
function staged(){
  const git=(...args)=>execFileSync('git',args,{maxBuffer:16*1024*1024});
  const files=git('ls-files','-z').toString().split('\0').filter(Boolean);
  if(!files.includes('README.md'))throw Error('Run from the repository root after staging');
  for(const f of files){
    if(fs.lstatSync(f).isSymbolicLink())throw Error('Link refused');
    audit(f,git('show',':'+f));audit(f,fs.readFileSync(f));
  }
  const meta=JSON.parse(fs.readFileSync('.github/metadata.json','utf8'));
  if(meta.topics.length>20||new Set(meta.topics).size!==meta.topics.length||meta.topics.some(x=>!/^[a-z0-9-]{1,50}$/.test(x)))throw Error('Invalid topics');
  for(const file of files.filter(x=>x.endsWith('.md'))){
    for(const [,link] of fs.readFileSync(file,'utf8').matchAll(/\]\((?!https?:|#)([^)#]+)/g)){
      const target=path.posix.normalize(path.posix.join(path.posix.dirname(file),link));
      if(!files.includes(target))throw Error('Missing link from '+file+' to '+link);
    }
  }
  console.log('Audited '+files.length+' tracked files (index and working tree)');
}
if(require.main===module)staged();
module.exports={audit,staged};
