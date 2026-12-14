'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Store } = require('../src/main/store.cjs');
const { Service } = require('../src/main/service.cjs');

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imagine-session-delete-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = new Store(path.join(dir, 'data'));
  return { dir, store, id: store.state.novels[0].id, service: new Service(store, {}) };
}
const reply = text => ({ text, calls: [], assistantMessage: { role: 'assistant', content: text } });
function message(store, novelId, sessionId, extra = {}) {
  const id = store.startMessage({ novelId, sessionId, text: '讨论故事', runId: 'run', ...extra });
  store.initRun(novelId, id, 'openai', []);
  return id;
}

test('deletion removes only target conversation and branches; files and other sessions survive restart and reopen', t => {
  const f = fixture(t), parent = path.join(f.dir, 'works'); fs.mkdirSync(parent);
  const id = f.store.createNovel({ title: '作品', directory: parent });
  const removed = f.store.getBook(id).activeSessionId;
  f.store.projects.write(id, 'style.md', '简洁叙事'); f.store.syncProject(id);
  const first = message(f.store, id, removed);
  const receipt = f.store.executeTool(id, first, { id: 'write', name: 'Write', arguments: JSON.stringify({ file_path: '正文/保留.md', content: '已经写入的故事' }) }, f.store.getBook(id).documents);
  assert.equal(receipt.success, true);
  f.store.finishRun(id, first, '写好了');
  const revised = message(f.store, id, removed, { editMessageId: first, text: '换个写法' });
  f.store.failMessage(id, revised, 'cancelled', '停止');
  const retained = f.store.createSession({ novelId: id, title: '保留对话' });
  const otherMessage = message(f.store, id, retained); f.store.finishRun(id, otherMessage, '保留回复');
  const before = f.store.getBook(id);
  assert.ok(before.messageRevisions.length);
  assert.equal(f.service.deleteSession({ novelId: id, sessionId: removed }), retained);
  const after = f.store.getBook(id);
  assert.deepEqual(after.sessions, before.sessions.filter(s => s.id !== removed));
  assert.deepEqual(after.messages, before.messages.filter(m => m.sessionId !== removed));
  assert.deepEqual(after.agentRuns, before.agentRuns.filter(r => r.sessionId !== removed));
  assert.deepEqual(after.messageRevisions, []);
  assert.deepEqual(after.documents, before.documents);
  assert.deepEqual(after.history, before.history);
  assert.equal(f.store.projects.read(id, '正文/保留.md'), '已经写入的故事');
  assert.deepEqual(new Store(path.join(f.dir, 'data')).getBook(id), after);
  const root = f.store.projects.root(id);
  const { StateDatabase } = require('../src/main/state-database.cjs');
  const database = new StateDatabase(path.join(root, '.imagine/project.sqlite'));
  const metadata = { book: database.load().novels[0] }; database.close();
  assert.deepEqual(metadata.book.sessions, after.sessions);
  const reopened = new Store(path.join(f.dir, 'reopened'));
  assert.equal(reopened.openProject(root), id);
  assert.deepEqual(reopened.getBook(id).messages, after.messages);
  assert.equal(reopened.projects.read(id, '正文/保留.md'), '已经写入的故事');
  assert.deepEqual(reopened.getBook(id).history, []);
});

test('active deletion selects a neighbor; last deletion creates a fresh pending session without the old style or messages', t => {
  const { store, id } = fixture(t);
  const a = store.getBook(id).activeSessionId;
  const b = store.createSession({ novelId: id, title: '中间' });
  const c = store.createSession({ novelId: id, title: '末尾' });
  store.selectSession({ novelId: id, sessionId: b });
  assert.equal(store.deleteSession({ novelId: id, sessionId: b }), c);
  assert.equal(store.deleteSession({ novelId: id, sessionId: c }), a);
  store.projects.write(id, 'style.md', '旧风格');
  const mid = message(store, id, a); store.finishRun(id, mid, '旧回复');
  const replacement = store.deleteSession({ novelId: id, sessionId: a });
  const book = store.getBook(id);
  assert.notEqual(replacement, a); assert.equal(book.sessions.length, 1);
  assert.equal(book.activeSessionId, replacement);
  assert.equal(book.sessions[0].title, '新会话');
  assert.equal(book.sessions[0].titleSource, 'pending');
  assert.equal(book.sessions[0].styleGuide, undefined);
  assert.deepEqual(book.messages, []); assert.deepEqual(book.agentRuns, []);
  store.projects.write(id, 'style.md', '新版风格');
  const next = message(store, id, replacement); store.finishRun(id, next, '新回复');
  assert.equal(store.getBook(id).sessions[0].styleGuide, '新版风格');
});

