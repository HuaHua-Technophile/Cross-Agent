'use strict';
// Local product preferences. Initial setup never sends a model prompt.
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const fields=['model','thinking','contextWindow'];
function policy(agent,root=path.join(os.homedir(),'AppData','Local','Cross-Agent','preferences')){
  if(!['workbuddy','raccoon'].includes(agent))throw Error('Unknown product');
  const file=path.join(root,agent+'.json');
  function saved(){
    if(!fs.existsSync(file))return null;
    const v=JSON.parse(fs.readFileSync(file,'utf8'));
    if(!v||typeof v.model!=='string'||Object.keys(v).some(k=>!fields.includes(k)))throw Error('Invalid saved selection');
    return v;
  }
  function check(catalog,v){
    if(!v)throw Error('SETUP_REQUIRED: run configure '+agent+' before starting a new task');
    const matches=catalog.items.filter(x=>x.id===v.model&&x.available);
    if(matches.length!==1)throw Error('SETUP_REQUIRED: refresh models and select an available model');
    const item=matches[0];
    for(const [key,options] of [['thinking',item.thinkingLevels],['contextWindow',item.contextWindows]]){
      if(options.length?!options.includes(v[key]):v[key]!=null)
        throw Error('SETUP_REQUIRED: choose a supported '+key+' for '+v.model);
    }
    return v;
  }
  function describe(catalog){
    // Hosts can truncate large model catalogs before the selected settings.
    const {items,...metadata}=catalog;
    const result={...metadata,configured:false,saved:null};
    try{
      result.saved=saved();
      check(catalog,result.saved);
      result.configured=true;
    }catch{result.nextAction='configure'}
    return {...result,items};
  }
  function configure(catalog,args){
    if(!args||args.confirmed!==true||Object.keys(args).some(k=>![...fields,'confirmed'].includes(k)))
      throw Error('Explicit user confirmation required. Configure preferences separately from tasks.');
    const input=Object.fromEntries(fields.filter(k=>args[k]!=null).map(k=>[k,args[k]]));
    check(catalog,input);
    write(input);
    return {agent,configured:true,saved:input};
  }
  function forSend(catalog,args={},session=null){
    if(session)return resolve(catalog,args,session);
    if(args.sessionId||args.after)throw Error('No verified session');
    const initial=check(catalog,saved());
    const same=args.model===undefined||args.model===initial.model;
    const merged=same?{...initial,...Object.fromEntries(Object.entries(args).filter(([,v])=>v!==undefined))}:args;
    const choice=resolve(catalog,merged);
    if(args.remember===true)check(catalog,choice);
    return {...choice,selectionSource:fields.some(k=>args[k]!=null)?'request':'saved'};
  }
  function resolve(catalog,args={},session=null,fallback=null){
    if(args.remember!==undefined&&typeof args.remember!=='boolean')throw Error('remember must be boolean');
    if(args.contextWindow!==undefined&&(!Number.isSafeInteger(args.contextWindow)||args.contextWindow<1))throw Error('contextWindow must be a positive token count');
    for(const k of ['thinking','model'])if(args[k]!==undefined&&(typeof args[k]!=='string'||!args[k].trim()))throw Error('Invalid '+k);
    if(session){
      if(!session.model||session.runId!==args.after||session.modelCheck!=='verified')throw Error('Stale or unverified session');
      for(const k of fields)if(args[k]!==undefined&&args[k]!==session[k])throw Error('Continuation must preserve '+k);
    }
    const prior=session||args.model?null:saved();
    const model=session?.model||args.model||prior?.model||catalog.default||fallback;
    if(!model)throw Error('No unique default. Query models and select one explicitly.');
    const choices=catalog.items.filter(x=>x.id===model&&x.available);
    if(choices.length!==1)throw Error('Model unavailable or ambiguous. Refresh models; no fallback.');
    const item=choices[0];
    const thinking=args.thinking??session?.thinking??prior?.thinking;
    const contextWindow=args.contextWindow??session?.contextWindow??prior?.contextWindow;
    if(thinking!=null&&!item.thinkingLevels.includes(thinking))throw Error('Unsupported thinking for '+model);
    if(contextWindow!=null&&!item.contextWindows.includes(contextWindow))throw Error('Unsupported contextWindow for '+model);
    return {model,thinking,contextWindow,selectionSource:session?'session':args.model?'request':prior?'saved':catalog.default?'desktop':'operator'};
  }
  function record(choice,reply){
    if(reply?.modelCheck!=='verified'||!reply.runId||!reply.answer||reply.model!==choice.model||
       fields.some(k=>choice[k]!=null&&reply[k]!==choice[k]))throw Error('Choice differs from the completed session');
    const data=Object.fromEntries(fields.filter(k=>choice[k]!=null).map(k=>[k,choice[k]]));
    return write(data);
  }
  function write(data){
    fs.mkdirSync(root,{recursive:true,mode:0o700});
    const tmp=file+'.'+crypto.randomUUID()+'.tmp';
    try{
      fs.writeFileSync(tmp,JSON.stringify(data),{flag:'wx',mode:0o600});
      fs.renameSync(tmp,file);
    }finally{fs.rmSync(tmp,{force:true})}
    return true;
  }
  return {saved,resolve,record,configure,describe,forSend,forget(){fs.rmSync(file,{force:true});return {forgotten:agent}}};
}
function flags(choice){
  return ['--model',choice.model,...(choice.thinking?['--thinking',choice.thinking]:[]),
    ...(choice.contextWindow?['--context-window',String(choice.contextWindow)]:[])];
}
module.exports={policy,flags};
