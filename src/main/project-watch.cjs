'use strict';
const fs = require('node:fs');
const path = require('node:path');
// Native notifications are coalesced; the periodic scan also recovers missed events
// and disconnected/reconnected external volumes.
class ProjectWatch {
  constructor(store, notify, interval = 3000) {
    this.store = store; this.notify = notify; this.watchers = new Map(); this.pending = new Map(); this.errors = new Map();
    this.timer = setInterval(() => this.scan(), interval); this.timer.unref();
    this.scan();
  }
  sync(id) {
    try {
      const before = this.store.getBookRevision(id);
      this.store.syncProject(id);
      const recovered = this.errors.delete(id); this.store.syncErrors.delete(id);
      if (recovered || this.store.getBookRevision(id) !== before) this.notify({ type: 'files-changed', novelId: id });
    } catch (e) {
      this.store.syncErrors.set(id, '作品目录同步失败：' + e.message);
      if (this.errors.get(id) !== e.message) { this.errors.set(id, e.message); this.notify({ type: 'files-error', novelId: id, message: '作品文件同步失败：' + e.message }); }
    }
  }
  scan() {
    const active = this.store.state.novels.filter(b => !b.deletedAt);
    for (const [id, entry] of this.watchers) if (!active.some(b => b.id === id && (b.projectPath || this.store.projects.root(id)) === entry.root)) { entry.watcher.close(); this.watchers.delete(id); }
    for (const b of active) {
      if (!this.watchers.has(b.id)) try {
        const root = this.store.projects.root(b.id);
        const watcher = fs.watch(root, { recursive: true }, (_event, name) => {
          const file = name?.split(path.sep).join('/');
          if (file?.startsWith('.imagine/') || file?.includes('.imagine-')) return;
          this.store.invalidateFileCache(b.id, file);
          clearTimeout(this.pending.get(b.id));
          this.pending.set(b.id, setTimeout(() => { this.pending.delete(b.id); if (this.store.state.novels.some(n => n.id === b.id && !n.deletedAt)) this.sync(b.id); }, 350));
        });
        watcher.on('error', () => { watcher.close(); this.watchers.delete(b.id); });
        watcher.unref(); this.watchers.set(b.id, { root, watcher });
      } catch { /* Periodic scan remains available when native watching is unavailable. */ }
      this.sync(b.id);
    }
    if (this.store.projectErrors.size) this.store.saveProjectMetadata();
  }
  close() { clearInterval(this.timer); for (const { watcher } of this.watchers.values()) watcher.close(); for (const timer of this.pending.values()) clearTimeout(timer); }
}
module.exports = { ProjectWatch };
