'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {spawn}=require('node:child_process');
const {setTimeout:sleep}=require('node:timers/promises');
const home=path.join(os.homedir(),'AppData','Local','Cross-Agent','oss-workbuddy');
const keyfile=path.join(home,'private.pem');
const src=path.join(__dirname,'workbuddy-extension');
const ext=path.join(os.homedir(),'.workbuddy','extensions-dev','cross-agent-local');
const exe=path.join(os.homedir(),'AppData','Local','Programs','WorkBuddy','versions','5.13.2','WorkBuddy-app.exe');
const files=['extension.json','distribution.request.json','service.cjs','index.html','entry.js'];
function installed(){
  return files.every(f=>fs.readFileSync(path.join(ext,f)).equals(fs.readFileSync(path.join(src,f))))&&
    fs.readFileSync(path.join(ext,'public.pem'),'utf8')===crypto.createPublicKey(fs.readFileSync(keyfile)).export({type:'spki',format:'pem'});
}
async function submit(packet){
  if(!installed())throw Error('Extension files changed');
  const nonce=crypto.randomUUID(),until=Date.now()+22000;
  const data=JSON.stringify({...packet,nonce,until});
  const sig=crypto.sign(null,Buffer.from(data),fs.readFileSync(keyfile)).toString('base64');
  const file=path.join(home,'inbox',nonce+'.req');
  const output=file+'.reply';
  let activated=false;
  try{
    fs.writeFileSync(file+'.tmp',JSON.stringify({data,sig}),{flag:'wx',mode:0o600});
    fs.renameSync(file+'.tmp',file);
    while(Date.now()<until+2000){
      if(fs.existsSync(output)){
        const r=JSON.parse(fs.readFileSync(output,'utf8'));
        if(r.nonce!==nonce||r.id!==packet.sid||r.op!==packet.op)throw Error('Wrong acknowledgment');
        return {...r,activated};
      }
      if(!activated&&['ping','models'].includes(packet.op)&&Date.now()>until-21200&&fs.existsSync(file)){
        activated=true;
        const child=spawn(exe,['workbuddy://cross-agent-local/'],{env:require('./environment.cjs')(),cwd:path.dirname(exe),windowsHide:true,stdio:'ignore'});
        child.unref();
      }
      await sleep(120);
    }
    throw Error('Extension response missing. Check history before retrying');
  }finally{
    for(const f of [file+'.tmp',file,output])fs.rmSync(f,{force:true});
  }
}
if(require.main===module){
  if(process.argv[2]==='check')console.log(JSON.stringify({installed:installed()}));
  else submit(process.argv[2]==='models'?{op:'models',sid:crypto.randomUUID(),requestId:crypto.randomUUID().replaceAll('-',''),cwd:__dirname,spaceId:null}:JSON.parse(fs.readFileSync(0,'utf8'))).then(r=>console.log(JSON.stringify(r))).catch(e=>{console.error(e.message);process.exitCode=1});
}
