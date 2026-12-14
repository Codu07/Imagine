'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Store } = require('../src/main/store.cjs');
const { Service } = require('../src/main/service.cjs');
const { StateDatabase } = require('../src/main/state-database.cjs');
const { initialState } = require('../src/shared/domain.cjs');

function fixture(t, { sqlite = false, missingSessions = false, running = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imagine-archive-'));
  const state = initialState(), b = state.novels[0], sessionId = b.activeSessionId;
  b.sessions.push({ id: 'explicit-legacy', engine: 'legacy', title: '空旧对话', createdAt: b.createdAt });
  b.messages = [{ id: 'old-user', sessionId, role: 'user', text: '旧任务原文', status: running ? 'running' : 'failed', error: '旧任务失败', timestamp: b.createdAt },
    { id: 'old-reply', sessionId, role: 'assistant', text: '旧模型回复', changeId: 'old-change', timestamp: b.createdAt, agentMessageId: 'old-user' }];
  const before = structuredClone(b.documents[2]); b.documents[2].content = '旧任务已写入的正文';
  b.history = [{ id: 'old-change', title: '旧写入', version: 1, kind: 'ai', timestamp: b.createdAt, snapshot: [before], changes: [{ documentId: before.id, before, after: structuredClone(b.documents[2]) }] }];
  b.agentRuns = [{ messageId: 'old-user', sessionId, protocol: 'openai', steps: [{ text: '旧计划', reasoning: '旧思考', calls: [{ id: 'old-call', name: 'Write', arguments: JSON.stringify({ file_path: before.path, content: b.documents[2].content }) }] }], receipts: { 'old-call': { success: true, changed: true, changeId: 'old-change', documentId: before.id } } }];
  if (missingSessions) { delete b.sessions; delete b.activeSessionId; for (const m of b.messages) delete m.sessionId; for (const r of b.agentRuns) delete r.sessionId; }
  if (sqlite) { const database = new StateDatabase(path.join(dir, 'library.sqlite')); database.commit(state); database.close(); }
  else fs.writeFileSync(path.join(dir, 'library.json'), JSON.stringify(state));
  const store = new Store(dir), service = new Service(store, { available: () => true });
  const f = { dir, store, service, source: b, novelId: b.id, sessionId: store.activeSession(b.id) };
  t.after(() => { f.store.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  return f;
}

for (const sqlite of [false, true]) test(`${sqlite ? 'SQLite' : 'JSON'} legacy chats are durably archived without losing messages, tool details or versions`, t => {
  const f = fixture(t, { sqlite }), { novelId, sessionId } = f;
  const b = f.store.getBook(novelId);
  assert.ok(b.sessions.every(s => s.engine === 'legacy' && s.archivedAt && s.archiveReason === 'legacy-agent'));
  for (const field of ['messages', 'agentRuns', 'documents', 'history']) assert.deepEqual(b[field], f.source[field]);
  const view = f.service.state({ novelId, sessionId });
  assert.ok(view.novels[0].sessions.every(s => s.readOnly));
  assert.equal(view.novels[0].messages[0].text, '旧任务原文');
  assert.equal(view.novels[0].messages[1].text, '旧模型回复');
  assert.equal(f.store.getRunDetails({ novelId, sessionId, messageId: 'old-user' }).steps[0].reasoning, '旧思考');
  assert.equal('history' in view.novels[0], false);
  assert.equal('changeId' in view.novels[0].agentRuns[0].receipts['old-call'], false);
  assert.deepEqual(f.store.database.load().novels[0].history, f.source.history);
  assert.equal(f.store.database.formatVersion, 2);
  const backup = new StateDatabase(path.join(f.dir, 'library.sqlite.pre-pi.bak'), { readOnly: true });
  assert.equal(backup.formatVersion, 1); assert.equal(backup.load().novels[0].sessions[0].archivedAt, undefined); backup.close();
  f.store.close(); f.store = new Store(f.dir);
  assert.deepEqual(f.store.getBook(novelId).sessions, b.sessions);
  assert.equal(f.store.activeSession(novelId), sessionId);
});

test('archived send, retry, edit and rename are rejected before any model, file or message side effect', t => {
  const f = fixture(t), { novelId, sessionId } = f, input = { novelId, sessionId, text: '新任务' };
  const before = structuredClone(f.store.state);
  f.service.key = f.service.pi = f.store.syncProject = () => assert.fail('archive must not initialize a model or sync files');
  for (const extra of [{}, { retryMessageId: 'old-user' }, { editMessageId: 'old-user' }]) {
    assert.throws(() => f.service.start({ ...input, ...extra }), /已封存/);
    assert.throws(() => f.store.startMessage({ ...input, ...extra }), /已封存/);
  }
  assert.throws(() => f.service.start({ novelId, text: '省略会话 ID' }), /已封存/);
  assert.throws(() => f.store.renameSession({ ...input, title: '改名' }), /已封存/);
  assert.equal(f.service.contextUsage(input), null);
  assert.equal(f.service.execute, undefined);
  assert.equal(f.service.runs.size, 0);
  assert.deepEqual(f.store.state, before);
});

test('very old sessions are reconstructed only for viewing and interrupted legacy work cannot resume', t => {
  const f = fixture(t, { missingSessions: true, running: true });
  const b = f.store.getBook(f.novelId);
  assert.equal(b.sessions.length, 1); assert.ok(b.sessions[0].archivedAt);
  assert.ok(b.messages.every(m => m.sessionId === b.sessions[0].id));
  assert.equal(b.agentRuns[0].sessionId, b.sessions[0].id);
  assert.equal(b.messages[0].status, 'interrupted'); assert.match(b.messages[0].error, /已封存/);
  assert.throws(() => f.service.start({ novelId: b.id, retryMessageId: 'old-user' }), /已封存/);
});

test('new Pi chats share manuscripts without importing the archived conversation; deleting the last archive creates a Pi chat', async t => {
  const f = fixture(t), { novelId } = f;
  const sessionId = f.service.createSession({ novelId, title: '继续写作' });
  assert.equal(f.store.getBook(novelId).sessions.at(-1).engine, 'pi');
  f.service.saveProvider({ name: 'mock', protocol: 'openai', model: 'writer', baseUrl: 'http://localhost:4189', maxTokens: 4096 });
  f.service.generate = async (_p, _k, context) => {
    assert.doesNotMatch(JSON.stringify(context.messages), /旧任务原文|旧模型回复|old-call/);
    assert.equal(f.store.projects.read(novelId, f.source.documents[2].path), '旧任务已写入的正文');
    return { text: '新回复', calls: [], assistantMessage: { role: 'assistant', content: '新回复' } };
  };
  const idle = new Promise(resolve => { f.service.emit = e => { if (e.type === 'idle') resolve(); }; });
  f.service.start({ novelId, sessionId, text: '开始新的讨论' }); await idle;
  assert.equal(f.store.getBook(novelId).messages.at(-1).text, '新回复');
  f.service.deleteSession({ novelId, sessionId });
  for (const s of f.store.getBook(novelId).sessions) f.service.deleteSession({ novelId, sessionId: s.id });
  const b = f.store.getBook(novelId);
  assert.equal(b.sessions.length, 1); assert.equal(b.sessions[0].engine, 'pi'); assert.equal(b.sessions[0].archivedAt, undefined);
  assert.equal(b.history.length, 1); assert.equal(b.documents[2].content, '旧任务已写入的正文');
});

test('old project imports and full backup restores stay read-only; plain folders create Pi sessions', t => {
  const f = fixture(t), folder = path.join(f.dir, 'old-project');
  fs.mkdirSync(path.join(folder, '.imagine'), { recursive: true });
  fs.writeFileSync(path.join(folder, '.imagine/project.json'), JSON.stringify({ version: 1, book: f.source }));
  for (const d of f.source.documents) { const file = path.join(folder, d.path); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, d.content); }
  const other = new Store(path.join(f.dir, 'other')); t.after(() => other.close());
  const novelId = other.openProject(folder), service = new Service(other, { available: () => true });
  assert.ok(service.state({ novelId }).novels.find(b => b.id === novelId).sessions.every(s => s.readOnly));
  assert.throws(() => service.start({ novelId, text: '拒绝执行' }), /已封存/);
  const { unzipSync } = require('fflate'), { projectBackup } = require('../src/main/project-backup.cjs');
  const restoredFolder = path.join(f.dir, 'restored');
  for (const [name, bytes] of Object.entries(unzipSync(projectBackup(service, novelId)))) {
    const file = path.join(restoredFolder, name); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, bytes);
  }
  const restored = new Store(path.join(f.dir, 'restored-data')); t.after(() => restored.close());
  const restoredId = restored.openProject(restoredFolder);
  assert.deepEqual(restored.getBook(restoredId).sessions, other.getBook(novelId).sessions);
  assert.throws(() => restored.startMessage({ novelId: restoredId, text: '不能解除封存' }), /已封存/);
  const empty = path.join(f.dir, 'plain-folder'); fs.mkdirSync(empty);
  const fresh = other.openProject(empty);
  assert.equal(other.getBook(fresh).sessions[0].engine, 'pi');
  const created = other.createNovel({ title: '新作品' }); assert.equal(other.getBook(created).sessions[0].engine, 'pi');
});