test('foreign or missing session IDs and active generation cannot delete state; idle siblings remain deletable', t => {
  const { store, id, service } = fixture(t);
  const sessionId = store.getBook(id).activeSessionId;
  const otherId = store.createNovel({ title: '另一作品' });
  const foreign = store.getBook(otherId).activeSessionId;
  const before = structuredClone(store.state);
  assert.throws(() => service.deleteSession({ novelId: id, sessionId: foreign }), /找不到/);
  assert.throws(() => service.deleteSession({ novelId: id, sessionId: 'missing' }), /找不到/);
  assert.deepEqual(store.state, before);
  const idle = store.createSession({ novelId: id, title: '空闲' });
  const mid = message(store, id, sessionId);
  assert.throws(() => store.deleteSession({ novelId: id, sessionId }), /正在生成/);
  service.runs.set(id, { sessionId });
  assert.throws(() => service.deleteSession({ novelId: id, sessionId }), /正在生成/);
  service.deleteSession({ novelId: id, sessionId: idle });
  assert.equal(store.getBook(id).messages.find(m => m.id === mid).status, 'running');
  assert.equal(service.runs.get(id).sessionId, sessionId);
  store.failMessage(id, mid, 'cancelled', '已停止'); service.runs.delete(id);
  service.deleteSession({ novelId: id, sessionId });
  assert.equal(store.getBook(id).messages.length, 0);
});

test('persistence failure leaves the entire session intact and does not cancel its background job', t => {
  const { store, id, service } = fixture(t), sessionId = store.getBook(id).activeSessionId;
  const before = structuredClone(store.state), controller = new AbortController();
  service.titleJobs.set(id + ':' + sessionId, controller);
  const persist = store.persist; store.persist = () => { throw new Error('磁盘满'); };
  assert.throws(() => service.deleteSession({ novelId: id, sessionId }), /磁盘满/);
  store.persist = persist;
  assert.deepEqual(store.state, before); assert.equal(controller.signal.aborted, false);
  assert.deepEqual(store.database.load(), before);
});

test('deleting during background naming aborts the job and a late result cannot restore the session', async t => {
  const { store, id } = fixture(t);
  const sessionId = store.createSession({ novelId: id });
  const events = [], pending = Promise.withResolvers(); let signal;
  const service = new Service(store, { available: () => true }, e => events.push(e), {
    generate: async () => reply('故事回复'),
    generateTitle: (_p, _k, _c, options) => { signal = options.signal; return pending.promise; },
  });
  service.saveProvider({ name: 'mock', protocol: 'openai', model: 'mock', baseUrl: 'http://127.0.0.1:4189', maxTokens: 1024 });
  const idle = Promise.withResolvers();
  service.emit = e => { events.push(e); if (e.type === 'idle') idle.resolve(); };
  service.start({ novelId: id, sessionId, text: '讨论故事' }); await idle.promise;
  assert.ok(signal); assert.equal(signal.aborted, false);
  service.deleteSession({ novelId: id, sessionId });
  assert.equal(signal.aborted, true);
  pending.resolve(reply('迟到的标题'));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(service.titleJobs.size, 0);
  assert.ok(!store.getBook(id).sessions.some(s => s.id === sessionId));
  assert.ok(!events.some(e => e.type === 'session-renamed'));
});
