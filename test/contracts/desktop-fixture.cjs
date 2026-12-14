'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Store } = require('../../src/main/store.cjs');

function desktopWorkspace(t, name) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'imagine-' + name + '-')));
  const cleanup = [];
  // Node runs after hooks in registration order. Close watchers and every
  // reopened SQLite store before removing the directory that owns them.
  t.after(() => {
    for (const close of cleanup.reverse()) close();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  });
  function openStore(directory = dir) {
    const store = new Store(directory);
    cleanup.push(() => {
      if (store.database.db.isOpen !== false) store.close();
    });
    return store;
  }
  return { dir, openStore, onCleanup: close => cleanup.push(close) };
}

// Directory junctions exercise real link traversal without requiring the
// Windows privilege for creating symbolic links.
function linkDirectory(target, link) {
  fs.symlinkSync(target, link, process.platform === 'win32' ? 'junction' : 'dir');
}

module.exports = { desktopWorkspace, linkDirectory };
