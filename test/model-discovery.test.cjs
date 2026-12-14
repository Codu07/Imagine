const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { presets, modelOptionsFor } = require('../src/shared/provider-config.js');
const { modelsEndpoint, fetchModels } = require('../src/main/model-discovery.cjs');
const { Store } = require('../src/main/store.cjs');
const { Service } = require('../src/main/service.cjs');
const json = data => new Response(JSON.stringify(data), { headers: { 'content-type': 'application/json' } });

test('Preset suggestions belong only to the selected official provider; custom URLs start empty', () => {
  for (const [name, prefix] of [['DeepSeek', 'deepseek-'], ['Kimi', 'kimi-'], ['GLM', 'glm-'], ['OpenAI', 'gpt-'], ['Anthropic', 'claude-']]) {
    const options = modelOptionsFor(presets[name]);
    assert.ok(options.length > 0);
    assert.ok(options.every(model => model.startsWith(prefix)), name);
  }
  assert.deepEqual(modelOptionsFor({ ...presets.Kimi, baseUrl: 'https://api.moonshot.ai/v1/chat/completions' }), modelOptionsFor(presets.Kimi));
  for (const baseUrl of ['https://proxy.example/v1', 'https://api.moonshot.cn.attacker.example/v1', 'https://api.moonshot.cn/other', 'not-url']) assert.deepEqual(modelOptionsFor({ ...presets.Kimi, baseUrl }), []);
  assert.deepEqual(modelOptionsFor({ ...presets.Kimi, protocol: 'anthropic' }), []);
});

test('Discovery derives the models endpoint from validated connection settings', () => {
  assert.equal(modelsEndpoint(presets.DeepSeek), 'https://api.deepseek.com/models');
  assert.equal(modelsEndpoint(presets.Kimi), 'https://api.moonshot.cn/v1/models');
  assert.equal(modelsEndpoint(presets.GLM), 'https://open.bigmodel.cn/api/paas/v4/models');
  assert.equal(modelsEndpoint(presets.Anthropic), 'https://api.anthropic.com/v1/models');
  assert.equal(modelsEndpoint({ ...presets.Kimi, baseUrl: 'https://proxy.example/v1/chat/completions/' }), 'https://proxy.example/v1/models');
  for (const baseUrl of ['http://remote.example/v1', 'https://name:secret@example.com/v1', 'https://example.com/v1?key=secret', 'file:///tmp/models']) assert.throws(() => modelsEndpoint({ ...presets.Kimi, baseUrl }));
});

test('OpenAI-compatible discovery reads model IDs without a generation request and normalizes duplicates', async t => {
  const requests = [];
  const server = http.createServer((req, res) => {
    requests.push({ method: req.method, url: req.url, key: req.headers.authorization });
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ data: [{ id: 'kimi-new' }, { id: ' kimi-new ' }, { id: 'custom/another' }, { id: '' }, { id: 'bad\nvalue' }, { id: 12 }] }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const models = await fetchModels({ protocol: 'openai', baseUrl: `http://127.0.0.1:${server.address().port}/v1` }, 'test-key');
  assert.deepEqual(models, ['custom/another', 'kimi-new']);
  assert.deepEqual(requests, [{ method: 'GET', url: '/v1/models', key: 'Bearer test-key' }]);
});

test('Anthropic discovery uses API-key headers and follows bounded cursor pagination', async () => {
  let count = 0;
  const models = await fetchModels(presets.Anthropic, 'test-key', { fetchImpl: async (url, init) => {
    assert.equal(init.headers['x-api-key'], 'test-key'); assert.equal(init.headers.authorization, undefined);
    assert.equal(init.headers['anthropic-version'], '2023-06-01'); assert.equal(init.redirect, 'error');
    assert.equal(new URL(url).searchParams.get('limit'), '1000');
    if (++count === 1) return json({ data: [{ id: 'claude-first' }], has_more: true, last_id: 'claude-first' });
    assert.equal(new URL(url).searchParams.get('after_id'), 'claude-first');
    return json({ data: [{ id: 'claude-second' }], has_more: false });
  } });
  assert.deepEqual(models, ['claude-first', 'claude-second']); assert.equal(count, 2);
  await assert.rejects(fetchModels(presets.Anthropic, '', { fetchImpl: async () => json({ data: [{ id: 'same' }], has_more: true, last_id: 'same' }) }), /分页信息无效/);
});

test('Discovery rejects unsupported, malformed and oversized responses without echoing response bodies', async () => {
  for (const status of [401, 403, 404, 405, 429, 500]) {
    await assert.rejects(fetchModels(presets.Kimi, 'private-key', { fetchImpl: async () => new Response('private-key echoed by server', { status }) }), error => error.message.includes(String(status)) && !error.message.includes('private-key'));
  }
  for (const response of [new Response('<html>'), json({ models: [] }), json({ data: [{ id: null }] })]) await assert.rejects(fetchModels(presets.Kimi, '', { fetchImpl: async () => response }), /模型列表|模型 ID/);
  await assert.rejects(fetchModels(presets.Kimi, '', { fetchImpl: async () => new Response('x'.repeat(2 * 1024 * 1024 + 1)) }), /响应过大/);
  assert.deepEqual(await fetchModels(presets.Kimi, '', { fetchImpl: async () => json({ data: [] }) }), []);
});

test('Redirects never receive discovery credentials; timeouts report a bounded failure', async t => {
  let redirected = 0;
  const server = http.createServer((req, res) => {
    if (req.url === '/v1/models') { res.writeHead(302, { location: '/elsewhere' }); res.end(); }
    else { redirected++; res.end('{}'); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  await assert.rejects(fetchModels({ protocol: 'openai', baseUrl: `http://127.0.0.1:${server.address().port}/v1` }, 'key'), /重定向/);
  assert.equal(redirected, 0);
  const controller = new AbortController();
  await assert.rejects(fetchModels(presets.Kimi, '', { signal: controller.signal, fetchImpl: async () => { controller.abort(); throw new Error('private network detail'); } }), /超时/);
});

test('Discovery can reuse a saved key only for the same endpoint and protocol, without saving form edits', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imagine-models-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = new Store(dir), requests = [];
  const vault = { available: () => true, encrypt: s => Buffer.from(s).toString('base64'), decrypt: s => Buffer.from(s, 'base64').toString() };
  const service = new Service(store, vault, () => {}, { fetchModelsImpl: async (url, init) => { requests.push({ url, headers: init.headers }); return json({ data: [{ id: 'new-model' }] }); } });
  const id = service.saveProvider({ ...presets.Kimi, apiKey: 'saved-key' });
  const before = JSON.stringify(store.state), disk = JSON.stringify(store.database.load());
  assert.deepEqual(await service.listProviderModels({ id, ...presets.Kimi }), { models: ['new-model'] });
  assert.equal(requests[0].headers.authorization, 'Bearer saved-key');
  for (const change of [{ baseUrl: presets.GLM.baseUrl }, { baseUrl: 'https://api.moonshot.cn/other' }, { protocol: 'anthropic' }]) await assert.rejects(service.listProviderModels({ id, ...presets.Kimi, ...change }), /重新填写/);
  assert.equal(requests.length, 1);
  await service.listProviderModels({ id, ...presets.GLM, apiKey: 'new-key' });
  assert.equal(requests[1].headers.authorization, 'Bearer new-key');
  assert.equal(JSON.stringify(store.state), before);
  assert.equal(JSON.stringify(store.database.load()), disk);
  await assert.rejects(service.listProviderModels({ ...presets.Kimi }), /先填写 API Key/);
});
