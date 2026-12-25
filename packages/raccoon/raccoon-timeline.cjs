'use strict';
// Only display tool metadata. Never persist raw tool input, output or reasoning.
const fs=require('node:fs'),path=require('node:path');
const labels=Object.freeze({
  bash:'执行命令',bash_output:'读取命令输出',bash_kill:'结束命令',execute_code:'执行代码',
  read_file:'读取文件',write_file:'写入文件',edit_file:'编辑文件',apply_patch:'应用修改',
  grep:'搜索内容',search_files:'查找文件',list_files:'列出文件',read_video:'读取视频',
  inspect_images:'检查图像',todo_write:'更新任务清单',tool_search:'查询工具',list_skills:'列出技能',
  publish_artifact:'登记交付物',report_execution_result:'报告执行结果',read:'读取',edit:'编辑',
  delete:'删除',move:'移动',search:'搜索',execute:'执行',think:'分析',fetch:'获取',switch_mode:'切换模式',other:'工具调用'
});
const states={completed:'完成',error:'失败',cancelled:'取消',running:'执行中',unknown:'状态未确认'};
const kinds=new Set(['read','edit','delete','move','search','execute','think','fetch','switch_mode','other']);
const known=x=>typeof x==='string'&&Object.hasOwn(labels,x)?x:undefined;
const textOf=stages=>stages.filter(x=>x.type==='generate').map(x=>x.content).join('');
const validId=x=>typeof x==='string'&&x.length>0&&x.length<=512;
const telemetry=id=>/^(agent-activity-|llm-output-|turn-usage-)/.test(id);
function actualTools(tools){
  return Array.isArray(tools)?tools.filter(t=>!telemetry(t?.id)):tools;
}
function capture(turn,u){
  // Box Agent also emits usage and output telemetry through tool_call_update.
  if(!validId(u.toolCallId)||telemetry(u.toolCallId))return;
  let entry=turn.tools.find(x=>x.id===u.toolCallId);
  if(!entry){
    entry={id:u.toolCallId,offset:turn.output.length};
    turn.tools.push(entry);
  }
  if(kinds.has(u.kind))entry.kind=u.kind;
  if(['pending','in_progress','running','completed','failed','cancelled'].includes(u.status)&&
    !['completed','failed','cancelled'].includes(entry.status))entry.status=u.status;
  const name=known(u.toolName)||known(u._meta?.toolName)||known(u._meta?.tool_name)||known(u.title);
  if(name)entry.name=name;
  return entry;
}

function render(output,tools,status,summary){
  const stages=[];
  let pos=0;
  function text(end){
    if(end>pos)stages.push({type:'generate',content:output.slice(pos,end)});
    pos=end;
  }
  for(const [i,t] of tools.entries()){
    if(Number.isSafeInteger(t.offset)&&t.offset>=pos&&t.offset<=output.length)text(t.offset);
    const kind=kinds.has(t.kind)?t.kind:'other';
    const name=known(t.name)||kind;
    const state=t.status==='failed'?'error':['completed','cancelled'].includes(t.status)?t.status:
      status==='running'&&['running','in_progress'].includes(t.status)?'running':'unknown';
    let title='第 '+(i+1)+' 次 · '+labels[name]+' · '+states[state];
    if(Number.isSafeInteger(t.duration)&&t.duration>=0)title+=' · '+t.duration+' ms';
    if(state==='unknown'||!validId(t.id)){
      stages.push({type:'local_agent_progress',content:{type:'progress',latest:title,messages:[title]}});
    }else stages.push({type:'local_agent_tool_call',content:{
      type:'tool_call',toolCallId:t.id,toolName:name,kind,status:state,title}});
  }
  if(summary)stages.push({type:'local_agent_progress',content:{type:'progress',latest:summary,messages:[summary]}});
  text(output.length);
  return stages;
}

// The vendor continuation serializer trims each stage and inserts paragraph
// breaks. Normalize only the in-memory seed so display boundaries cannot change it.
function seedPage(page){
  for(const m of page.messages)if(m.role==='assistant')for(const part of m.contents){
    const c=part.content;
    if(c?.crossAgent&&Array.isArray(c.stages)&&c.stages.filter(x=>x.type==='generate').length>1){
      const original=textOf(c.stages);
      if(original)part.content={...c,stages:[{type:'generate',content:original}]};
    }
  }
  return page;
}

function fromLog(events,{sid,run,output,tools}){
  const main=new Set(),calls=new Map();
  let opened=false,ended=false,final=false,text='';
  function requireMatch(ok){if(!ok)throw Error('Incomplete or mismatched native timeline');}
  for(const e of events){
    if(e.turn_id!==run)continue;
    requireMatch(e.session_id===sid&&e.acp_session_id===sid&&!ended);
    const d=e.data;
    if(e.event==='turn.input'){requireMatch(!opened);opened=true;continue}
    requireMatch(opened&&d);
    if(e.event==='llm.request'&&d.call_kind===''){
      requireMatch(validId(e.llm_call_id));main.add(e.llm_call_id);
    }else if(e.event==='llm.response'&&main.has(e.llm_call_id)&&d.content){
      requireMatch(!final&&typeof d.content==='string');text+=d.content;
    }else if(e.event==='tool.request'){
      const id=e.tool_call_id,source=tools[calls.size];
      requireMatch(!final&&validId(id)&&!calls.has(id)&&id===source?.id&&d.user_visible===true);
      calls.set(id,{id,offset:text.length,kind:source.kind,name:known(d.tool_name),expected:source.status});
    }else if(e.event==='tool.response'){
      const item=calls.get(e.tool_call_id);
      requireMatch(item&&!item.status&&typeof d.success==='boolean'&&d.user_visible===true);
      item.status=d.success?'completed':'failed';
      requireMatch(item.status===item.expected);
      if(Number.isSafeInteger(d.duration_ms)&&d.duration_ms>=0)item.duration=d.duration_ms;
    }else if(e.event==='turn.output'){
      requireMatch(!final&&typeof d.content==='string');final=true;text+=d.content;
    }else if(e.event==='turn.end'){
      requireMatch(final&&d.stop_reason==='end_turn');ended=true;
    }
  }
  requireMatch(ended&&text===output&&calls.size===tools.length&&[...calls.values()].every(t=>!!t.status));
  return [...calls.values()];
}

function replay(agentHome,options){
  if(!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(options.sid))throw Error('Invalid session');
  const file=path.join(agentHome,'log','sessions',options.sid+'.jsonl');
  const stat=fs.lstatSync(file);
  if(!stat.isFile()||stat.size>64*1024*1024||path.relative(file,fs.realpathSync.native(file)))throw Error('Log unavailable for safe replay');
  const raw=fs.readFileSync(file,'utf8');
  function* read(){
    for(const line of raw.split('\n')){
      if(!line.includes(options.run)||!/"event"\s*:\s*"(?:turn\.(?:input|end|output)|llm\.(?:request|response)|tool\.(?:request|response))"/.test(line))continue;
      yield JSON.parse(line);
    }
  }
  return fromLog(read(),options);
}
module.exports={telemetry,actualTools,capture,render,seedPage,fromLog,replay,textOf};
