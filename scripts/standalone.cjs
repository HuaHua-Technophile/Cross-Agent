'use strict';
const fs=require('node:fs');
module.exports=function adapter(product,invoke,tui){
  function run(action,args={},live=false){
    if(!['doctor','models','send'].includes(action))throw Error('Unsupported action');
    if(action==='send'&&(!['doubao','trae-cn'].includes(product)||live!==true))
      throw Error('This connector cannot dispatch without an available CLI and explicit consent.');
    return invoke(action,args,live);
  }
  function main(argv){
    const [action,...flags]=argv;
    if(action==='--help'||!action){
      console.log('cross-agent-'+product+' doctor | models'+
        (product==='codearts'?' [--cwd ABSOLUTE_DIRECTORY]':'')+
        (['doubao','trae-cn'].includes(product)?' | send --cli-only --live (JSON stdin)':'')+
        (product==='doubao'?' [--desktop-view]':'')+
        (product==='codearts'?' | doctor|models|probe --tui | send --tui --cli-only --live (JSON stdin)':''));
      return;
    }
    let result;
    const read=()=>{try{return JSON.parse(fs.readFileSync(0,'utf8').replace(/^\uFEFF/,''))}catch{throw Error('Expected one JSON task')}};
    const approved=flags.length===3&&flags.includes('--live')&&flags.includes('--cli-only');
    if(product==='codearts'&&flags[0]==='--tui'&&((flags.length===1&&['doctor','models','probe'].includes(action))||
        (action==='send'&&approved))){
      result=tui(action,read(),action==='send');
    }else if(product==='doubao'&&action==='send'&&approved&&flags.includes('--desktop-view')){
      return invoke(action,read(),true,true).then(row=>console.log(JSON.stringify(row)))
        .catch(error=>{console.error(error.message);process.exitCode=1});
    }else if(action==='send'&&flags.length===2&&flags.includes('--live')&&flags.includes('--cli-only')){
      let args;
      try{args=JSON.parse(fs.readFileSync(0,'utf8').replace(/^\uFEFF/,''))}catch{throw Error('Expected one JSON task')}
      result=run(action,args,true);
    }else if(action==='models'&&product==='codearts'&&flags.length===2&&flags[0]==='--cwd'){
      result=run(action,{cwd:flags[1]});
    }else if(!flags.length&&['doctor','models'].includes(action))result=run(action);
    else throw Error('Invalid command, unsupported route or missing --cli-only --live.');
    console.log(JSON.stringify(result));
  }
  return {run,main};
};
