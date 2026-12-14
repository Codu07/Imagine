'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Store } = require('../src/main/store.cjs');
const { ProjectWatch } = require('../src/main/project-watch.cjs');
const { StateDatabase } = require('../src/main/state-database.cjs');
function portable(root) { const db = new StateDatabase(path.join(root, '.imagine/project.sqlite')); try { return { book: db.load().novels[0] }; } finally { db.close(); } }
function setup(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'imagine-locations-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const data = path.join(dir, 'data'), parent = path.join(dir, 'novels'); fs.mkdirSync(parent);
  return { dir, data, parent, store: new Store(data) };
}
test('Custom directory creation, restart, portable sessions and safe removal', t => {
  const f = setup(t), id = f.store.createNovel({ title: '新故事', idea: '设定', directory: f.parent });
  const root = path.join(f.parent, '新故事');
  const sessionId = f.store.createSession({ novelId: id, title: '大纲讨论' });
  const messageId = f.store.startMessage({ novelId: id, sessionId, text: '讨论大纲', runId: 'r' });
  f.store.failMessage(id, messageId, 'cancelled', '已取消');
  assert.equal(fs.readFileSync(path.join(root, '背景/背景设定.md'), 'utf8'), '设定');
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, '.imagine/project.json'), 'utf8')).version, 3);
  const metadata = portable(root);
  assert.equal(metadata.book.sessions.length, 2); assert.equal(metadata.book.messages[0].text, '讨论大纲');
  assert.equal(metadata.book.providers, undefined);
  assert.equal(new Store(f.data).projects.root(id), root);
  const other = new Store(path.join(f.dir, 'other'));
  assert.equal(other.openProject(root), id); assert.equal(other.getBook(id).activeSessionId, sessionId);
  f.store.deleteNovel(id); assert.equal(fs.existsSync(path.join(root, '背景/背景设定.md')), true);
  assert.equal(f.store.openProject(root), id); assert.equal(f.store.getBook(id).sessions.length, 2);
  assert.throws(() => f.store.createNovel({ title: '新故事', directory: f.parent }), /同名目录/);
  assert.throws(() => f.store.projects.read(id, '.imagine/project.json'), /路径/);
  assert.equal(f.store.projects.list(id).entries.some(e => e.path.startsWith('.imagine')), false);
});
test('Migration preserves work and sessions without snapshots, retains old files, then writes only to new location', t => {
  const f = setup(t), id = f.store.state.novels[0].id, before = f.store.getBook(id), d = before.documents[0];
  const source = f.store.projects.root(id);
  f.store.editDocument({ novelId: id, documentId: d.id, expectedRevision: d.revision, content: '迁移前' });
  const sid = f.store.createSession({ novelId: id, title: '人物' });
  const dest = f.store.relocateProject(id, f.parent);
  const b = f.store.getBook(id); assert.equal(b.sessions.at(-1).id, sid); assert.deepEqual(b.history, []);
  assert.deepEqual(portable(dest).book.history, []);
  f.store.editDocument({ novelId: id, documentId: d.id, expectedRevision: b.documents[0].revision, content: '迁移后' });
  assert.equal(fs.readFileSync(path.join(source, d.path), 'utf8'), '迁移前');
  assert.equal(fs.readFileSync(path.join(dest, d.path), 'utf8'), '迁移后');
  const reopened = new Store(f.data); assert.equal(reopened.projects.root(id), dest);
  assert.equal(reopened.getDocumentByPath(id, d.path).content, '迁移后');
  assert.deepEqual(reopened.getBook(id).history, []);
});
test('Native watcher syncs external changes and stale editor/agent writes are rejected', async t => {
  const f = setup(t), id = f.store.createNovel({ title: '同步', directory: f.parent }), b = f.store.getBook(id), d = b.documents[0];
  const mid = f.store.startMessage({ novelId: id, text: '修改', runId: 'r' });
  f.store.initRun(id, mid, 'openai', []);
  const changes = [], watcher = new ProjectWatch(f.store, e => changes.push(e), 100);
  t.after(() => watcher.close());
  fs.writeFileSync(path.join(f.store.projects.root(id), d.path), '外部编辑');
  await new Promise((resolve, reject) => { const end = Date.now() + 3000; const timer = setInterval(() => { if (changes.some(e => e.type === 'files-changed')) { clearInterval(timer); resolve(); } else if (Date.now() > end) { clearInterval(timer); reject(new Error('watch timeout')); } }, 50); });
  assert.equal(f.store.getBook(id).documents[0].content, '外部编辑');
  assert.throws(() => f.store.editDocument({ novelId: id, documentId: d.id, expectedRevision: d.revision, content: '旧编辑框' }), /已更新/);
  const result = f.store.executeTool(id, mid, { id: 'stale', name: 'Write', arguments: JSON.stringify({ file_path: d.path, content: '旧模型回复' }) }, b.documents);
  assert.equal(result.success, false);
  assert.equal(f.store.projects.read(id, d.path), '外部编辑');
  fs.renameSync(path.join(f.store.projects.root(id), d.path), path.join(f.store.projects.root(id), '背景/新名称.md'));
  f.store.syncProject(id); assert.ok(f.store.getBook(id).documents.some(d => d.path === '背景/新名称.md'));
  assert.ok(!f.store.getBook(id).documents.some(d => d.path === '背景/背景设定.md'));
});
test('Opening existing Markdown and empty folders never overwrites contents; unavailable root is not recreated', t => {
  const f = setup(t), root = path.join(f.parent, '已有'); fs.mkdirSync(root); fs.writeFileSync(path.join(root, '故事.md'), '# 原稿');
  const id = f.store.openProject(root); assert.equal(f.store.getBook(id).documents[0].content, '# 原稿');
  const empty = path.join(f.parent, '空'); fs.mkdirSync(empty); assert.equal(f.store.getBook(f.store.openProject(empty)).documents.length, 0);
  const moved = root + '-暂离'; fs.renameSync(root, moved);
  assert.throws(() => f.store.syncProject(id)); assert.equal(fs.existsSync(root), false);
  assert.equal(new Store(f.data).getBook(id).documents[0].content, '# 原稿');
  assert.equal(f.store.openProject(moved), id); assert.equal(f.store.projects.root(id), moved);
});
test('Failed copy and conflicting/nested destinations leave source registered and unchanged', t => {
  const f = setup(t), id = f.store.state.novels[0].id, source = f.store.projects.root(id);
  fs.symlinkSync('/tmp', path.join(source, 'link'));
  assert.throws(() => f.store.relocateProject(id, f.parent), /符号链接/);
  assert.equal(f.store.projects.root(id), source);
  assert.deepEqual(fs.readdirSync(f.parent), []);
  assert.throws(() => f.store.createNovel({ title: '嵌套', directory: source }), /重叠/);
});
