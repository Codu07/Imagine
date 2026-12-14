'use strict';
const { isDraft, current } = require('immer');
// Domain transactions may use copy-on-write drafts on desktop or plain objects
// on mobile. structuredClone itself cannot accept Proxy objects.
function plain(value, seen = new Map()) {
  if (!value || typeof value !== 'object') return value;
  if (isDraft(value)) value = current(value);
  if (seen.has(value)) return seen.get(value);
  const copy = Array.isArray(value) ? [] : {};
  seen.set(value, copy);
  for (const key of Object.keys(value)) copy[key] = plain(value[key], seen);
  return copy;
}
module.exports = value => {
  const snapshot = isDraft(value) ? current(value) : value;
  try { return structuredClone(snapshot); }
  catch (error) {
    if (error.name !== 'DataCloneError') throw error;
    // filter/map can produce a plain array whose elements are draft proxies.
    return plain(snapshot);
  }
};
