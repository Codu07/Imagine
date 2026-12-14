const { test } = require('node:test');
const assert = require('node:assert/strict');
const { normalize, dimensions } = require('../src/renderer/layout.js');

test('Invalid saved layout falls back to defaults; valid dimensions are bounded', () => {
  for (const input of [null, [], 12, 'bad', { sidebar: NaN, chatRatio: Infinity }, { sidebar: '250' }]) {
    assert.deepEqual(normalize(input), { sidebar: null, chatRatio: null, previewOpen: true });
  }
  assert.deepEqual(normalize({ sidebar: 9999, chatRatio: -1 }), { sidebar: 420, chatRatio: .05, previewOpen: true });
  assert.equal(normalize({ previewOpen: false }).previewOpen, false);
  assert.equal(normalize({ previewOpen: 'false' }).previewOpen, true);
});

test('Desktop widths keep both editing panels usable, including the smallest native window', () => {
  for (const width of [901, 920, 1024, 1180, 1280, 1480, 1920, 3840]) {
    for (const sidebar of [null, 180, 420]) {
      for (const chatRatio of [null, .05, .5, .95]) {
        const size = dimensions({ sidebar, chatRatio }, width);
        assert.ok(size.sidebar >= 180 && size.sidebar <= 420);
        assert.ok(size.chat >= 320 && size.available - size.chat >= 320);
        assert.equal(size.sidebar + size.available, width);
      }
    }
  }
});

test('Temporary window constraints do not overwrite the preferred sidebar width or panel ratio', () => {
  const preferred = normalize({ sidebar: 400, chatRatio: .7 });
  const wide = dimensions(preferred, 1920), narrow = dimensions(preferred, 920);
  assert.equal(wide.sidebar, 400);
  assert.equal(wide.chat / wide.available, .7);
  assert.equal(narrow.sidebar, 280);
  assert.equal(narrow.chat, 320);
  assert.deepEqual(dimensions(preferred, 1920), wide);
  assert.deepEqual(preferred, { sidebar: 400, chatRatio: .7, previewOpen: true });
});
