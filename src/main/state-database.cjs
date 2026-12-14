'use strict';
const fs = require('node:fs');
const { createHash } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const BOOK_FIELDS = ['sessions', 'documents', 'messages', 'history', 'agentRuns', 'messageRevisions', 'piOperations'];
const RUN_FIELDS = ['steps', 'receipts', 'transcript'];
const omit = (value, fields) => Object.fromEntries(Object.entries(value).filter(([key]) => !fields.includes(key)));
const envelope = (value, fields) => ({ value: omit(value, fields), collections: fields.filter(key => Object.hasOwn(value, key)) });
const idOf = (value, index) => String(value.id || value.messageId || index);

// A durable transaction updates only changed entities. Immutable blobs share
// repeated transcript/history data without changing the in-memory domain shape.
class StateDatabase {
  constructor(file, { readOnly = false } = {}) {
    if (fs.existsSync(file) && fs.lstatSync(file).isSymbolicLink()) throw new Error('数据文件不能是符号链接');
    this.file = file;
    this.db = new DatabaseSync(file, { readOnly });
    if (!readOnly) fs.chmodSync(file, 0o600);
    this.db.exec('PRAGMA busy_timeout=3000; PRAGMA foreign_keys=ON;');
    if (!readOnly) this.db.exec(`PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL;
      CREATE TABLE IF NOT EXISTS format(version INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS blobs(hash TEXT PRIMARY KEY, json TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS records(book TEXT NOT NULL, kind TEXT NOT NULL, id TEXT NOT NULL,
        position INTEGER NOT NULL, hash TEXT NOT NULL REFERENCES blobs(hash), PRIMARY KEY(book,kind,id));
      CREATE INDEX IF NOT EXISTS records_hash ON records(hash);
      CREATE TABLE IF NOT EXISTS ui(key TEXT PRIMARY KEY, value TEXT NOT NULL);`);
    const format = this.db.prepare('SELECT version FROM format').get();
    if (format && ![1, 2].includes(format.version)) { this.db.close(); throw new Error('数据库版本不兼容'); }
    if (!format && readOnly) { this.db.close(); throw new Error('数据库没有有效的格式版本'); }
    if (!format) this.db.prepare('INSERT INTO format VALUES (1)').run();
    this.formatVersion = format?.version || 1;
    this.readHash = this.db.prepare('SELECT hash,position FROM records WHERE book=? AND kind=? AND id=?');
    this.putBlob = this.db.prepare('INSERT OR IGNORE INTO blobs VALUES (?,?)');
    this.putRow = this.db.prepare('INSERT INTO records VALUES (?,?,?,?,?) ON CONFLICT(book,kind,id) DO UPDATE SET position=excluded.position,hash=excluded.hash');
    this.removeRow = this.db.prepare('DELETE FROM records WHERE book=? AND kind=? AND id=?');
    this.gc = this.db.prepare('DELETE FROM blobs WHERE hash=? AND NOT EXISTS (SELECT 1 FROM records WHERE hash=?)');
  }
  hasState() { return !!this.readHash.get('', 'root', 'state'); }
  writeUi(key, value) { this.db.prepare('INSERT INTO ui VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key, JSON.stringify(value)); }
  readUi(key) { const row = this.db.prepare('SELECT value FROM ui WHERE key=?').get(key); return row ? JSON.parse(row.value) : null; }
  commit(state, previous = null) {
    const needsPi = state.novels.some(b => b.sessions?.some(s => s.engine === 'pi' || s.archivedAt));
    if (needsPi && this.formatVersion === 1 && this.hasState()) {
      const backup = this.file + '.pre-pi.bak';
      if (!fs.existsSync(backup)) { this.db.exec("VACUUM INTO '" + backup.replaceAll("'", "''") + "'"); fs.chmodSync(backup, 0o600); }
    }
    const stale = new Set(); let written = 0;
    const put = (book, kind, id, position, value) => {
      const json = JSON.stringify(value), hash = createHash('sha256').update(json).digest('hex');
      const old = this.readHash.get(book, kind, id);
      if (old?.hash === hash && old.position === position) return;
      this.putBlob.run(hash, json); this.putRow.run(book, kind, id, position, hash); written++;
      if (old && old.hash !== hash) stale.add(old.hash);
    };
    const remove = (book, kind, id) => {
      const old = this.readHash.get(book, kind, id);
      if (old) { stale.add(old.hash); this.removeRow.run(book, kind, id); written++; }
    };
    const collection = (book, kind, now = [], before = [], visit = null, key = idOf) => {
      if (now === before) return;
      const old = new Map(before.map((value, index) => [key(value, index), { value, index }]));
      now.forEach((value, index) => {
        const id = key(value, index), prior = old.get(id);
        if (visit) visit(id, value, prior?.value, index, prior?.index);
        else if (value !== prior?.value || index !== prior?.index) put(book, kind, id, index, value);
        old.delete(id);
      });
      for (const [id, prior] of old) { if (visit) visit(id, null, prior.value, prior.index, prior.index); else remove(book, kind, id); }
    };
    this.db.exec('BEGIN IMMEDIATE');
    try {
      if (needsPi) this.db.exec('UPDATE format SET version=2');
      if (!previous) {
        for (const row of this.db.prepare('SELECT DISTINCT hash FROM records').all()) stale.add(row.hash);
        this.db.exec('DELETE FROM records');
      }
      put('', 'root', 'state', 0, omit(state, ['novels']));
      collection('', 'books', state.novels, previous?.novels, (bookId, book, old, position, oldPosition) => {
        if (!book) {
          for (const row of this.db.prepare('SELECT hash FROM records WHERE book=?').all(bookId)) stale.add(row.hash);
          this.db.prepare('DELETE FROM records WHERE book=?').run(bookId); remove('', 'books', bookId); return;
        }
        if (book === old && position === oldPosition) return;
        put('', 'books', bookId, position, envelope(book, BOOK_FIELDS));
        for (const field of BOOK_FIELDS.filter(f => !['agentRuns', 'history'].includes(f))) collection(bookId, field, book[field], old?.[field]);
        collection(bookId, 'history', book.history, old?.history, (id, item, prior, index, priorIndex) => {
          if (!item) { for (const kind of ['history', 'snapshots', 'changes']) remove(bookId, kind, id); return; }
          if (item === prior && index === priorIndex) return;
          put(bookId, 'history', id, index, envelope(item, ['snapshot', 'changes']));
          for (const [field, kind] of [['snapshot', 'snapshots'], ['changes', 'changes']]) {
            if (!Object.hasOwn(item, field)) remove(bookId, kind, id);
            else if (item[field] !== prior?.[field]) put(bookId, kind, id, 0, item[field]);
          }
        });
        collection(bookId, 'runs', book.agentRuns, old?.agentRuns, (id, run, prior, index, priorIndex) => {
          if (run === prior && index === priorIndex) return;
          if (run) put(bookId, 'runs', id, index, envelope(run, RUN_FIELDS)); else remove(bookId, 'runs', id);
          for (const field of ['steps', 'transcript']) collection(bookId, 'run_' + field, run?.[field], prior?.[field], null, (_value, i) => JSON.stringify([id, i]));
          const receipts = run?.receipts || {}, oldReceipts = prior?.receipts || {};
          if (receipts !== oldReceipts) {
            for (const [call, receipt] of Object.entries(receipts)) if (receipt !== oldReceipts[call]) put(bookId, 'receipts', JSON.stringify([id, call]), 0, receipt);
            for (const call of Object.keys(oldReceipts)) if (!Object.hasOwn(receipts, call)) remove(bookId, 'receipts', JSON.stringify([id, call]));
          }
        });
      });
      for (const hash of stale) this.gc.run(hash, hash);
      this.writeUi('activeSessions', Object.fromEntries(state.novels.map(b => [b.id, b.activeSessionId])));
      this.db.exec('COMMIT'); this.lastWrittenRows = written; if (needsPi) this.formatVersion = 2;
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  load() {
    this.db.exec('BEGIN');
    try { const state = this.readState(); this.db.exec('COMMIT'); return state; }
    catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  readState() {
    if (!this.hasState()) return null;
    const rows = this.db.prepare('SELECT r.*,b.json FROM records r JOIN blobs b ON b.hash=r.hash ORDER BY position').all();
    if (rows.length !== this.db.prepare('SELECT count(*) AS n FROM records').get().n) throw new Error('数据库记录不完整，未覆盖现有数据');
    const groups = new Map();
    for (const row of rows) {
      const key = JSON.stringify([row.book, row.kind]);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push({ id: row.id, value: JSON.parse(row.json) });
    }
    const get = (book, kind) => groups.get(JSON.stringify([book, kind])) || [];
    const state = get('', 'root')[0].value; state.novels = [];
    for (const row of get('', 'books')) {
      const { value: book, collections } = row.value; state.novels.push(book);
      for (const field of collections) book[field] = get(row.id, field === 'agentRuns' ? 'runs' : field).map(r => r.value);
      const snapshots = new Map(get(row.id, 'snapshots').map(r => [r.id, r.value]));
      const changes = new Map(get(row.id, 'changes').map(r => [r.id, r.value]));
      if (book.history) book.history = book.history.map(({ value, collections }) => {
        if (collections.includes('snapshot')) value.snapshot = snapshots.get(value.id) || [];
        if (collections.includes('changes')) value.changes = changes.get(value.id) || [];
        return value;
      });
      const parts = {};
      for (const field of RUN_FIELDS) {
        parts[field] = new Map();
        for (const part of get(row.id, field === 'receipts' ? 'receipts' : 'run_' + field)) {
          const [runId, index] = JSON.parse(part.id);
          if (!parts[field].has(runId)) parts[field].set(runId, field === 'receipts' ? {} : []);
          parts[field].get(runId)[index] = part.value;
        }
      }
      if (book.agentRuns) book.agentRuns = book.agentRuns.map(({ value, collections }) => {
        const id = value.id || value.messageId;
        for (const field of collections) value[field] = parts[field].get(id) || (field === 'receipts' ? {} : []);
        return value;
      });
    }
    const selections = this.readUi('activeSessions') || {};
    for (const book of state.novels) if (book.sessions?.some(s => s.id === selections[book.id])) book.activeSessionId = selections[book.id];
    return state;
  }
  close() { this.db.close(); }
}
module.exports = { StateDatabase };
