const { test } = require('node:test');
const assert = require('node:assert/strict');
const { defaults, normalize, createController, storageKey } = require('../src/renderer/appearance.js');

function fixture(raw = null, failSave = false) {
  const values = new Map([[storageKey, raw]]), properties = new Map();
  const storage = { getItem: key => values.get(key), setItem(key, value) { if (failSave) throw new Error('Storage unavailable'); values.set(key, value); } };
  let onChange;
  const media = { matches: false, addEventListener: (_name, callback) => { onChange = callback; } };
  const document = { documentElement: { dataset: {}, style: { setProperty: (key, value) => properties.set(key, value) } } };
  const create = () => createController({ document, storage, media });
  return { values, properties, document, create, controller: create(), setSystemDark(dark) { media.matches = dark; onChange(); } };
}

test('Appearance tolerates missing and malformed preferences and ignores retired font sizes', () => {
  for (const raw of [null, '{broken', '[]', 'null', '12']) assert.deepEqual(fixture(raw).controller.get(), defaults);
  assert.deepEqual(normalize({ theme: 'unknown', uiSize: 50, chatSize: -4, documentSize: NaN }), defaults);
  assert.deepEqual(normalize({ theme: 'light', uiSize: '18', chatSize: 18.6, documentSize: Infinity }), { theme: 'light' });
});

test('Theme changes persist without reintroducing font preferences or style overrides', () => {
  const f = fixture();
  f.controller.update({ uiSize: 18 });
  f.controller.update({ chatSize: 22, documentSize: 28, theme: 'light' });
  assert.equal(f.properties.size, 0);
  assert.equal(f.document.documentElement.dataset.theme, 'light');
  assert.deepEqual(f.create().get(), { theme: 'light' });
  assert.deepEqual(JSON.parse(f.values.get(storageKey)), { theme: 'light' });
  const copy = f.controller.get(); copy.theme = 'dark';
  assert.equal(f.controller.get().theme, 'light');
});

test('Old default and customized sizes are removed on load while the selected theme survives', () => {
  for (const old of [
    { theme: 'github-dark', uiSize: 14, chatSize: 15, documentSize: 16 },
    { theme: 'light', uiSize: 18, chatSize: 24, documentSize: 28, typographyVersion: 2 }
  ]) {
    const f = fixture(JSON.stringify(old));
    assert.deepEqual(f.controller.get(), { theme: old.theme });
    assert.deepEqual(JSON.parse(f.values.get(storageKey)), { theme: old.theme });
    assert.deepEqual(f.create().get(), { theme: old.theme });
    assert.equal(f.properties.size, 0);
    const unavailable = fixture(JSON.stringify(old), true);
    assert.deepEqual(unavailable.controller.get(), { theme: old.theme });
    assert.equal(unavailable.properties.size, 0);
  }
});

test('System theme follows changes without overwriting the saved selection; explicit themes stay fixed', () => {
  const f = fixture();
  f.controller.update({ theme: 'system' });
  assert.equal(f.document.documentElement.dataset.theme, 'light');
  const saved = f.values.get(storageKey);
  f.setSystemDark(true);
  assert.equal(f.document.documentElement.dataset.theme, 'dark');
  assert.equal(f.values.get(storageKey), saved);
  f.controller.update({ theme: 'light' });
  f.setSystemDark(true);
  assert.equal(f.document.documentElement.dataset.theme, 'light');
  f.controller.update({ theme: 'dark' });
  f.setSystemDark(false);
  assert.equal(f.document.documentElement.dataset.theme, 'dark');
});

test('Reset restores and persists all defaults; unavailable storage still allows session changes', () => {
  const f = fixture(JSON.stringify({ theme: 'light', uiSize: 18, chatSize: 24, documentSize: 28 }));
  assert.equal(f.controller.reset().saved, true);
  assert.deepEqual(f.create().get(), defaults);
  const unavailable = fixture(null, true);
  const result = unavailable.controller.update({ chatSize: 20, theme: 'light' });
  assert.equal(result.saved, false);
  assert.equal(unavailable.properties.size, 0);
  assert.equal(unavailable.document.documentElement.dataset.theme, 'light');
});

test('GitHub themes persist independently of system changes after retiring font settings', () => {
  const f = fixture(JSON.stringify({ theme: 'dark', uiSize: 16, chatSize: 20, documentSize: 24 }));
  for (const theme of ['github-light', 'github-dark']) {
    const result = f.controller.update({ theme });
    assert.equal(result.saved, true);
    assert.deepEqual(fixture(f.values.get(storageKey)).controller.get(), { theme });
    f.setSystemDark(true); f.setSystemDark(false);
    assert.equal(f.document.documentElement.dataset.theme, theme);
  }
  f.controller.update({ theme: 'system' });
  assert.equal(f.document.documentElement.dataset.theme, 'light');
  f.setSystemDark(true);
  assert.equal(f.document.documentElement.dataset.theme, 'dark');
  f.controller.reset();
  assert.deepEqual(f.create().get(), defaults);
});
