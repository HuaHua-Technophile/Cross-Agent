'use strict';
const $=s=>document.querySelector(s), root=document.documentElement;
const defaults={theme:'system',color:'blue',art:'tide'};
const options={theme:['显示模式',{system:'系统',light:'浅色',dark:'深色',oled:'OLED'}],color:['主题色',{blue:'靛蓝',mint:'青绿',purple:'紫罗兰'}],art:['背景',{tide:'潮汐',aurora:'极光',plain:'纯色'}]};
const hues={blue:['#3548df','#7747f8','#a2baff','#c9afff'],mint:['#006c61','#047ea1','#67e7c5','#78d9ff'],purple:['#7137c9','#ba387a','#d1a6ff','#ffabd3']};
const settings={...defaults},system=matchMedia('(prefers-color-scheme:dark)');
try{
  const saved=JSON.parse(localStorage.getItem('cross-agent-display')||'{}');
  for(const k in options)if(Object.hasOwn(options[k][1],saved[k]))settings[k]=saved[k];
}catch{}
const canvas=$('.sky canvas'),ctx=canvas.getContext('2d');
let lenses=[],revision=0;
function paint(){
  const w=innerWidth,h=innerHeight,scale=Math.min(1.5,devicePixelRatio);
  canvas.width=w*scale;canvas.height=h*scale;
  const dark=root.dataset.theme!=='light';
  ctx.scale(scale,scale);
  ctx.fillStyle=dark?'#071127':'#e9f2ff';ctx.fillRect(0,0,w,h);
  if(settings.art==='plain'||root.dataset.theme==='oled')return;
  const tide=settings.art==='tide';
  const colors=tide?(dark?['#064258','#26275a','#123574']:['#84f3e8','#b3b6ff','#94ccff']):(dark?['#4c245d','#123858','#5f294d']:['#ffd4a6','#f6bcff','#96f6dc']);
  for(const [i,x,y] of [[0,.05,.08],[1,.93,.53],[2,.28,1.05]]){
    const g=ctx.createRadialGradient(x*w,y*h,0,x*w,y*h,.64*Math.max(w,h));
    g.addColorStop(0,colors[i]);g.addColorStop(1,colors[i]+'00');ctx.fillStyle=g;ctx.fillRect(0,0,w,h);
  }
  ctx.lineWidth=1.2;
  for(let i=0;i<36;i++){
    const n=i/35;
    ctx.strokeStyle=dark?'#b8ddff38':'#ffffffa6';ctx.beginPath();
    ctx.moveTo(0,h*(.58+n*.43));
    ctx.bezierCurveTo(.4*w,h*(1.15-n*.3),.62*w,h*(.05+n*.95),w,h*(.12+n*.36));ctx.stroke();
  }
}
async function glass(){
  const serial=++revision;
  delete root.dataset.glass;
  for(const l of lenses)l.destroy?.();
  lenses=[];
  if(root.dataset.theme==='oled'||matchMedia('(forced-colors:active),(prefers-reduced-transparency:reduce),(prefers-reduced-motion:reduce)').matches)return;
  try{
    const {default:liquidGL}=await import('./vendor/liquidGL.js');
    if(serial!==revision)return;
    const result=liquidGL({snapshot:'.sky',target:'.lens',resolution:1,zIndex:1,frost:5,refraction:.007,
      tilt:false,draggable:false,shadow:false,interaction:'none',specular:true,bevelDepth:.08,bevelWidth:.14,
      tint:root.dataset.theme==='dark'?'rgba(0,0,0,0.32)':'rgba(255,255,255,0.32)',reveal:'none',helper:false,
      on:{init(){if(serial===revision)root.dataset.glass='active'}}});
    lenses=(Array.isArray(result)?result:[result]).filter(Boolean);
  }catch{delete root.dataset.glass}
}
function render(){
  root.dataset.theme=settings.theme==='system'?(system.matches?'dark':'light'):settings.theme;
  const i=root.dataset.theme==='light'?0:2;
  root.style.setProperty('--accent',hues[settings.color][i]);
  root.style.setProperty('--second',hues[settings.color][i+1]);
  document.querySelectorAll('[data-key]').forEach(btn=>btn.setAttribute('aria-pressed',settings[btn.dataset.key]===btn.dataset.value));
  try{localStorage.setItem('cross-agent-display',JSON.stringify(settings))}catch{}
  paint();glass();
}
for(const [k,[name,items]] of Object.entries(options)){
  const title=document.createElement('h3'),row=document.createElement('div');
  title.textContent=name;
  for(const [value,label] of Object.entries(items)){
    const btn=document.createElement('button');
    btn.textContent=label;btn.dataset.key=k;btn.dataset.value=value;
    btn.onclick=()=>{settings[k]=value;render()};row.append(btn);
  }
  $('.controls').append(title,row);
}
$('#display').onclick=()=>$('#prefs').showModal();
$('#reset').onclick=()=>{Object.assign(settings,defaults);render()};
system.addEventListener('change',render);
let timer;
window.addEventListener('resize',()=>{clearTimeout(timer);timer=setTimeout(render,180)});
render();
let next=false;
$('#next').onclick=()=>{
  next=!next;
  $('#question').textContent=next?'沿用上轮代号，把结果加 27。':'记住代号「白鹭」，计算 276 + 139。';
  $('.reply strong').textContent=next?'442':'415';
  $('.demohead span:last-child').textContent=next?'02 / 02':'01 / 02';
  $('#next').textContent=next?'← 返回首轮':'查看续聊 →';
};
const tabs=[...document.querySelectorAll('[data-target]')];
const instruction=$('#commands').textContent;
for(const button of tabs)button.onclick=()=>{
  const target=button.dataset.target;
  for(const b of tabs)b.setAttribute('aria-pressed',b===button);
  $('#commands').textContent=instruction+(target==='all'?'':' 重点检查 '+(target==='workbuddy'?'WorkBuddy':'商汤小浣熊')+' 的兼容性和登录需求。');
  $('#copy').textContent='复制指令';
};
let resetCopy;
$('#copy').onclick=async()=>{
  try{await navigator.clipboard.writeText($('#commands').textContent);$('#copy').textContent='已复制'}
  catch{const range=document.createRange();range.selectNodeContents($('#commands'));getSelection().removeAllRanges();getSelection().addRange(range);$('#copy').textContent='请手动复制'}
  clearTimeout(resetCopy);resetCopy=setTimeout(()=>$('#copy').textContent='复制指令',2400);
};
