'use strict';
(function (root) {
  const storageKey = 'imagine.appearance.v1';
  const defaults = Object.freeze({ theme: 'dark' });
  function normalize(value) {
    const input = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
    return { theme: ['dark', 'light', 'github-light', 'github-dark', 'system'].includes(input.theme) ? input.theme : defaults.theme };
  }
  function createController({ document, storage, media }) {
    let value, saved;
    try { saved = JSON.parse(storage.getItem(storageKey)); } catch { /* Use defaults for invalid or unavailable storage. */ }
    value = normalize(saved);
    const persist = () => {
      try { storage.setItem(storageKey, JSON.stringify(value)); return true; }
      catch { return false; }
    };
    // Discard retired font preferences while retaining the chosen theme.
    if (saved && ['uiSize', 'chatSize', 'documentSize', 'typographyVersion'].some(key => Object.hasOwn(saved, key))) persist();
    const apply = () => {
      document.documentElement.dataset.theme = value.theme === 'system' ? (media.matches ? 'dark' : 'light') : value.theme;
    };
    const update = patch => {
      value = normalize({ ...value, ...patch });
      const saved = persist();
      apply();
      return { saved, value: { ...value } };
    };
    media.addEventListener('change', apply);
    apply();
    return { defaults, get: () => ({ ...value }), update, reset: () => update(defaults) };
  }
  if (typeof module === 'object' && module.exports) module.exports = { defaults, normalize, createController, storageKey };
  if (root.document) {
    // Access to localStorage itself can fail. Keep appearance usable for this session.
    const storage = { getItem: key => root.localStorage.getItem(key), setItem: (key, value) => root.localStorage.setItem(key, value) };
    root.ImagineAppearance = createController({ document: root.document, storage, media: root.matchMedia('(prefers-color-scheme: dark)') });
  }
})(typeof window === 'object' ? window : globalThis);
