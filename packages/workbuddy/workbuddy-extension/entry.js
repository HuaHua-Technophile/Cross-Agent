'use strict';
const state=document.getElementById('state');
let checking=false;
async function ensureService(){
  if(checking||document.visibilityState==='hidden')return;
  checking=true;
  try{
    await window.wbReady;
    const result=await window.wb.extensions.invoke('cross-agent-local','wake',{});
    state.textContent=result?.ok?'已连接，可返回工作区':'连接尚未确认';
  }catch{state.textContent='本机服务暂不可用'}
  finally{checking=false}
}
// The desktop may evict its service while keeping the extension page mounted.
// Reconnect on reveal and keep the visible page usable without sending a prompt.
document.addEventListener('visibilitychange',ensureService);
window.addEventListener('focus',ensureService);
window.addEventListener('pageshow',ensureService);
setInterval(ensureService,10000);
void ensureService();
