'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { desktopWorkspace, linkDirectory } = require('./contracts/desktop-fixture.cjs');
const { Service } = require('../src/main/service.cjs');
const { requestBody, contextUsage, checkContext } = require('../src/shared/providers.cjs');

const heading = '# 文章风格指引（当前会话首次发送时的 style.md 快照）';
const original = '# 文风\n\n使用克制的第三人称叙事，保留短句。\n原样保留 {{WORK_METADATA}} 与 $&。\n';
const updated = '使用第一人称，以明快的节奏推进。';
const response = (calls = []) => ({
  text: calls.length ? '' : '完成', calls,
  assistantMessage: { role: 'assistant', content: calls.length ? null : '完成',
    ...(calls.length ? { tool_calls: calls.map(c => ({ id: c.id, type: 'function', function: { name: c.name, arguments: c.arguments } })) } : {}) },
});
function fixture(t, generate = async () => response()) {
  const { dir, openStore } = desktopWorkspace(t, 'style');
  const store = openStore(), book = store.state.novels[0];
  const service = new Service(store, { available: () => true }, () => {}, { generate });
  service.saveProvider({ name: 'test', protocol: 'openai', baseUrl: 'http://127.0.0.1:4189', model: 'test', maxTokens: 1024 });
  return { dir, store, service, openStore, id: book.id, sessionId: book.activeSessionId };
}
async function turn(f, extra = {}) {
  const done = Promise.withResolvers();
  f.service.emit = e => { if (e.type === 'idle') done.resolve(); };
  const { messageId } = f.service.start({ novelId: f.id, sessionId: f.sessionId, text: '继续写作', ...extra });
  await done.promise;
  return f.store.getBook(extra.novelId || f.id).messages.find(m => m.id === messageId);
}
const guide = (f, id = f.sessionId) => f.store.getBook(f.id).sessions.find(s => s.id === id).styleGuide;

test('root style enters both protocol system payloads once and counts toward the budget', async t => {
  const contexts = [];
  const f = fixture(t, async (_p, _k, context) => { contexts.push(context); return response(); }), input = { novelId: f.id, sessionId: f.sessionId, draft: '继续写作' };
  const emptyUsage = await f.service.contextUsage(input);
  f.store.projects.write(f.id, 'style.md', original);
  f.store.syncProject(f.id);
  const before = JSON.stringify(f.store.state);
  const styledUsage = await f.service.contextUsage(input);
  assert.ok(styledUsage.inputTokens > emptyUsage.inputTokens);
  assert.equal(JSON.stringify(f.store.state), before);
  assert.equal(guide(f), undefined);
  const message = await turn(f);
  assert.equal(message.status, 'done');
  const book = f.store.getBook(f.id);
  for (const protocol of ['openai', 'anthropic']) {
    const context = contexts[0];
    const provider = { ...f.store.state.providers[0], protocol };
    const body = requestBody(provider, context);
    const system = protocol === 'openai' ? body.messages[0].content : body.system;
    assert.ok(system.includes(original.trimEnd()));
    assert.equal(system.split(heading).length, 2);
    assert.ok(!system.includes(book.documents[0].content));
    assert.ok(!JSON.stringify(context.messages).includes(original));
    // SDK adds its cwd section at first send; the pre-send indicator is an estimate.
    if (protocol === 'openai') assert.ok(contextUsage(context, provider, body).inputTokens >= styledUsage.inputTokens);
    const { writingPrompt } = await import('../src/main/agent/writing-resources.mjs');
    const plain = { ...context, system: writingPrompt(book.title, null) };
    const budget = contextUsage(plain, provider, requestBody(provider, plain));
    const tight = { ...provider, contextTokens: budget.inputTokens + budget.outputTokens };
    assert.doesNotThrow(() => checkContext(plain, tight, requestBody(tight, plain)));
    assert.throws(() => checkContext(context, tight, requestBody(tight, context)), /超过.*窗口/);
  }
});

test('session snapshot survives tool edits, selection changes, restart and edit-resend; a new session reads latest style', async t => {
  const contexts = [];
  const generate = async (_p, _k, context) => {
    contexts.push(structuredClone(context));
    return response(contexts.length === 1 ? [{ id: 'update-style', name: 'write', arguments: JSON.stringify({ path: 'style.md', content: updated }) }] : []);
  };
  const f = fixture(t, generate);
  f.store.projects.write(f.id, 'style.md', original);
  assert.equal((await turn(f)).status, 'done');
  assert.equal(contexts.length, 2);
  assert.equal(contexts[0].system, contexts[1].system);
  assert.equal(f.store.projects.read(f.id, 'style.md'), updated);
  const other = f.store.createSession({ novelId: f.id, title: '新版风格' });
  assert.equal((await turn(f, { sessionId: other })).status, 'done');
  assert.ok(contexts.at(-1).system.includes(updated));
  assert.equal(guide(f, other), updated);
  f.store.close();
  f.service.store = f.store = f.openStore();
  const message = await turn(f);
  assert.equal(message.status, 'done');
  assert.equal(contexts.at(-1).system, contexts[0].system);
  assert.equal((await turn(f, { editMessageId: message.id, text: '换个开头' })).status, 'done');
  assert.equal(contexts.at(-1).system, contexts[0].system);
  assert.equal(guide(f), original);
});

