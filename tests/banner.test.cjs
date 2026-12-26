const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const read=file=>fs.readFileSync(path.join(__dirname,'..',file),'utf8');

test('Both READMEs use the same self-contained SVG banner',()=>{
  const svg=read('assets/banner.svg');
  for(const name of ['README.md','README.en.md']){
    const banner = read(name).match(/^!\[[^\n]+\]\(([^)]+)\)/);
    assert.equal(banner?.[1], "https://cdn.jsdelivr.net/gh/HuaHua-Technophile/Cross-Agent@main/assets/banner.svg");
  }
  const icons={
    'astudio':'01e2696f2c29d99a6ec3b113072393dc9520cf6cad3523d7b710b4ce96ac8345',
    'codearts':'35b229cce23c4df933435965876b9e105b3f767099216fffaac97a7e555ca650',
    'doubao':'e74459d62cfcc5bc1c5ba42e8bdf55fb607c278b1678323c95aa079247937d07',
    'raccoon':'f6def255c7afd6c064b2b709618227652b0ccb8503f2cbaa6b4e6e9167099422',
    'trae':'9628b260bb2ee441d827a024ffeef8a1f57c37c1badfaec36b97dccfda12f938',
    'workbuddy':'a1bf6fd7b2e495acf90038e29ed7253489ab951fba06a51636bf058a001d64c4',
    'qwenwork':'44e9c1190e47f225088e7d020af3c84899ccc361d7bdd2509b91945dd5a9f91f'
  };
  let unverified=svg;
  for(const [id,expected] of Object.entries(icons)){
    const tile=svg.split('<g id="icon-'+id+'"')[1].split('<g id="icon-')[0];
    const match=tile.match(/<image x="-33" y="-53" width="66" height="66" xlink:href="data:image\/png;base64,([a-zA-Z0-9+/=]+)"\/>/);
    assert.ok(match,id);
    const bytes=Buffer.from(match[1],'base64');
    assert.equal(require('node:crypto').createHash('sha256').update(bytes).digest('hex'),expected);
    unverified=unverified.replace(match[0],'');
  }
  assert.doesNotMatch(unverified,/<(?:image|script|foreignObject|text|font)\b|data:|@import|onload=|href="(?!#)/i);
  assert.match(svg,/viewBox="0 0 1600 540"/);
  assert.match(svg,/Copyright \(c\) 2023 LobeHub/);
  assert.equal([...svg.matchAll(/xlink:href="#card"/g)].length,11);
  assert.match(svg,/<title>豆包<\/title>/);
  assert.doesNotMatch(svg,/workbuddy-station|raccoon-station/);
  const names=["ChatGPT","Antigravity","Claude Desktop","Grok Build","WorkBuddy","Trae CN","AStudio","CodeArts Agent","商汤小浣熊","千问办公","豆包"];
  assert.doesNotMatch(svg,/geminicli|claudecode|Gemini CLI|Claude Code/i);
  const positions=[...svg.matchAll(/<g id="icon-[^"]+" transform="translate\(\d+ (\d+)\)"/g)].map(m=>Number(m[1]));
  assert.deepEqual(positions,[115,115,115,115,270,270,270,270,425,425,425]);
  assert.deepEqual([...svg.matchAll(/<title>([^<]+)<\/title>/g)].map(m=>m[1]),names);
  const ids=[...svg.matchAll(/\bid="([^"]+)"/g)].map(m=>m[1]);
  assert.equal(new Set(ids).size,ids.length);
  for(const [,id] of svg.matchAll(/(?:href="#|url\(#)([^")]+)/g))assert.ok(ids.includes(id),'Missing SVG reference '+id);
  assert.equal(ids.filter(id=>id.startsWith('icon-')).length,11);
  for(const id of ['wordmark','symbol','icon-workbuddy','icon-raccoon','icon-doubao'])assert.ok(ids.includes(id));
});
