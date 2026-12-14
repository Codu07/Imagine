'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Store } = require('../src/main/store.cjs');
const { Service } = require('../src/main/service.cjs');
const config = require('../src/shared/provider-config.js');
const { generate, requestBody, endpoint } = require('../src/shared/providers.cjs');
const { modelsEndpoint, fetchModels } = require('../src/main/model-discovery.cjs');
const preset = config.presets.MiniMax;
const context = { system: '写作助手', messages: [{ role: 'user', content: '试写' }], tools: [] };
const models = ['MiniMax-M4', 'MiniMax-M3.1-Flash'];
const efforts = ['low', 'medium', 'high', 'xhigh', 'max'];

test('desktop MiniMax presets select both official regions, preserve model casing and separate recommended and maximum output', async () => {
  config.enableDesktopProviders();
  assert.equal(config.catalog.filter(m => m.vendor === 'MiniMax').length, 2);
  assert.equal(preset.model, models[0]);
  assert.equal(preset.baseUrl, 'https://api.minimax.cn/anthropic/v1');
  for (const region of ['cn', 'io']) {
    const base = 'https://api.minimax.' + region + '/anthropic/v1';
    const p = { ...preset, baseUrl: base + '/messages/' };
    assert.equal(endpoint(p), base + '/messages');
    assert.equal(modelsEndpoint(p), base + '/models');
    assert.deepEqual(config.modelOptionsFor(p), models);
    const actual = await fetchModels(p, 'mock', { fetchImpl: async (url, init) => {
      assert.equal(url, base + '/models?limit=1000');
      assert.equal(init.headers['x-api-key'], 'mock');
      return Response.json({ data: models.map(id => ({ id })), has_more: false });
    } });
    assert.deepEqual(actual.sort(), [...models].sort());
    for (const [model, outputLimit] of [[models[0], 262144], [models[1], 524288]]) {
      const input = { ...p, model, maxTokens: 256, contextTokens: 4096 };
      assert.deepEqual(config.providerBudget(input), { maxTokens: 131072, contextTokens: 1000000, limitMode: 'auto' });
      const manual = { ...p, model, limitMode: 'manual', maxTokens: outputLimit };
      assert.equal(config.providerBudget(manual).maxTokens, outputLimit);
      assert.throws(() => config.providerBudget({ ...manual, maxTokens: outputLimit + 1 }), /官方上限/);
      assert.throws(() => config.providerBudget({ ...manual, contextTokens: 1000001 }), /官方上限/);
    }
  }
});

test('MiniMax uses Anthropic effort only on supported endpoints and models', () => {
  for (const model of models) {
    const p = { ...preset, model, thinkingEnabled: false };
    assert.equal(config.thinkingEnabled(p), true);
    assert.deepEqual(config.capabilities(p).reasoningEfforts, efforts);
    for (const reasoningEffort of [undefined, ...efforts]) {
      const body = requestBody({ ...p, reasoningEffort }, context, { outputTokens: 3000 });
      assert.equal(body.model, model);
      assert.deepEqual(body.output_config, { effort: reasoningEffort ?? 'medium' });
      assert.equal(body.max_tokens, 3000);
      for (const key of ['thinking', 'reasoning_effort', 'max_completion_tokens', 'stream_options']) assert.equal(key in body, false);
    }
    assert.throws(() => requestBody({ ...p, reasoningEffort: 'none' }, context), /思考强度/);
  }
  for (const change of [{ protocol: 'openai' }, { model: 'MiniMax-M3' }, { model: 'MiniMax-M4-other' },
    { baseUrl: 'https://api.minimax.cn.attacker.example/anthropic/v1' }, { baseUrl: 'https://api.minimax.cn/proxy/v1' },
    { baseUrl: 'https://api.minimax.cn/anthropic/v1/chat/completions' }, { baseUrl: config.presets.Anthropic.baseUrl }]) {
    const p = { ...preset, ...change };
    assert.equal(config.limitsFor(p), null);
    assert.equal(config.reasoningEffort(p), undefined);
    assert.equal(requestBody(p, context).output_config, undefined);
  }
});

