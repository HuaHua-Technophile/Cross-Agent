'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {render} = require('../integrations/openagents/view.cjs');
test('thread snapshot escapes all input, drops metadata and indicates pagination', () => {
  const page = {workspaceId:'<svg>',thread:'</title>',next:'secret', messages:[
    {sender:'<img>',text:'</p><script>alert(1)</script>',timestamp:'<iframe>',credential:'secret'},
    {sender:'reviewer',text:'通过'}
  ]};
  const html = render(page);
  assert.doesNotMatch(html,/<(?:svg|script|img|iframe)|secret/);
  assert.match(html,/&lt;script&gt;/);
  assert.match(html,/2 个发言名称 · 2 条消息 · 还有其他消息/);
  assert.match(html,/default-src 'none'/);
  assert.throws(()=>render({...page,messages:[{}]}));
});
