'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Store } = require('../src/main/store.cjs');
const { Service } = require('../src/main/service.cjs');
const transport = require('../src/shared/providers.cjs');
const vault = { available: () => true, encrypt: s => s, decrypt: s => s };
const response = usage => ({ text: '回答', calls: [], assistantMessage: { role: 'assistant', content: '回答' }, usage });
function fixture(t, generate) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imagine-pi-usage-'));
  const store = new Store(dir), service = new Service(store, vault, () => {}, { generate });
  service.saveProvider({ name: 'usage', protocol: 'openai', model: 'test', baseUrl: 'http://localhost:4189', maxTokens: 4096 });
  const novelId = store.state.novels[0].id, sessionId = service.createSession({ novelId, title: '统计验证' });
  const f = { store, service, dir, novelId, sessionId };
  t.after(() => { f.store.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  return f;
}
async function run(f, extra = {}) {
  const idle = new Promise(resolve => { f.service.emit = e => { if (e.type === 'idle') resolve(); }; });
  const result = f.service.start({ novelId: f.novelId, sessionId: f.sessionId, text: '测试草稿', ...extra });
  await idle;
  return result;
}
const query = (f, extra = {}) => f.service.contextUsage({ novelId: f.novelId, sessionId: f.sessionId, ...extra });
const meta = f => f.store.getBook(f.novelId).sessions.find(s => s.id === f.sessionId);
const file = f => path.join(f.dir, 'pi/sessions', f.novelId, meta(f).piFile);
const entries = f => fs.readFileSync(file(f), 'utf8').trim().split('\n').map(JSON.parse);

test('fresh preview, drafts, live stream and actual send share SDK counts without modifying persisted history', async t => {
  const { estimateTokens } = await import('@earendil-works/pi-coding-agent');
  let sentBudget;
  const f = fixture(t, async (_p, _k, _c, { budget, onText, onReasoning }) => {
    sentBudget = budget;
    const session = f.service.runs.get(f.novelId).piSession;
    assert.equal(budget.inputTokens, session.getContextUsage().tokens);
    onText('中文输出和emoji🌊'); onReasoning('思考片段');
    const live = await query(f, { draft: '运行期间不重复算输入框' });
    assert.equal(live.inputTokens, budget.inputTokens + estimateTokens({ role: 'assistant', content: [
      { type: 'text', text: '中文输出和emoji🌊' }, { type: 'thinking', thinking: '思考片段' },
    ] }));
    return response({ input: 1000, output: 25 });
  });
  const before = JSON.stringify(f.store.state);
  const base = await query(f);
  const draft = await query(f, { draft: '测试草稿' });
  assert.equal(base.source, 'pi-sdk'); assert.ok(base.inputTokens > 0);
  assert.equal(draft.inputTokens - base.inputTokens, estimateTokens({ role: 'user', content: transport.userContent({ text: '测试草稿', context: { 当前文件路径: null } }) }));
  assert.equal(JSON.stringify(f.store.state), before); assert.equal(meta(f).piFile, undefined);
  const cached = f.service.piContextCache.values().next().value;
  await query(f, { draft: '又一段' }); assert.equal(f.service.piContextCache.values().next().value, cached);
  await run(f);
  assert.deepEqual(sentBudget, { inputTokens: draft.inputTokens, outputTokens: draft.outputTokens, windowTokens: draft.windowTokens });
  const contents = fs.readFileSync(file(f), 'utf8'), state = JSON.stringify(f.store.state);
  const after = await query(f);
  assert.equal(after.inputTokens, 1025); assert.equal(after.totals.total, 1025);
  assert.equal(after.incompleteResponses, 0);
  assert.equal(fs.readFileSync(file(f), 'utf8'), contents); assert.equal(JSON.stringify(f.store.state), state);
});

test('SDK totals retain abandoned branches and survive restart while context follows the active branch', async t => {
  let n = 0;
  const f = fixture(t, async () => response(++n === 1 ? { input: 1000, output: 20, cacheRead: 400 } : { input: 700, output: 30, cacheRead: 100 }));
  const first = await run(f);
  await run(f, { editMessageId: first.messageId, text: '改写问题' });
  const usage = await query(f);
  assert.equal(usage.inputTokens, 730);
  assert.deepEqual(usage.totals, { input: 1200, output: 50, cacheRead: 500, cacheWrite: 0, total: 1750 });
  f.store.close(); f.store = new Store(f.dir); f.service = new Service(f.store, vault);
  await f.service.initialize();
  assert.deepEqual(await query(f), usage);
});

test('missing and partial usage never become a false context baseline; reported zero stays distinguishable', async t => {
  const results = [undefined, { output: 50 }, { input: 0, output: 0 }];
  const f = fixture(t, async () => response(results.shift()));
  await run(f); const missing = await query(f);
  assert.ok(missing.inputTokens > 100); assert.equal(missing.totals.total, 0); assert.equal(missing.incompleteResponses, 1);
  await run(f); const partial = await query(f);
  assert.ok(partial.inputTokens > 100); assert.equal(partial.totals.total, 50); assert.equal(partial.incompleteResponses, 2);
  await run(f); const zero = await query(f);
  assert.ok(zero.inputTokens > 100); assert.equal(zero.totals.total, 50); assert.equal(zero.incompleteResponses, 2);
  assert.equal(entries(f).filter(e => e.type === 'usage').length, 1);
  assert.equal(entries(f).filter(e => e.type === 'message' && e.message.role === 'assistant').at(-1).message.imagineUsage.complete, true);
});

test('post-compaction unknown stays null until a response; request budget uses SDK fallback and never zero', async t => {
  let budget;
  const f = fixture(t, async (_p, _k, _c, options) => { budget = options.budget; return response({ input: 2000, output: 10 }); });
  await run(f);
  const { SessionManager } = await import('@earendil-works/pi-coding-agent');
  const manager = SessionManager.open(file(f));
  manager.appendCompaction('此前讨论的摘要', null, 2010);
  f.service.piContextCache?.clear();
  const unknown = await query(f);
  assert.equal(unknown.inputTokens, null); assert.equal(unknown.totals.total, 2010);
  await run(f); assert.ok(budget.inputTokens > 0);
  assert.equal((await query(f)).inputTokens, 2010);
});

test('automatic output budget agrees between UI and transport and bypasses the old character estimate', async t => {
  const f = fixture(t, async (provider, key, context, options) => {
    const result = await transport.generate(provider, key, context, { ...options, fetchImpl: async (_url, request) => {
      const body = JSON.parse(request.body);
      assert.equal(body.max_tokens, preview.outputTokens);
      assert.deepEqual(body.stream_options, { include_usage: true });
      return new Response(JSON.stringify({ choices: [{ message: { content: '回答' }, finish_reason: 'stop' }], usage: { prompt_tokens: 123, completion_tokens: 4 } }), { headers: { 'content-type': 'application/json' } });
    } });
    return result;
  });
  // A tight window that fits Pi's estimate but would fail the former +1024 heuristic.
  const base = await query(f, { draft: '测试草稿' });
  f.store.transact(state => { const p = state.providers[0]; p.contextTokens = base.inputTokens + 500; p.maxTokens = 4096; p.limitMode = 'auto'; });
  const preview = await query(f, { draft: '测试草稿' });
  assert.equal(preview.outputTokens, 468);
  await run(f);
  const last = f.store.getBook(f.novelId).messages.filter(m => m.role === 'user').at(-1);
  assert.equal(last.status, 'done', last.error);
  assert.equal((await query(f)).inputTokens, 127);
});

test('OpenAI and Anthropic JSON/SSE caches map to SDK usage once, including failed or interrupted responses', async t => {
  for (const protocol of ['openai', 'anthropic']) for (const streaming of [false, true]) {
    const raw = protocol === 'openai' ? { prompt_tokens: 1000, completion_tokens: 50, prompt_tokens_details: { cached_tokens: 400 }, completion_tokens_details: { reasoning_tokens: 20 } }
      : { input_tokens: 600, output_tokens: 50, cache_read_input_tokens: 300, cache_creation_input_tokens: 100 };
    const json = protocol === 'openai' ? { choices: [{ message: { content: '回答' }, finish_reason: 'stop' }], usage: raw }
      : { content: [{ type: 'text', text: '回答' }], stop_reason: 'end_turn', usage: raw };
    const stream = protocol === 'openai' ? [
      { choices: [{ delta: { content: '回答' }, finish_reason: 'stop' }], usage: { ...raw, completion_tokens: 0 } }, { choices: [], usage: raw }, '[DONE]',
    ] : [
      { type: 'message_start', message: { usage: { ...raw, output_tokens: 0 } } },
      { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '回答' } },
      { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 50 } }, { type: 'message_stop' },
    ];
    const f = fixture(t, (p, k, c, o) => transport.generate(p, k, c, { ...o, fetchImpl: async () => new Response(streaming ? stream.map(v => 'data: ' + (typeof v === 'string' ? v : JSON.stringify(v)) + '\n\n').join('') : JSON.stringify(json), { headers: { 'content-type': streaming ? 'text/event-stream' : 'application/json' } }) }));
    f.store.transact(state => { state.providers[0].protocol = protocol; });
    await run(f); const usage = await query(f);
    assert.equal(usage.inputTokens, 1050, protocol + streaming); assert.equal(usage.totals.total, 1050);
    assert.equal(usage.totals.input, 600); assert.equal(usage.totals.output, 50);
    assert.equal(usage.totals.cacheRead, protocol === 'openai' ? 400 : 300);
    assert.equal(usage.totals.cacheWrite, protocol === 'openai' ? 0 : 100);
  }
  const f = fixture(t, async (_p, _k, _c, { onUsage }) => { onUsage({ input: 1000, output: 40, cacheRead: 200 }); throw new Error('流中断'); });
  await run(f); const failed = await query(f);
  assert.equal(failed.totals.total, 1040); assert.notEqual(failed.inputTokens, 1040);
  assert.equal(failed.incompleteResponses, 0);
});

test('live usage keeps its running model limits, then refreshes to changed settings after completion', async t => {
  const f = fixture(t, async (_p, _k, _c, { budget }) => {
    f.store.transact(state => { state.providers[0].contextTokens = 64000; state.providers[0].maxTokens = 512; });
    const running = await query(f);
    assert.equal(running.windowTokens, budget.windowTokens);
    assert.equal(running.outputTokens, budget.outputTokens);
    return response({ input: 1000, output: 10 });
  });
  await query(f);
  await run(f);
  const finished = await query(f);
  assert.equal(finished.windowTokens, 64000); assert.equal(finished.outputTokens, 512);
});

test('a partial usage report survives transport failure without replacing the context estimate', async t => {
  const f = fixture(t, async (_p, _k, _c, { onUsage }) => { onUsage({ input: 800, cacheRead: 200 }); throw new Error('用量到达后连接中断'); });
  await run(f);
  const usage = await query(f);
  assert.deepEqual(usage.totals, { input: 600, output: 0, cacheRead: 200, cacheWrite: 0, total: 800 });
  assert.notEqual(usage.inputTokens, 800); assert.equal(usage.incompleteResponses, 1);
  assert.equal(entries(f).filter(e => e.type === 'usage').length, 1);
});
