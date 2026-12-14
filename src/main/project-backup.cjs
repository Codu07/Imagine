'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { zipSync, strToU8 } = require('fflate');

// This is a coordinated logical backup, not a live SQLite/WAL copy. Version 2
// archives fail closed in older/mobile importers that cannot preserve Pi trees.
function projectBackup(service, novelId) {
  if (service.runs.has(novelId)) throw new Error('请先停止生成或等待完成，再备份作品');
  const { store } = service;
  store.syncProject(novelId);
  const book = store.getBook(novelId), files = {};
  const root = store.projects.root(novelId), dataDir = path.dirname(store.file);
  const portable = value => {
    if (typeof value === 'string') return value.replaceAll(root, '.').replaceAll(dataDir, '[Imagine 数据目录]');
    if (Array.isArray(value)) return value.map(portable);
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).filter(([k]) => !['projectPath', 'encryptedKey', 'apiKey', 'deletedAt'].includes(k)).map(([k, v]) => [k, portable(v)]));
    return value;
  };
  const clean = portable(book);
  // Old pending journal entries are obsolete once the current files are synced.
  if (clean.piOperations) clean.piOperations = clean.piOperations.filter(op => op.status !== 'pending');
  for (const d of clean.documents) files[d.path] = strToU8(d.content);
  for (const meta of book.sessions.filter(s => s.engine === 'pi' && s.piFile)) {
    if (path.basename(meta.piFile) !== meta.piFile) throw new Error('会话文件关联无效');
    const file = path.join(dataDir, 'pi', 'sessions', novelId, meta.piFile);
    if (!fs.existsSync(file) && !meta.piHasConversation && !book.messages.some(m => m.sessionId === meta.id && m.piEntryId)) {
      const pending = clean.sessions.find(s => s.id === meta.id); delete pending.piFile; delete pending.piId;
      continue;
    }
    if (!fs.existsSync(file) || fs.lstatSync(file).isSymbolicLink()) throw new Error('会话文件缺失，未导出不完整备份');
    const entries = fs.readFileSync(file, 'utf8').trimEnd().split('\n').map(line => portable(JSON.parse(line)));
    for (const entry of entries) if (entry.type === 'session') { entry.cwd = '.'; delete entry.parentSession; }
    files['.imagine/pi-sessions/' + meta.piFile] = strToU8(entries.map(e => JSON.stringify(e)).join('\n') + '\n');
  }
  files['.imagine/project.json'] = strToU8(JSON.stringify({ version: 3, book: clean }));
  files['manifest.json'] = strToU8(JSON.stringify({ formatVersion: 2, sourceVersion: 'Imagine Desktop Pi 1', exportedAt: new Date().toISOString(),
    files: Object.entries(files).map(([file, bytes]) => ({ path: file, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') })) }));
  return zipSync(files, { level: 6 });
}
module.exports = { projectBackup };
