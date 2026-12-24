const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const read=file=>fs.readFileSync(path.join(__dirname,'..',file),'utf8');

test('Both READMEs use the same self-contained vector illustration',()=>{
  const svg=read('assets/banner.svg');
  for(const name of ['README.md','README.en.md']){
    assert.match(read(name),/^!\[.+\]\(assets\/banner\.svg\)/);
  }
  assert.doesNotMatch(svg,/<(?:image|script|foreignObject|text|font)\b|data:|@import|onload=|href="(?!#)/i);
  assert.match(svg,/viewBox="0 0 1600 540"/);
  assert.match(svg,/Copyright \(c\) 2023 LobeHub/);
  assert.equal([...svg.matchAll(/xlink:href="#card"/g)].length,16);
  assert.match(svg,/<title>豆包<\/title>/);
  assert.doesNotMatch(svg,/workbuddy-station|raccoon-station/);
  const ids=[...svg.matchAll(/\bid="([^"]+)"/g)].map(m=>m[1]);
  assert.equal(new Set(ids).size,ids.length);
  for(const [,id] of svg.matchAll(/(?:href="#|url\(#)([^")]+)/g))assert.ok(ids.includes(id),'Missing SVG reference '+id);
  assert.equal(ids.filter(id=>id.startsWith('icon-')).length,16);
  for(const id of ['wordmark','symbol','icon-workbuddy-color','icon-raccoon','icon-doubao-color'])assert.ok(ids.includes(id));
});
