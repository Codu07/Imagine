const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Store } = require('../src/main/store.cjs');
const { Service } = require('../src/main/service.cjs');
const vault = { available: () => true, encrypt: s => 'encrypted:' + Buffer.from(s).toString('base64'), decrypt: s => Buffer.from(s.slice(10), 'base64').toString() };
function fixture(t, options = {}) { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imagine-react-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true })); const store = new Store(dir), service = new Service(store, vault, () => {}, options); service.saveProvider({ name: 'test', protocol: 'openai', baseUrl: 'http://127.0.0.1:4189', model: 'test', maxTokens: 4096 }); return { store, service, dir }; }
test('K3 reasoning effort persists, retains old defaults and is removed on model change', t => {
  const f = fixture(t);
  const input = { name: 'Kimi', protocol: 'openai', baseUrl: 'https://api.moonshot.cn/v1', model: 'kimi-k3', maxTokens: 4096, contextTokens: 262144, apiKey: 'mock-key' };
  const id = f.service.saveProvider(input);
  assert.equal(new Store(f.dir).state.providers.find(p => p.id === id).reasoningEffort, 'max');
  f.service.saveProvider({ ...input, id, reasoningEffort: 'low' });
  f.service.saveProvider({ ...input, id, name: 'Renamed' });
  assert.equal(new Store(f.dir).state.providers.find(p => p.id === id).reasoningEffort, 'low');
  assert.throws(() => f.service.saveProvider({ ...input, id, reasoningEffort: 'invalid' }), /思考强度/);
  f.service.saveProvider({ ...input, id, model: 'kimi-k2.6' });
  assert.equal(new Store(f.dir).state.providers.find(p => p.id === id).reasoningEffort, undefined);
});
test('encrypted keys are excluded from UI state and cannot follow a changed provider origin', t => {
  const f = fixture(t), input = { name: 'DeepSeek', protocol: 'openai', baseUrl: 'https://api.deepseek.com', model: 'deepseek-flash', maxTokens: 8192, apiKey: 'secret-value' };
  const id = f.service.saveProvider(input); assert.equal(JSON.stringify(f.service.state()).includes('secret-value'), false);
  assert.equal(fs.readFileSync(f.store.database.file).includes(Buffer.from('secret-value')), false);
  assert.throws(() => f.service.saveProvider({ ...input, id, apiKey: '', baseUrl: 'https://different.example.com' }), /API Key/);
});

test('Kimi and GLM settings persist thinking controls and provider budgets', t => {
  const { presets } = require('../src/shared/provider-config.js');
  const f = fixture(t);
  for (const name of ['Kimi', 'GLM']) {
    const id = f.service.saveProvider({ ...presets[name], apiKey: 'test-key' });
    const saved = new Store(f.dir).state.providers.find(p => p.id === id);
    assert.equal(saved.thinkingEnabled, true);
    assert.equal(saved.contextTokens, presets[name].contextTokens);
    f.service.saveProvider({ ...saved, thinkingEnabled: false });
    assert.equal(f.store.state.providers.find(p => p.id === id).thinkingEnabled, name === 'GLM');
  }
});

test('automatic model budgets persist on save and follow model changes instead of stale form values', t => {
  const { presets } = require('../src/shared/provider-config.js');
  const f = fixture(t);
  const id = f.service.saveProvider({ ...presets.Kimi, model: 'kimi-k3', limitMode: 'auto', maxTokens: 8192, contextTokens: 512000, apiKey: 'mock-key' });
  let p = new Store(f.dir).state.providers.find(p => p.id === id);
  assert.equal(p.maxTokens, 1048576); assert.equal(p.contextTokens, 1048576); assert.equal(p.limitMode, 'auto');
  f.service.saveProvider({ ...p, model: 'kimi-k2.6' });
  p = new Store(f.dir).state.providers.find(p => p.id === id);
  assert.equal(p.maxTokens, 32768); assert.equal(p.contextTokens, 262144);
  f.service.saveProvider({ ...p, limitMode: 'manual', maxTokens: 4096 });
  assert.equal(new Store(f.dir).state.providers.find(p => p.id === id).maxTokens, 4096);
});
