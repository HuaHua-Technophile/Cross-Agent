'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const home=path.join(os.homedir(),'AppData','Local','Cross-Agent','oss-workbuddy');
const inbox=path.join(home,'inbox');
const idPattern=/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
function validate(p){
  if(!p||!idPattern.test(p.nonce)||!idPattern.test(p.sid)||!/^[0-9a-f]{32}$/.test(p.requestId)||
    !Number.isSafeInteger(p.until)||p.until<=Date.now()||p.until>Date.now()+30000||
    p.model!=='deepseek-v4.1-flash'||!['create','get','send','ping'].includes(p.op)||
    !(p.spaceId===null||idPattern.test(p.spaceId))||typeof p.cwd!=='string'||!path.win32.isAbsolute(p.cwd)||
    (p.op==='create'&&(!p.title?.trim()||p.title.length>64))||
    (p.op==='send'&&(!p.task?.trim()||p.task.length>12000)))throw Error('invalid-request');
}
async function perform(wb,p){
  validate(p);
  if(p.op==='ping')return;
  const {sid,cwd,spaceId,title,model,requestId}=p;
  const api=wb.conversations;
  const row=p.op==='create'?await api.create({conversationId:sid,cwd,title,transport:'local',model,
    ...(spaceId?{spaceId}:{}),isPlayground:false,permissionMode:'default'}):await api.get(sid);
  const info=row?.info;
  if(!info||info.id!==sid||info.kind!=='task'||info.conversationOrigin!=='local'||info.transport!=='local'||
    (info.space?.spaceId??null)!==spaceId||info.space?.cwd?.replaceAll('/','\\').toLowerCase()!==cwd.toLowerCase()||
    (info.state?.status??info.state)!=='idle'||info.hasRunningBackgroundTasks||info.hasActiveChildAgents)
    throw Error('session-mismatch');
  if(p.op==='send'){
    validate(p);
    const ack=await api.sendPrompt(sid,[{type:'text',text:p.task}],{modelId:model,clientRequestId:requestId,
      _meta:{'codebuddy.ai/conversationRequestId':requestId}});
    if(ack?.errorCode||ack?.error)throw Error('send-unconfirmed');
  }
}
exports.activate=async wb=>{
  const pub=fs.readFileSync(path.join(__dirname,'public.pem'));
  const instance=crypto.randomUUID();
  let busy=false;
  async function pump(){
    if(busy)return;
    busy=true;
    try{
      const names=fs.readdirSync(inbox).filter(x=>x.endsWith('.req')&&idPattern.test(x.slice(0,-4)));
      for(const name of names){
        const file=path.join(inbox,name);
        const st=fs.lstatSync(file);
        if(!st.isFile()||st.nlink!==1||st.size>180000)continue;
        const {data,sig}=JSON.parse(fs.readFileSync(file,'utf8'));
        if(!crypto.verify(null,Buffer.from(data),pub,Buffer.from(sig,'base64')))continue;
        const packet=JSON.parse(data);
        if(packet.nonce+'.req'!==name)continue;
        if(Date.now()>=packet.until){fs.unlinkSync(file);continue}
        validate(packet);
        const marker=path.join(home,'used',packet.requestId+'-'+packet.op);
        if(packet.op==='create'||packet.op==='send')fs.writeFileSync(marker,packet.nonce,{flag:'wx'});
        fs.unlinkSync(file);
        const result={nonce:packet.nonce,id:packet.sid,op:packet.op,instance,pid:process.pid};
        try{
          await perform(wb,packet);
          result.ok=true;
        }catch(e){
          result.ok=false;
          result.reason=['session-mismatch','send-unconfirmed','invalid-request'].includes(e.message)?e.message:'sdk-error';
          result.code=String(e.code||e.errorCode||e.name||'unknown').replace(/[^a-zA-Z0-9_-]/g,'').slice(0,48);
        }
        const output=file+'.reply';
        fs.writeFileSync(output+'.tmp',JSON.stringify(result),{flag:'wx'});
        fs.renameSync(output+'.tmp',output);
      }
    }catch{}finally{busy=false}
  }
  const watcher=fs.watch(inbox,()=>void pump());
  watcher.on('error',()=>watcher.close());
  const timer=setInterval(pump,2500);
  timer.unref?.();
  void pump();
  return {methods:{async wake(){void pump();return {ok:true}}},dispose(){clearInterval(timer);watcher.close()}};
};
exports.perform=perform;
