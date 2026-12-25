'use strict';
const {createRoom}=require('./native-room.cjs');
const {setTimeout:delay}=require('node:timers/promises');

// Each host owns one dedicated local workspace. Never consume the backlog at startup.
// get() and client() use a single, trusted workspace endpoint and its official SDK.
async function listen(options){
  const {get,workspaceId,signal,ready,check,progress}=options;
  const room=createRoom(options);
  const feed='events?network='+encodeURIComponent(workspaceId)+'&type=workspace.';
  const products=['workbuddy','raccoon','codex'];
  const online=await Promise.allSettled(products.map(n=>check(n)));
  for(let i=0;i<products.length;i++){
    if(signal.aborted)return;
    if(online[i].status==='fulfilled'&&online[i].value===true)await room.register(products[i]);
  }
  if(!room.members().length)throw Error('No available agents');
  const head=await get(feed+'&limit=1&sort=desc');
  if(!Array.isArray(head.events)||head.events.length>1||(head.events.length&&!head.events[0]?.id))
    throw Error('No reliable starting cursor');
  let cursor=head.events[0]?.id,beat=0,failures=0;
  const start=Date.now();
  const stop=()=>room.stop();
  signal.addEventListener('abort',stop,{once:true});
  try{
    if(signal.aborted)return;
    await ready(room.members());
    while(!signal.aborted){
      try{
        if(Date.now()-beat>=15000){
          await Promise.all(room.members().map(n=>room.pulse(n)));
          beat=Date.now();
        }
        const page=await get(feed+'&limit=100&sort=asc'+(cursor?'&after='+encodeURIComponent(cursor):''));
        if(!Array.isArray(page.events)||page.events.length>100)throw Error('Invalid message page');
        for(const e of page.events){
          if(!e.id||!Number.isSafeInteger(e.timestamp))throw Error('Invalid event');
          if(e.timestamp>=start&&!signal.aborted)room.accept(e);
          cursor=e.id;
        }
        failures=0;
        progress?.(room.depth());
        if(page.has_more&&page.events.length)continue;
      }catch(err){
        if(err.code==='session_revoked'||++failures>=3)throw err;
      }
      await delay(1500);
    }
  }finally{
    signal.removeEventListener('abort',stop);
    room.stop();
    await room.idle();
  }
}
module.exports={listen};
