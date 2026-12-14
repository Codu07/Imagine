const { test } = require('node:test');
const assert = require('node:assert/strict');
const { presets, catalog, limitsFor, providerBudget } = require('../src/shared/provider-config.js');
const { requestBody, checkContext, contextUsage } = require('../src/shared/providers.cjs');
const context = { system: 'stable', messages: [{ role: 'user', content: 'hello' }] };
function automatic(name, model) { const p = { ...presets[name], model, limitMode: 'auto' }; return { ...p, ...providerBudget(p) }; }

test('model limits use exact official endpoint and model identity; unknowns require manual input', () => {
  assert.equal(limitsFor({ ...presets.Kimi, model: 'kimi-k3' }).contextTokens, 1048576);
  assert.equal(limitsFor(presets.Kimi).contextTokens, 262144);
  assert.equal(limitsFor({ ...presets.GLM, model: 'glm-5.1' }).contextTokens, 200000);
  assert.equal(limitsFor({ ...presets.OpenAI, model: 'gpt-5.5' }).maxTokens, 128000);
  for (const p of [
    { ...presets.Kimi, model: 'kimi-k3-custom' },
    { ...presets.Kimi, baseUrl: 'https://proxy.example/v1' },
    { ...presets.Kimi, baseUrl: 'https://api.moonshot.cn/unknown' },
    { ...presets.Kimi, protocol: 'anthropic' },
  ]) { assert.equal(limitsFor(p), null); assert.throws(() => providerBudget({ ...p, limitMode: 'auto' }), /尚未收录/); }
  assert.ok(limitsFor({ ...presets.Kimi, baseUrl: presets.Kimi.baseUrl + '/chat/completions/' }));
  assert.equal(providerBudget({ limitMode: 'manual', maxTokens: 4096, contextTokens: 8192 }).maxTokens, 4096);
  assert.throws(() => providerBudget({ ...presets.GLM, model: 'glm-5.1', limitMode: 'manual', contextTokens: 1000000 }), /官方上限/);
  assert.throws(() => providerBudget({ ...presets.Kimi, limitMode: 'invalid' }), /模式/);
});

test('every catalog entry saves its exact documented budgets and builds a valid request', () => {
  for (const limits of catalog) {
    const p = automatic(limits.vendor, limits.model);
    assert.equal(p.maxTokens, limits.maxTokens); assert.equal(p.contextTokens, limits.contextTokens);
    const body = requestBody(p, context);
    const usage = checkContext(context, p, body);
    assert.ok(usage.inputTokens + usage.outputTokens <= usage.windowTokens, limits.model);
    assert.ok(usage.outputTokens <= limits.maxTokens);
    assert.equal(body.messages.filter(m => m.role === 'user')[0].content, 'hello');
  }
});

test('automatic output shrinks to remaining context without truncating input; manual limits still fail', () => {
  const p = automatic('Kimi', 'kimi-k3');
  const snapshot = structuredClone(context);
  const body = requestBody(p, context);
  assert.equal(body.max_tokens, undefined);
  assert.ok(body.max_completion_tokens < p.maxTokens);
  assert.equal(contextUsage(context, p, body).outputTokens, body.max_completion_tokens);
  assert.doesNotThrow(() => checkContext(context, p, body));
  assert.deepEqual(context, snapshot);
  const full = { system: 's', messages: [{ role: 'user', content: 'a'.repeat(3500000) }] };
  const fullBody = requestBody(p, full);
  assert.equal(fullBody.messages[1].content.length, 3500000);
  assert.throws(() => checkContext(full, p, fullBody), /历史未截断/);
  const manual = { ...p, limitMode: 'manual' };
  assert.throws(() => checkContext(context, manual, requestBody(manual, context)), /历史未截断/);
});

test('OpenAI reasoning models use completion token field; title overrides remain small', () => {
  const p = automatic('OpenAI', 'gpt-5.5');
  const body = requestBody(p, context);
  assert.equal(body.max_tokens, undefined); assert.equal(body.max_completion_tokens, 128000);
  assert.equal(requestBody({ ...p, maxTokens: 256 }, context).max_completion_tokens, 256);
  assert.equal(requestBody(automatic('OpenAI', 'gpt-4o'), context).max_tokens, 16384);
});
