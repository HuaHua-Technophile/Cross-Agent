'use strict';
// Explicit, bounded example: no real project data is forwarded.
const {execute}=require('../packages/cli/index.cjs');
const {randomUUID}=require('node:crypto');
const [flag,cwd,raccoonModel]=process.argv.slice(2);
if(flag!=='--live'||!cwd||!raccoonModel)throw Error('Usage: node examples/review.cjs --live ABSOLUTE_DIRECTORY RACCOON_MODEL_ID');
for(const [product,model] of [['workbuddy','deepseek-v4.1-flash'],['raccoon',raccoonModel]]){
  execute('resolve',product,{cwd,model});
}
function send(agent,model,title,task){
  const requestId=randomUUID();
  console.error('Reserved request',agent,requestId);
  return execute('send',agent,{cwd,model,title,task,requestId},true);
}
const first=send('workbuddy','deepseek-v4.1-flash','Arithmetic','Compute 31 + 16. Reply only with digits. No tools.');
if(!/^\d{1,3}$/.test(first.answer.trim()))throw Error('Unexpected output. No forwarding.');
const next=send('raccoon',raccoonModel,'Independent check','Check whether 31 + 16 equals '+first.answer.trim()+'. Reply only YES or NO. No tools.');
if(first.answer.trim()!=='47'||next.answer.trim()!=='YES')throw Error('Verification failed');
console.log('Both checks passed');