test('missing, blank and nested guides leave the system unchanged and stay absent for that session', async t => {
  const f = fixture(t), contexts = [];
  f.service.generate = async (_p, _k, context) => { contexts.push(context); return response(); };
  f.store.projects.write(f.id, '资料/style.md', '不应自动加载的子目录风格');
  assert.equal((await turn(f)).status, 'done');
  assert.equal(guide(f), null);
  assert.ok(!contexts[0].system.includes(heading));
  assert.ok(!contexts[0].system.includes('不应自动加载的子目录风格'));
  f.store.projects.write(f.id, 'style.md', ' \n\t');
  const blank = f.store.createSession({ novelId: f.id, title: '空风格' });
  assert.equal((await turn(f, { sessionId: blank })).status, 'done');
  assert.equal(guide(f, blank), null);
  assert.equal(contexts[0].system, contexts[1].system);
  f.store.projects.write(f.id, 'style.md', updated);
  assert.equal((await turn(f)).status, 'done');
  assert.equal(contexts[0].system, contexts[2].system);
  const otherBook = f.store.createNovel({ title: '另一部作品' });
  assert.equal((await turn(f, { novelId: otherBook, sessionId: f.store.getBook(otherBook).activeSessionId })).status, 'done');
  assert.ok(!contexts.at(-1).system.includes(heading));
});

test('Pi style remains authoritative across restart, continue and a missing SQLite snapshot', async t => {
  const contexts = [];
  const f = fixture(t, async (_p, _k, context) => {
    contexts.push(context);
    if (contexts.length === 1) throw new Error('模拟网络中断');
    return response();
  });
  f.store.projects.write(f.id, 'style.md', original);
  const failed = await turn(f);
  assert.equal(failed.status, 'failed');
  f.store.projects.write(f.id, 'style.md', updated);
  f.store.close();
  f.service.store = f.store = f.openStore();
  assert.equal((await turn(f, { retryMessageId: failed.id })).status, 'done');
  assert.equal(contexts[0].system, contexts[1].system);
  // The authoritative Pi style marker survives loss of its SQLite cache.
  f.store.transact(state => { delete state.novels[0].sessions[0].styleGuide; });
  assert.equal((await turn(f)).status, 'done');
  assert.equal(guide(f), original);
  assert.ok(contexts.at(-1).system.includes(original.trimEnd()));
});

test('unreadable or oversized styles reject the send without creating a message or snapshot', t => {
  const f = fixture(t), target = path.join(f.store.projects.root(f.id), 'style.md');
  const attempt = pattern => {
    assert.throws(() => f.service.start({ novelId: f.id, text: '写作' }), pattern);
    assert.equal(f.store.getBook(f.id).messages.length, 0);
    assert.equal(guide(f), undefined);
  };
  fs.writeFileSync(target, Buffer.from([0xff])); attempt(/UTF-8/);
  fs.writeFileSync(target, 'x'.repeat(200001)); attempt(/style\.md.*过长/);
  fs.unlinkSync(target);
  if (process.platform === 'win32') {
    const outside = path.join(f.dir, 'outside');
    fs.mkdirSync(outside);
    linkDirectory(outside, target);
  } else fs.symlinkSync(path.join(f.dir, 'library.json'), target);
  attempt(/符号链接/);
});

test('mobile repository persists style and project exchange preserves the session snapshot', async t => {
  const { fixture: mobileFixture } = require('./contracts/mobile-fixture.cjs');
  const { MobileAgent } = require('../src/shared/mobile-agent.cjs');
  const { repo, driver, id, book } = await mobileFixture();
  t.after(() => driver.db.close());
  await repo.mutate(id, s => { s.state.novels[0].documents.push({ id: 'style-doc', path: 'style.md', title: '风格', content: original, revision: 1 }); });
  const contexts = [];
  const agent = new MobileAgent(repo, { fetchFor: () => null }, 'You are Imagine. {{WORK_METADATA}}', () => {}, {
    generate: async (_p, _k, context) => { contexts.push(context); return response(); },
  });
  const input = { novelId: id, sessionId: book.activeSessionId, text: '写作' };
  const provider = { protocol: 'openai', baseUrl: 'https://example.com', model: 'test', maxTokens: 1024 };
  await agent.start(input, provider); await agent.active.promise;
  await repo.invoke(id, 'editDocument', { novelId: id, documentId: 'style-doc', expectedRevision: 1, content: updated });
  await agent.start(input, provider); await agent.active.promise;
  const saved = (await repo.book(id)).book;
  assert.ok(saved.messages.filter(m => m.role === 'user').every(m => m.status === 'done'));
  assert.equal(saved.sessions[0].styleGuide, original);
  assert.equal(contexts.length, 2);
  assert.equal(contexts[0].system, contexts[1].system);
  assert.ok(contexts[0].system.includes(original.trimEnd()));
  const { exportProject, importProject } = await import('../src/mobile/exchange.js');
  const imported = await importProject(await exportProject(saved));
  assert.equal(imported.sessions[0].styleGuide, original);
  assert.equal(imported.documents.find(d => d.path === 'style.md').content, updated);
});
