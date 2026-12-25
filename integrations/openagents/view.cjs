'use strict';
const fs = require('node:fs');
const escape = value => String(value).replace(/[&<>"']/g, c => ({
  '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'
})[c]);

// Render one reviewed history page. Never include credentials, hidden fields or active content.
function render(page) {
  if (!page || !Array.isArray(page.messages) || typeof page.thread !== 'string' ||
      !page.thread || typeof page.workspaceId !== 'string' || !page.workspaceId)
    throw Error('Expected a workspace history page');
  const authors = new Map();
  const items = page.messages.map(({id,sender,text,timestamp}, index) => {
    if (typeof sender !== 'string' || !sender || typeof text !== 'string')
      throw Error('Invalid message');
    if (!authors.has(sender)) authors.set(sender, authors.size);
    const time = Number.isSafeInteger(timestamp) && Math.abs(timestamp) <= 8640000000000000
      ? new Date(timestamp).toISOString().replace('T',' ').slice(0,19)+' UTC' : '—';
    return `<li><span class="avatar a${authors.get(sender)%4}">${escape([...sender][0])}</span>
      <article><header><bdi>${escape(sender)}</bdi><small>#${index+1} &nbsp; ${escape(time)}</small></header>
      <p dir="auto">${escape(text)}</p>${id ? `<small>Event · ${escape(id)}</small>` : ""}</article></li>`;
  }).join('');
  return `<!doctype html><html lang="zh-CN"><head>
<meta charset="utf-8"><meta name="color-scheme" content="only dark">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Cross-Agent · 讨论串快照</title><style>
:root{color-scheme:only light;--paper:#f5f7fb;--card:white;--ink:#172844;--sub:#516383;--line:#dbe3f0}
@media(prefers-color-scheme:dark){:root{color-scheme:only dark;--paper:#101523;--card:#182032;--ink:#eef4ff;--sub:#aec2e2;--line:#34425a}}
body{background:var(--paper);color:var(--ink);font:16px/1.6 system-ui,sans-serif;margin:0}
main{max-width:760px;margin:auto;padding:5vw;overflow-wrap:anywhere}
aside,small,footer{color:var(--sub);font-size:14px}aside{letter-spacing:.1em;font-weight:700}
h1{font-size:clamp(20px,4vw,30px);margin:10px 0}
ol{list-style:none;padding:0;margin:32px 0}li{display:flex;gap:14px;position:relative;padding-bottom:20px}
li:not(:last-child):before{content:"";position:absolute;left:19px;top:40px;bottom:0;border-left:2px solid var(--line)}
.avatar{flex:none;width:40px;height:40px;text-align:center;line-height:40px;border-radius:14px;color:white;font-weight:bold}
.a0{background:#1b5dc1}.a1{background:#087063}.a2{background:#8041b3}.a3{background:#a14425}
article{min-width:0;flex:1;background:var(--card);border:1px solid var(--line);padding:16px;border-radius:0 18px 18px}
header{display:flex;flex-wrap:wrap;justify-content:space-between;gap:6px}bdi{font-weight:700}
p{white-space:pre-wrap;margin:10px 0}article small{font-size:12px}
</style></head><body><main><aside>CROSS-AGENT &nbsp; / &nbsp; OPENAGENTS</aside>
<h1>协作讨论串</h1><small>工作区 ${escape(page.workspaceId)}<br>讨论串 ${escape(page.thread)}</small>
<div>本页共 ${authors.size} 个发言名称 · ${page.messages.length} 条消息${page.next?' · 还有其他消息':''}</div>
<ol>${items}</ol><footer>本地只读快照 · 不会自动更新 · 转发前请核对消息内容和参与者信息</footer>
</main></body></html>`;
}
if (require.main === module) {
  const [dest,...extra] = process.argv.slice(2);
  if (!dest || extra.length || !/\.html$/i.test(dest)) throw Error('Provide a new local .html path');
  const html = render(JSON.parse(fs.readFileSync(0,'utf8').replace(/^\uFEFF/,'')));
  fs.writeFileSync(dest,html,{flag:'wx',mode:0o600});
}
module.exports = {render};
