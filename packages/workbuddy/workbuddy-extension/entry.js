(async()=>{
 const state=document.getElementById('state');
 try{
  await window.wbReady;
  const result=await window.wb.extensions.invoke('cross-agent-local','wake',{});
  state.textContent=result?.ok?'已连接，可返回工作区':'连接尚未确认';
 }catch{state.textContent='本机服务暂不可用'}
})();
