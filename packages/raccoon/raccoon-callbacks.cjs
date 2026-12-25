'use strict';
const {randomUUID}=require('node:crypto');

// Reverse RPC ids belong to the agent. Do not let a late approval apply to a reused id.
function callbacks(send,forward){
  const pending=new Map();
  function reject(id,permission){
    send(permission?{jsonrpc:'2.0',id,result:{outcome:{outcome:'cancelled'}}}:
      {jsonrpc:'2.0',id,error:{code:-32800,message:'Turn no longer active'}});
  }
  function receive(obj,turn){
    const permission=obj.method==='session/request_permission';
    const meta=obj.params?._meta;
    if((permission&&!turn)||turn?.cancelRequested||
       [meta?.turnId,meta?.turn_id,meta?.runId].some(id=>id!=null&&id!==turn?.run))
      return reject(obj.id,permission);
    const id=randomUUID();
    pending.set(id,{turn,id:obj.id,permission});
    forward({...obj,id});
  }
  function respond(obj){
    const item=pending.get(obj.id);
    if(!item)return;
    pending.delete(obj.id);
    send({...obj,id:item.id});
  }
  function finish(turn){
    for(const [key,item] of pending)if(item.turn===turn){
      pending.delete(key);
      reject(item.id,item.permission);
    }
  }
  return {receive,respond,finish};
}
module.exports={callbacks};
