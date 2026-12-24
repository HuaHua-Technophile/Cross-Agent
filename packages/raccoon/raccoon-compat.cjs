'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {homedir}=require('node:os');
const {createHash}=require('node:crypto');
const {DatabaseSync}=require('node:sqlite');
const root=path.join(process.env.ProgramFiles,'@raccoonoffice-desktop','resources');
const archiveFile=path.join(root,'app.asar');
const runtime=path.join(root,'box-agent-runtime');
const expected={
  desktop:'101c9f84d35d3a7052438218021b1ba027f586ae96b0d91cf9f72715dfaf80fa',
  agent:'21fcd589a3c8f3b9a242dd3c6deea583109ebf0c610324f012e24b270ae69055'
};
function digest(b){
    if(Buffer.isBuffer(b))return createHash('sha256').update(b).digest('hex');
    const fd=b;
    const block=Buffer.alloc(1024*1024),hash=createHash('sha256');
    let n,pos=0;
    while((n=fs.readSync(fd,block,0,block.length,pos))>0){
      hash.update(block.subarray(0,n));pos+=n;
    }
    return hash.digest('hex');
}
function agentHash(){
  const fd=fs.openSync(path.join(runtime,'bin','box-agent-acp.exe'),'r');
  try{return digest(fd)}finally{fs.closeSync(fd)}
}
function archiveReader(fd){
  function read(pos,len){
    if(!Number.isSafeInteger(len)||len<0||len>32*1024*1024||!Number.isSafeInteger(pos)||pos<0)
      throw Error('Invalid archive entry');
    const buf=Buffer.alloc(len);
    if(fs.readSync(fd,buf,0,len,pos)!==len)throw Error('Incomplete archive entry');
    return buf;
  }
  const pre=read(0,16);
  const tree=JSON.parse(read(16,pre.readUInt32LE(12)).toString('utf8'));
  return name=>{
    const entry=name.split('/').reduce((obj,k)=>obj.files[k],tree);
    const buf=read(8+pre.readUInt32LE(4)+Number(entry.offset),entry.size);
    if(entry.integrity?.algorithm==='SHA256' && entry.integrity.hash!==digest(buf))throw Error('Changed archive entry');
    return buf.toString('utf8');
  };
}
function check(archive){
  if(digest(archive)!==expected.desktop || agentHash()!==expected.agent)
    throw Error('Raccoon installation changed. Run node raccoon.cjs --compat; verify on a temporary copy before using new modules.');
}
function inspect(){
  const report={compatible:false};
  try{
    const archive=fs.openSync(archiveFile,'r');
    try{
      report.desktopHashMatches=digest(archive)===expected.desktop;
      report.desktop=JSON.parse(archiveReader(archive)('package.json')).version;
    }finally{fs.closeSync(archive)}
    report.agentHashMatches=agentHash()===expected.agent;
    report.agent=JSON.parse(fs.readFileSync(path.join(runtime,'manifest.json'),'utf8')).version;
    const db=new DatabaseSync(path.join(homedir(),'.office-raccoon','user-data','local-chat.sqlite3'),{readOnly:true});
    try {
      report.storage=db.prepare('PRAGMA quick_check').get().quick_check;
      report.missingColumns=[];
      for(const [table,fields] of Object.entries({
        sessions:['id','payload_json','available','workspace_dir','display_message_count','chat_type','title'],
        messages:['run_id','session_id','turn_id','role','payload_json','active','seq','display_group_seq','visible','updated_at_ms']
      })){
        const names=db.prepare('PRAGMA table_info('+table+')').all().map(row=>row.name);
        for(const field of fields)if(!names.includes(field))report.missingColumns.push(table+'.'+field);
      }
    } finally{db.close()}
    report.compatible=report.desktopHashMatches&&report.agentHashMatches&&report.storage==='ok'&&!report.missingColumns.length;
  }catch(e){report.error=e.message}
  return report;
}
module.exports={check,inspect,archiveReader};