test('MiniMax streamed thinking and tool blocks survive replay, without OpenAI fields', async () => {
  const ctx = { ...context, tools: [{ name: 'read', description: '读取', parameters: { type: 'object' } }] };
  const blocks = [
    { type: 'message_start', message: { usage: { input_tokens: 102, cache_read_input_tokens: 20 } } },
    { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: '核对文件' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'mock-signature' } },
    { type: 'content_block_stop', index: 0 },
    { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'r', name: 'read', input: {} } },
    { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{"path":' } },
    { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '"正文/草稿.md"}' } },
    { type: 'content_block_stop', index: 1 },
    { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 24 } },
    { type: 'message_stop' },
  ];
  let thinking = '';
  const result = await generate(preset, 'mock', ctx, { onReasoning: text => { thinking += text; }, fetchImpl: async (url, init) => {
    assert.equal(url, preset.baseUrl + '/messages');
    assert.equal(init.headers['x-api-key'], 'mock');
    assert.equal(JSON.parse(init.body).tools[0].input_schema.type, 'object');
    return new Response(blocks.map(b => 'data: ' + JSON.stringify(b) + '\n\n').join(''), { headers: { 'content-type': 'text/event-stream' } });
  } });
  assert.equal(thinking, '核对文件');
  assert.deepEqual(result.usage, { input: 102, output: 24, cacheRead: 20 });
  const body = requestBody(preset, { ...ctx, messages: [...ctx.messages, result.assistantMessage] });
  assert.deepEqual(body.messages.at(-1), { role: 'assistant', content: [
    { type: 'thinking', thinking, signature: 'mock-signature' },
    { type: 'tool_use', id: 'r', name: 'read', input: { path: '正文/草稿.md' } },
  ] });
});

test('MiniMax save, connection test and title requests keep the configured writing effort separate', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imagine-minimax-'));
  const store = new Store(dir);
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (url !== preset.baseUrl + '/messages') return new Response('', { status: 404 });
    requests.push(JSON.parse(init.body));
    return Response.json({ type: 'message', stop_reason: 'end_turn', content: [{ type: 'text', text: ['OK', '一封来信', '灯塔来信'][requests.length - 1] }] });
  });
  const service = new Service(store, { available: () => true, encrypt: () => 'encrypted', decrypt: () => 'mock-key' });
  t.after(() => { service.cancelAll(); store.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const id = service.saveProvider({ ...preset, apiKey: 'mock-key', reasoningEffort: 'xhigh' });
  assert.deepEqual(await service.testProvider(id), { ok: true, text: 'OK' });
  const novelId = store.state.novels[0].id, sessionId = service.createSession({ novelId });
  const idle = new Promise(resolve => { service.emit = e => { if (e.type === 'idle') resolve(); }; });
  service.start({ novelId, sessionId, text: '关于灯塔的故事' });
  await idle;
  for (let i = 0; i < 200 && service.titleJobs.size; i++) await new Promise(resolve => setTimeout(resolve, 5));
  assert.deepEqual(requests.map(r => [r.output_config.effort, r.max_tokens, r.tools?.length]), [
    ['low', 4096, undefined], ['xhigh', 131072, 4], ['low', 4096, undefined],
  ]);
  assert.ok(requests.every(r => !r.thinking));
  assert.equal(store.getBook(novelId).sessions.find(s => s.id === sessionId).title, '灯塔来信');
  assert.equal(store.database.load().providers.find(p => p.id === id).reasoningEffort, 'xhigh');
  assert.throws(() => service.saveProvider({ ...preset, id, baseUrl: 'https://api.minimax.io/anthropic/v1' }), /API Key/);
  service.saveProvider({ ...config.presets.Kimi, id, model: 'kimi-k3', apiKey: 'new-key', limitMode: 'auto' });
  assert.equal(store.database.load().providers.find(p => p.id === id).reasoningEffort, 'max');
});

test('MiniMax errors hint at the site and overload, leaving other endpoints unchanged', async () => {
  for (const [status, match] of [[401, /订阅 Key/], [529, /过载/]]) {
    await assert.rejects(generate(preset, 'mock', context, { fetchImpl: async () => new Response('', { status }) }), match);
  }
});
