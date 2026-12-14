'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Store } = require('../src/main/store.cjs');
const { StateDatabase } = require('../src/main/state-database.cjs');
const { ProjectWatch } = require('../src/main/project-watch.cjs');
const { Service } = require('../src/main/service.cjs');

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imagine-performance-test-'));
  const store = new Store(dir);
  t.after(() => { store.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  return { dir, store, id: store.state.novels[0].id };
}
test('copy-on-write sessions commit small records and UI selection never serializes the library', t => {
  const { store, id, dir } = fixture(t);
  store.transact(s => { s.novels[0].agentRuns = [{ messageId: 'large', steps: [], receipts: {}, transcript: [{ role: 'assistant', content: '历史'.repeat(500000) }] }]; });
  const original = store.state.novels[0].agentRuns, first = store.activeSession(id);
  const other = store.createSession({ novelId: id });
  assert.equal(store.state.novels[0].agentRuns, original);
  assert.ok(store.database.lastWrittenRows <= 3, 'new session rewrote unrelated records');
  const persist = store.persist; store.persist = () => { throw new Error('full commit must not run'); };
  store.selectSession({ novelId: id, sessionId: first }); store.selectSession({ novelId: id, sessionId: first });
  store.persist = persist;
  const reopened = new Store(dir); assert.equal(reopened.activeSession(id), first); reopened.close();
  const next = store.createSession({ novelId: id });
  const latest = new Store(dir); assert.equal(latest.activeSession(id), next); latest.close();
  assert.notEqual(next, other);
});
test('normalized persistence roundtrips full run, receipts, current files and edit branches; failed SQL transaction publishes nothing', t => {
  const { store, id } = fixture(t), sessionId = store.activeSession(id);
  const first = store.startMessage({ novelId: id, sessionId, text: '原始', runId: 'r' });
  store.initRun(id, first, 'openai', [{ role: 'user', content: '原始' }]);
  store.saveAssistantStep(id, first, { text: '回答', reasoning: '思考', calls: [], assistantMessage: { role: 'assistant', content: '回答', reasoning_content: '思考' } }, []);
  store.finishRun(id, first, '回答');
  const edited = store.startMessage({ novelId: id, sessionId, text: '编辑', editMessageId: first, runId: 'r2' });
  store.failMessage(id, edited, 'cancelled', '已取消');
  const doc = store.getDocuments(id)[0]; store.editDocument({ novelId: id, documentId: doc.id, expectedRevision: doc.revision, content: '新正文' });
  assert.deepEqual(store.database.load(), store.state);
  const before = structuredClone(store.state);
  store.database.db.exec("CREATE TRIGGER fail_message BEFORE INSERT ON records WHEN new.kind='messages' BEGIN SELECT RAISE(ABORT,'injected failure'); END;");
  assert.throws(() => store.startMessage({ novelId: id, sessionId, text: '不能保存', runId: 'failed' }), /injected failure/);
  assert.deepEqual(store.state, before); assert.deepEqual(store.database.load(), before);
  store.database.db.exec('DROP TRIGGER fail_message');
  assert.throws(() => store.transact(s => { s.novels[0].title = '不应发布'; throw new Error('abort'); }), /abort/);
  assert.deepEqual(store.state, before);
});
test('legacy migration retains original JSON and creates a fail-closed marker for old versions', t => {
  const { dir, store } = fixture(t), legacy = structuredClone(store.state);
  const source = path.join(dir, 'migration'); fs.mkdirSync(source);
  // Keep the test project independent of the first fixture.
  legacy.fileProjectsVersion = 0;
  const text = JSON.stringify(legacy); fs.writeFileSync(path.join(source, 'library.json'), text);
  const migrated = new Store(source);
  assert.deepEqual(migrated.database.load(), migrated.state);
  assert.equal(fs.readFileSync(path.join(source, 'library.json.pre-sqlite.bak'), 'utf8'), text);
  assert.equal(JSON.parse(fs.readFileSync(path.join(source, 'library.json'))).schemaVersion, 2);
  migrated.close();
  const db = new StateDatabase(path.join(source, 'library.sqlite'), { readOnly: true });
  assert.equal(db.load().novels[0].title, legacy.novels[0].title); db.close();
});
test('unchanged scans avoid getBook clones and unreadable registered files never disappear from state', t => {
  const { store, id } = fixture(t), b = store.state.novels[0], before = structuredClone(b);
  const watch = Object.create(ProjectWatch.prototype); Object.assign(watch, { store, errors: new Map(), notify: () => {} });
  const get = store.getBook; store.getBook = () => { throw new Error('full clone'); };
  watch.sync(id); assert.equal(store.syncErrors.size, 0); store.getBook = get;
  assert.equal(store.state.novels[0], b);
  const read = store.projects.read;
  store.invalidateFileCache(id);
  store.projects.read = () => { throw new Error('permission denied'); };
  assert.throws(() => store.syncProject(id), /permission denied/);
  assert.deepEqual(store.state.novels[0], before); store.projects.read = read;
});
test('renderer projections omit unrelated sessions, transcript, raw tool payloads and snapshots; details remain available', t => {
  const { store, id } = fixture(t), sessionId = store.activeSession(id);
  const messageId = store.startMessage({ novelId: id, sessionId, text: '当前消息', runId: 'run' });
  store.initRun(id, messageId, 'openai', [{ role: 'system', content: 'PRIVATE_TRANSCRIPT' }]);
  store.saveAssistantStep(id, messageId, { text: '回复', reasoning: 'PRIVATE_THOUGHT', calls: [{ id: 'c', name: 'Write', arguments: JSON.stringify({ file_path: '测试.md', content: 'PRIVATE_TOOL_BODY' }) }], assistantMessage: { role: 'assistant', content: '回复' } }, []);
  store.failMessage(id, messageId, 'cancelled', '取消');
  const other = store.createSession({ novelId: id }); store.startMessage({ novelId: id, sessionId: other, text: 'PRIVATE_OTHER', runId: 'other' });
  const view = store.publicView({ novelId: id, sessionId });
  assert.doesNotMatch(JSON.stringify(view), /PRIVATE_TRANSCRIPT|PRIVATE_THOUGHT|PRIVATE_TOOL_BODY|PRIVATE_OTHER|messageRevisions|snapshot/);
  assert.equal(view.novels[0].agentRuns[0].steps[0].hasReasoning, true);
  assert.equal(store.getRunDetails({ novelId: id, sessionId, messageId }).steps[0].reasoning, 'PRIVATE_THOUGHT');
  assert.equal(JSON.parse(store.getRunDetails({ novelId: id, sessionId, messageId }).steps[0].calls[0].arguments).content, 'PRIVATE_TOOL_BODY');
  assert.throws(() => store.getRunDetails({ novelId: id, sessionId: other, messageId }), /不存在/);
});
