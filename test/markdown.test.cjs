const { test } = require('node:test');
const assert = require('node:assert/strict');
const { render } = require('../src/renderer/markdown.js');
test('Markdown renders headings, nested lists, quote, inline styles, fences and tables', () => {
  const html = render('# 标题\n段落 **粗体** *斜体* ~~删除~~ `代码`\n\n1. 第一项\n   - 子项\n2. 第二项\n\n> 引用\n\n```js\nconst a = 1;\n```\n\n| 人物 | 动机 |\n| --- | --- |\n| 林深 | 寻找记忆 |');
  for (const tag of ['h1', 'strong', 'em', 's', 'ol', 'ul', 'blockquote', 'pre', 'table', 'th', 'td']) assert.ok(html.includes('<' + tag), tag);
});
test('Untrusted Markdown cannot inject HTML, scripts, images or navigation', () => {
  const html = render('<script>alert(1)</script>\n<img src=x onerror=alert(1)>\n\n[x](javascript:alert%281%29)\n\n![tracking](https://example.com/pixel)\n\n[链接](https://example.com)\n\n```\"><img src=x>\n<script>\n```');
  assert.doesNotMatch(html, /<(script|img|iframe|a)\b/);
  assert.match(html, /&lt;script&gt;/); assert.match(html, /markdown-link/);
});
test('Partial streaming Markdown remains renderable through each prefix', () => {
  const content = '# 标题\n\n**强调**\n\n```txt\n一段内容\n```\n\n| A | B |\n|---|---|\n| 一 | 二 |';
  for (let i = 0; i <= content.length; i++) assert.equal(typeof render(content.slice(0, i)), 'string');
});
