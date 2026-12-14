const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Store } = require('../src/main/store.cjs');
function fixture(t) { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imagine-files-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true })); const store = new Store(dir); const book = store.getBook(store.state.novels[0].id); const messageId = store.startMessage({ novelId: book.id, text: '修改', runId: 'test' }); store.initRun(book.id, messageId, 'openai', [{ role: 'user', content: '修改' }]); return { store, dir, book, messageId }; }
let serial = 0;
function invoke(f, name, input, observed = f.store.getBook(f.book.id).documents, id = 'call-' + ++serial) { return f.store.executeTool(f.book.id, f.messageId, { id, name, arguments: JSON.stringify(input) }, observed); }
test('Write creates directories and overwrites physical files; Edit matches exactly and Read returns current content', t => {
  const f = fixture(t), file = '资料/人物/林深.md';
  assert.equal(invoke(f, 'Write', { file_path: file, content: '旧内容' }).success, true);
  assert.equal(invoke(f, 'Write', { file_path: file, content: '全新内容' }).success, true);
  assert.equal(invoke(f, 'Edit', { file_path: file, old_string: '全新', new_string: '替换' }).success, true);
  assert.equal(fs.readFileSync(path.join(f.dir, 'projects', f.book.id, file), 'utf8'), '替换内容');
  assert.equal(invoke(f, 'Read', { file_path: file }).content, '替换内容');
  const listed = invoke(f, 'List', {}); assert.match(listed.tree, /人物/); assert.ok(listed.entries.some(e => e.path === file && e.type === 'file'));
});
test('Edit failure never changes file, and overlapping matches are rejected', t => {
  const f = fixture(t), file = f.book.documents[0].path; invoke(f, 'Write', { file_path: file, content: 'aaaa' });
  for (const old_string of ['', 'missing', 'aa']) { const result = invoke(f, 'Edit', { file_path: file, old_string, new_string: 'BAD' }); assert.equal(result.success, false); }
  assert.equal(invoke(f, 'Read', { file_path: file }).content, 'aaaa');
});
test('sandbox denies traversal, absolute paths, case collisions and symlinks', t => {
  const f = fixture(t);
  for (const file of ['../secret', '/tmp/outside', 'a/../../b', 'a\\b', 'a//b', 'C:/a']) assert.equal(invoke(f, 'Write', { file_path: file, content: 'bad' }).success, false);
  invoke(f, 'Write', { file_path: 'Notes/A.md', content: 'ok' });
  assert.equal(invoke(f, 'Write', { file_path: 'notes/A.md', content: 'bad' }).success, false);
  const outside = path.join(f.dir, 'outside'); fs.mkdirSync(outside); fs.writeFileSync(path.join(outside, 'secret'), 'private');
  fs.symlinkSync(outside, path.join(f.dir, 'projects', f.book.id, 'link'));
  assert.equal(invoke(f, 'Read', { file_path: 'link/secret' }).success, false);
  assert.equal(invoke(f, 'Write', { file_path: 'link/secret', content: 'bad' }).success, false);
  assert.equal(fs.readFileSync(path.join(outside, 'secret'), 'utf8'), 'private');
  assert.ok(invoke(f, 'List', {}).entries.some(e => e.type === 'symlink' && !e.accessible));
});
test('receipt is idempotent and edits to different documents persist without snapshots', t => {
  const f = fixture(t), doc = f.book.documents[0], other = f.book.documents[1];
  const call = { id: 'same-id', name: 'Write', arguments: JSON.stringify({ file_path: doc.path, content: 'changed' }) };
  const result = f.store.executeTool(f.book.id, f.messageId, call, f.book.documents);
  assert.deepEqual(f.store.executeTool(f.book.id, f.messageId, call, f.book.documents), result);
  assert.deepEqual(f.store.getBook(f.book.id).history, []);
  invoke(f, 'Write', { file_path: other.path, content: '其他文档' });
  assert.equal(f.store.projects.read(f.book.id, doc.path), 'changed'); assert.equal(f.store.projects.read(f.book.id, other.path), '其他文档');
  const reopened = new Store(f.dir); assert.equal(reopened.getRun(f.book.id, f.messageId).receipts['same-id'].success, true);
});
test('stale writes are rejected; Read imports external edits and allows recovery', t => {
  const f = fixture(t), doc = f.book.documents[0];
  fs.writeFileSync(path.join(f.dir, 'projects', f.book.id, doc.path), '外部修改');
  assert.equal(invoke(f, 'Write', { file_path: doc.path, content: 'bad' }, f.book.documents).success, false);
  const read = invoke(f, 'Read', { file_path: doc.path }); assert.equal(read.content, '外部修改');
  assert.equal(invoke(f, 'Edit', { file_path: doc.path, old_string: '外部', new_string: '同步' }, [read.observation]).success, true);
});
test('disk commit failure rolls back files and does not create a successful receipt', t => {
  const f = fixture(t), doc = f.book.documents[0], original = f.store.persist.bind(f.store); let attempts = 0;
  f.store.persist = state => { if (++attempts === 1) throw new Error('disk full'); return original(state); };
  const result = invoke(f, 'Write', { file_path: doc.path, content: 'lost' });
  assert.equal(result.success, false); assert.equal(f.store.projects.read(f.book.id, doc.path), doc.content); assert.equal(f.store.getBook(f.book.id).history.length, 0);
});
test('crash journal restores uncommitted files and replays committed files', t => {
  const f = fixture(t), doc = f.book.documents[0];
  const journal = { id: 'transaction', files: [{ novelId: f.book.id, path: doc.path, before: doc.content, after: 'new' }] };
  fs.writeFileSync(f.store.journal, JSON.stringify(journal)); f.store.projects.write(f.book.id, doc.path, 'new');
  const recovered = new Store(f.dir); assert.equal(recovered.projects.read(f.book.id, doc.path), doc.content);
  const state = recovered.state; state.fileCommit = journal.id; state.novels[0].documents[0].content = 'new'; recovered.persist(state);
  fs.writeFileSync(recovered.journal, JSON.stringify(journal)); const committed = new Store(f.dir); assert.equal(committed.projects.read(f.book.id, doc.path), 'new');
});
test('desktop chapter creation, manual edits and external updates skip history and invalidate stale editors', t => {
  const f = fixture(t), novelId = f.book.id;
  const documentId = f.store.createChapter({ novelId, title: '新章' });
  const doc = f.store.getDocument({ novelId, documentId });
  const save = content => f.store.editDocument({ novelId, documentId, content, expectedRevision: doc.revision });
  save('手动保存');
  assert.throws(() => save('旧编辑器的内容'), /文档已更新/);
  assert.equal(f.store.projects.read(novelId, doc.path), '手动保存');
  f.store.projects.write(novelId, doc.path, '外部修改');
  f.store.syncProject(novelId);
  const book = f.store.database.load().novels[0];
  assert.equal(book.documents.find(d => d.id === documentId).content, '外部修改');
  assert.deepEqual(book.history, []);
  for (const name of ['rollback', 'restore', 'getHistoryDetails']) assert.equal(f.store[name], undefined);
});
test('v0.1 JSON data migrates without losing messages, keys, versions or documents', t => {
  const f = fixture(t), old = structuredClone(f.store.state); delete old.fileProjectsVersion;
  for (const b of old.novels) { delete b.agentRuns; for (const d of b.documents) delete d.path; }
  old.providers = [{ id: 'p', name: 'model', encryptedKey: 'cipher' }];
  f.store.close(); fs.rmSync(path.join(f.dir, 'library.sqlite'));
  fs.rmSync(path.join(f.dir, 'projects'), { recursive: true }); fs.writeFileSync(f.store.file, JSON.stringify(old));
  const reopened = new Store(f.dir); const b = reopened.getBook(f.book.id);
  assert.equal(b.documents[0].content, f.book.documents[0].content); assert.equal(b.messages[0].status, 'interrupted');
  assert.equal(reopened.publicState().providers[0].hasKey, true); assert.equal(JSON.stringify(reopened.publicState()).includes('cipher'), false);
  assert.equal(reopened.projects.read(b.id, b.documents[0].path), b.documents[0].content);
});
