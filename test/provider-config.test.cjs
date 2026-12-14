const { test } = require('node:test');
const assert = require('node:assert/strict');
const { presets, capabilities, thinkingEnabled, limitsFor } = require('../src/shared/provider-config.js');
const { requestBody, generate, endpoint } = require('../src/shared/providers.cjs');
const { validateProvider } = require('../src/shared/mobile-agent.cjs');
const ctx = { system: 'stable', messages: [{ role: 'user', content: '写作' }] };
const provider = (name, model, thinking = true) => { const p = { ...presets[name], model, thinkingEnabled: thinking }; const limits = limitsFor(p); return { ...p, ...(limits ? { contextTokens: limits.contextTokens } : {}) }; };

test('K3 uses completion tokens, usage reporting and validated reasoning effort on official endpoints only', () => {
  const p = provider('Kimi', 'kimi-k3');
  for (const baseUrl of ['https://api.moonshot.cn/v1', 'https://api.moonshot.ai/v1/chat/completions/']) {
    for (const effort of [undefined, 'low', 'high', 'max']) {
      const input = { ...p, baseUrl, reasoningEffort: effort };
      const body = requestBody(input, ctx);
      assert.equal(body.max_tokens, undefined);
      assert.equal(body.max_completion_tokens, p.maxTokens);
      assert.equal(body.reasoning_effort, effort ?? 'max');
      assert.deepEqual(body.stream_options, { include_usage: true });
      assert.equal(body.thinking, undefined);
      assert.equal(validateProvider(input).reasoningEffort, effort ?? 'max');
      assert.equal(requestBody({ ...input, maxTokens: 256 }, ctx).max_completion_tokens, 256);
    }
  }
  assert.throws(() => requestBody({ ...p, reasoningEffort: 'medium' }, ctx), /思考强度/);
  assert.throws(() => validateProvider({ ...p, reasoningEffort: 'medium' }), /思考强度/);
  for (const input of [
    { ...p, model: 'kimi-k2.6' }, { ...p, model: 'kimi-k3-custom' },
    { ...p, baseUrl: 'https://proxy.example/v1' }, { ...p, baseUrl: 'https://api.moonshot.cn/unknown' },
    { ...p, protocol: 'anthropic' },
  ]) {
    const body = requestBody({ ...input, reasoningEffort: 'low' }, ctx);
    assert.equal(body.max_completion_tokens, undefined);
    assert.equal(body.max_tokens, p.maxTokens);
    assert.equal(body.reasoning_effort, undefined);
    assert.equal(body.stream_options, undefined);
  }
});

test('official provider defaults, model-specific thinking and generic API isolation', () => {
  assert.equal(endpoint(presets.Kimi), 'https://api.moonshot.cn/v1/chat/completions');
  assert.equal(endpoint(presets.GLM), 'https://open.bigmodel.cn/api/paas/v4/chat/completions');
  for (const [name, model] of [['Kimi', 'kimi-k2.5'], ['Kimi', 'kimi-k2.6'], ['GLM', 'glm-4.7'], ['GLM', 'glm-5.2']]) {
    for (const enabled of [true, false]) {
      const p = provider(name, model, enabled), body = requestBody(p, ctx);
      assert.equal(body.thinking.type, enabled ? 'enabled' : 'disabled');
      assert.equal(validateProvider(p).thinkingEnabled, enabled);
      assert.equal(body.temperature, undefined);
    }
  }
  for (const model of ['kimi-k2-thinking', 'kimi-k2.7-code', 'kimi-k3']) {
    const p = provider('Kimi', model, false);
    assert.equal(capabilities(p).thinking, 'always');
    assert.equal(thinkingEnabled(p), true);
    assert.equal(requestBody(p, ctx).thinking, undefined);
  }
  const glm = provider('GLM', 'glm-5.3', false);
  assert.deepEqual(requestBody(glm, ctx).thinking, { type: 'enabled', clear_thinking: false });
  assert.equal(validateProvider(glm).thinkingEnabled, true);
  for (const baseUrl of ['https://api.moonshot.cn.attacker.example/v1', 'https://proxy.example/v1']) {
    const p = { ...presets.Kimi, baseUrl };
    assert.equal(capabilities(p).reasoning, false);
    assert.equal(requestBody(p, ctx).thinking, undefined);
  }
  assert.equal(requestBody(provider('Kimi', 'moonshot-v1-8k'), ctx).thinking, undefined);
  assert.equal(requestBody(provider('GLM', 'glm-4'), ctx).thinking, undefined);
  assert.equal(capabilities({ ...presets.Kimi, protocol: 'anthropic' }).reasoning, false);
});

for (const name of ['Kimi', 'GLM']) test(`${name} streaming reasoning, tool calls and full reasoning replay`, async () => {
  const p = presets[name];
  let reasoning = '', sent;
  const frame = data => 'data: ' + JSON.stringify(data) + '\n\n';
  const frames = frame({ choices: [{ delta: { reasoning_content: '先查看文件。' } }] }) +
    frame({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'read1', type: 'function', function: { name: 'Read', arguments: '{"file_path":' } }] } }] }) +
    frame({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '"正文/第一章.md"}' } }] }, finish_reason: 'tool_calls' }] }) + 'data: [DONE]\n\n';
  const first = await generate(p, 'mock-key', ctx, { onReasoning: text => reasoning += text, fetchImpl: async (url, init) => {
    assert.equal(url, endpoint(p)); assert.equal(init.headers.authorization, 'Bearer mock-key');
    return new Response(frames, { headers: { 'content-type': 'text/event-stream' } });
  } });
  assert.equal(reasoning, '先查看文件。');
  assert.equal(first.calls[0].arguments, '{"file_path":"正文/第一章.md"}');
  const next = { ...ctx, messages: [...ctx.messages, first.assistantMessage, { role: 'tool', tool_call_id: 'read1', content: '正文内容' }] };
  const second = await generate(p, 'mock-key', next, { fetchImpl: async (_url, init) => {
    sent = JSON.parse(init.body);
    return new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content: '完成', reasoning_content: '已读完。' }, finish_reason: 'stop' }] }), { headers: { 'content-type': 'application/json' } });
  } });
  assert.deepEqual(sent.messages[2], first.assistantMessage);
  assert.equal(sent.messages[3].tool_call_id, 'read1');
  assert.equal(second.text, '完成'); assert.equal(second.assistantMessage.reasoning_content, '已读完。');
});
