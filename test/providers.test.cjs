const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { generate, endpoint } = require('./contracts/mobile-providers.cjs');
const context = { system: 'system', messages: [{ role: 'user', content: 'write' }] };
const args = JSON.stringify({ file_path: '正文/章节.md', content: '故事' });
const event = data => 'data: ' + JSON.stringify(data) + '\n\n';
function streamResponse(text) { const bytes = new TextEncoder().encode(text); return new Response(new ReadableStream({ start(controller) { for (let i = 0; i < bytes.length; i += 7) controller.enqueue(bytes.slice(i, i + 7)); controller.close(); } }), { headers: { 'content-type': 'text/event-stream' } }); }
test('OpenAI stream assembles split UTF-8 and tool argument fragments', async () => {
  let request; let streamed = '';
  const frames = event({ choices: [{ delta: { content: '正在写作。' }, finish_reason: null }] }) + event({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call-1', function: { name: 'Write', arguments: args.slice(0, 13) } }] } }] }) + event({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: args.slice(13) } }] }, finish_reason: 'tool_calls' }] }) + 'data: [DONE]\n\n';
  const result = await generate({ protocol: 'openai', baseUrl: 'https://api.deepseek.com', model: 'deepseek-flash' }, 'secret', context, { fetchImpl: async (url, options) => { request = { url, ...options }; return streamResponse(frames); }, onText: delta => { streamed += delta; } });
  assert.equal(result.calls[0].arguments, args); assert.equal(streamed, '正在写作。');
  assert.equal(request.url, 'https://api.deepseek.com/chat/completions');
  assert.equal(JSON.parse(request.body).thinking.type, 'disabled'); assert.equal(request.headers.authorization, 'Bearer secret');
});
test('Anthropic stream handles separate text and input_json_delta blocks', async () => {
  const frames = event({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }) + event({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '你好' } }) + event({ type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'tool-1', name: 'Write' } }) + event({ type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: args } }) + event({ type: 'message_delta', delta: { stop_reason: 'tool_use' } }) + event({ type: 'message_stop' });
  const result = await generate({ protocol: 'anthropic', baseUrl: 'https://api.anthropic.com/v1', model: 'test' }, 'key', context, { fetchImpl: async (_url, options) => { assert.equal(options.headers['x-api-key'], 'key'); assert.equal(JSON.parse(options.body).system, 'system'); return streamResponse(frames); } });
  assert.equal(result.text, '你好'); assert.equal(result.calls[0].arguments, args);
});
test('truncated, malformed and failed streams cannot be committed', async () => {
  const p = { protocol: 'openai', baseUrl: 'https://example.com/v1', model: 'x' };
  await assert.rejects(generate(p, '', context, { fetchImpl: async () => streamResponse(event({ choices: [{ delta: { content: 'partial' } }] })) }), /提前结束/);
  await assert.rejects(generate(p, '', context, { fetchImpl: async () => streamResponse(event({ choices: [{ delta: {}, finish_reason: 'length' }] }) + 'data: [DONE]\n\n') }), /截断/);
  await assert.rejects(generate(p, '', context, { fetchImpl: async () => new Response('bad', { status: 401 }) }), /API Key 无效/);
});

for (const protocol of ['openai', 'anthropic']) for (const wire of ['json', 'sse']) {
  test(`${protocol} ${wire} distinguishes length, filtering and refusal and reports server usage`, async () => {
    const p = { protocol, baseUrl: 'https://example.com/v1', model: 'test', maxTokens: 4096 };
    const cases = protocol === 'openai'
      ? [['length', /输出被截断/], ['content_filter', /内容过滤/], ['refusal', /模型拒绝/]]
      : [['max_tokens', /输出被截断/], ['refusal', /模型拒绝/]];
    for (const [reason, expected] of cases) {
      const message = { content: null, tool_calls: [{ id: 'unsafe-write', type: 'function', function: { name: 'Write', arguments: args } }] };
      const content = [{ type: 'tool_use', id: 'unsafe-write', name: 'Write', input: JSON.parse(args) }];
      let data, frames;
      if (protocol === 'openai') {
        const usage = { prompt_tokens: 123, completion_tokens: 4096, completion_tokens_details: { reasoning_tokens: 4000 } };
        data = { choices: [{ message, finish_reason: reason }], usage };
        frames = event({ choices: [{ delta: { tool_calls: message.tool_calls.map(c => ({ ...c, index: 0 })) }, finish_reason: reason }] }) +
          event({ choices: [], usage }) + 'data: [DONE]\n\n';
      } else {
        data = { content, stop_reason: reason, usage: { input_tokens: 123, output_tokens: 4096 } };
        frames = event({ type: 'message_start', message: { usage: { input_tokens: 123, output_tokens: 0 } } }) +
          event({ type: 'content_block_start', index: 0, content_block: content[0] }) +
          event({ type: 'message_delta', delta: { stop_reason: reason }, usage: { output_tokens: 4000 } }) +
          event({ type: 'message_delta', delta: {}, usage: { output_tokens: 4096 } }) + event({ type: 'message_stop' });
      }
      await assert.rejects(generate(p, '', context, { fetchImpl: async () => wire === 'sse' ? streamResponse(frames) :
        new Response(JSON.stringify(data), { headers: { 'content-type': 'application/json' } }) }), error => {
        assert.match(error.message, expected);
        assert.ok(error.message.includes('结束原因：' + reason));
        assert.match(error.message, /本次响应中的工具均未执行/);
        assert.match(error.message, /请求输出上限：4,096 Token/);
        assert.match(error.message, /输入 123，输出 4,096/);
        if (protocol === 'openai') assert.match(error.message, /其中思考 4,000/);
        if (!['length', 'max_tokens'].includes(reason)) assert.doesNotMatch(error.message, /提高最大输出|输出被截断/);
        return true;
      });
    }
  });
}

test('K3 truncation reports the actual adjusted allowance and explicitly missing usage', async () => {
  const { requestBody } = require('./contracts/mobile-providers.cjs');
  const p = { protocol: 'openai', baseUrl: 'https://api.moonshot.cn/v1', model: 'kimi-k3',
    limitMode: 'auto', maxTokens: 1048576, contextTokens: 1048576, reasoningEffort: 'low' };
  const sent = requestBody(p, context);
  await assert.rejects(generate(p, '', context, { fetchImpl: async (_url, init) => {
    assert.deepEqual(JSON.parse(init.body), sent);
    return streamResponse(event({ choices: [{ delta: { reasoning_content: '思考未完成' }, finish_reason: 'length' }] }) + 'data: [DONE]\n\n');
  } }), error => {
    assert.match(error.message, /降低思考强度/);
    assert.match(error.message, /服务端未返回 Token 用量/);
    assert.ok(error.message.includes(sent.max_completion_tokens.toLocaleString('en-US') + ' Token'));
    return true;
  });
});

test('explicit refusal markers are reported even when finish_reason is stop', async () => {
  const p = { protocol: 'openai', baseUrl: 'https://example.com/v1', model: 'test' };
  for (const wire of ['json', 'sse']) {
    const message = { content: '', refusal: 'Request declined.' };
    await assert.rejects(generate(p, '', context, { fetchImpl: async () => wire === 'json'
      ? new Response(JSON.stringify({ choices: [{ message, finish_reason: 'stop' }], usage: { completion_tokens: 0 } }), { headers: { 'content-type': 'application/json' } })
      : streamResponse(event({ choices: [{ delta: message, finish_reason: 'stop' }], usage: { completion_tokens: 0 } }) + 'data: [DONE]\n\n') }), error => {
      assert.match(error.message, /模型拒绝/);
      assert.match(error.message, /结束原因：stop/);
      assert.match(error.message, /服务端返回拒绝标记/);
      assert.match(error.message, /输出 0 Token/);
      return true;
    });
  }
});
test('real HTTP mock, request cancellation, URL and redirect restrictions', async t => {
  const server = http.createServer((req, res) => { if (req.url === '/slow/chat/completions') return; res.writeHead(200, { 'content-type': 'text/event-stream' }); res.end(event({ choices: [{ delta: { content: 'OK' }, finish_reason: 'stop' }] }) + 'data: [DONE]\n\n'); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); t.after(() => { server.closeAllConnections(); server.close(); });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  assert.equal((await generate({ protocol: 'openai', baseUrl, model: 'x' }, '', context)).text, 'OK');
  await assert.rejects(generate({ protocol: 'openai', baseUrl: baseUrl + '/slow', model: 'x' }, '', context, { signal: AbortSignal.timeout(30) }));
  assert.throws(() => endpoint({ protocol: 'openai', baseUrl: 'http://public.example.com' }), /HTTPS/);
  assert.throws(() => endpoint({ protocol: 'openai', baseUrl: 'https://user:pass@example.com' }), /账号/);
});

test('DeepSeek toggle, streaming reasoning and history round-trip stay separate from prose', async () => {
  const p = { protocol: 'openai', baseUrl: 'https://api.deepseek.com', model: 'deepseek-flash', thinkingEnabled: true };
  const history = { system: 's', messages: [{ role: 'assistant', content: 'earlier', reasoning_content: 'earlier thought' }, { role: 'assistant', content: 'legacy' }, { role: 'user', content: 'next' }] };
  let thoughts = '', prose = '';
  const result = await generate(p, '', history, { onReasoning: d => thoughts += d, onText: d => prose += d, fetchImpl: async (_url, options) => {
    const body = JSON.parse(options.body); assert.equal(body.thinking.type, 'enabled');
    assert.equal(body.messages[1].reasoning_content, 'earlier thought'); assert.equal(body.messages[2].reasoning_content, '');
    return streamResponse(event({ choices: [{ delta: { reasoning_content: '先思考。' } }] }) + event({ choices: [{ delta: { reasoning_content: '再回答。', content: '答案' }, finish_reason: 'stop' }] }) + 'data: [DONE]\n\n');
  } });
  assert.equal(thoughts, '先思考。再回答。'); assert.equal(prose, '答案');
  assert.equal(result.reasoning, thoughts); assert.equal(result.assistantMessage.reasoning_content, thoughts);
  await generate({ ...p, thinkingEnabled: false }, '', history, { fetchImpl: async (_url, options) => {
    assert.equal(JSON.parse(options.body).thinking.type, 'disabled');
    return new Response(JSON.stringify({ choices: [{ message: { content: 'OK' }, finish_reason: 'stop' }] }), { headers: { 'content-type': 'application/json' } });
  } });
  await generate({ ...p, baseUrl: 'https://api.openai.com/v1' }, '', history, { fetchImpl: async (_url, options) => {
    const body = JSON.parse(options.body); assert.equal(body.thinking, undefined); assert.equal(body.messages[1].reasoning_content, undefined);
    return streamResponse(event({ choices: [{ delta: { content: 'OK' }, finish_reason: 'stop' }] }) + 'data: [DONE]\n\n');
  } });
});

test('all valid session messages survive beyond 16 entries, excluding future and other sessions', () => {
  const { contextFor } = require('./contracts/mobile-providers.cjs');
  const messages = Array.from({ length: 51 }, (_, i) => ({ id: String(i), sessionId: 'a', role: i % 2 ? 'assistant' : 'user', status: 'done', text: 'message ' + i }));
  messages.splice(10, 0, { id: 'other', sessionId: 'b', role: 'user', status: 'done', text: 'other session' });
  const book = { title: 'test', documents: [], messages };
  const result = contextFor(book, undefined, '48');
  assert.equal(result.messages.length, 49);
  assert.equal(result.messages[0].content, 'message 0');
  assert.equal(result.messages.at(-1).content, 'message 48');
  assert.ok(!result.messages.some(m => m.content === 'other session'));
});

test('512K token budget replaces character cap, reserves output and includes tool payload', async () => {
  const { checkContext, DEFAULT_CONTEXT_TOKENS } = require('./contracts/mobile-providers.cjs');
  assert.equal(DEFAULT_CONTEXT_TOKENS, 512000);
  const long = { system: 's', messages: [{ role: 'user', content: '小说'.repeat(150000) }] };
  const copy = structuredClone(long);
  const budget = checkContext(long);
  assert.ok(budget.inputTokens > 180000 && budget.inputTokens < 200000);
  assert.deepEqual(long, copy);
  assert.throws(() => checkContext(long, { contextTokens: budget.inputTokens + 8191 }), /历史未截断/);
  assert.doesNotThrow(() => checkContext(long, { contextTokens: budget.inputTokens + 8192 }));
  const p = { protocol: 'openai', baseUrl: 'https://api.deepseek.com', model: 'deepseek-flash', contextTokens: 512000 };
  const toolHistory = { system: 's', messages: [
    { role: 'assistant', content: null, tool_calls: [{ id: 'c', type: 'function', function: { name: 'Read', arguments: '{}' } }], reasoning_content: '思考'.repeat(200000) },
    { role: 'tool', tool_call_id: 'c', content: '内容'.repeat(250000) }
  ] };
  let fetched = false;
  await assert.rejects(generate(p, '', toolHistory, { fetchImpl: async () => { fetched = true; } }), /512,000 Token/);
  assert.equal(fetched, false);
  await generate(p, '', long, { fetchImpl: async (_url, options) => {
    assert.equal(JSON.parse(options.body).messages[1].content, long.messages[0].content);
    return streamResponse(event({ choices: [{ delta: { content: 'OK' }, finish_reason: 'stop' }] }) + 'data: [DONE]\n\n');
  } });
});

test('interrupted runs retain completed results and close unknown calls without executing them', () => {
  const { contextFor } = require('./contracts/mobile-providers.cjs');
  const calls = ['done', 'unknown'].map(id => ({ id, name: 'Read', arguments: '{}' }));
  const assistant = { role: 'assistant', content: null, reasoning_content: 'saved thought', tool_calls: calls.map(c => ({ id: c.id, type: 'function', function: { name: c.name, arguments: c.arguments } })) };
  const book = { title: 'test', documents: [], messages: [
    { id: 'u1', sessionId: 's', role: 'user', status: 'cancelled', text: 'earlier' },
    { id: 'u2', sessionId: 's', role: 'user', status: 'running', text: 'next' }
  ], agentRuns: [{ messageId: 'u1', protocol: 'openai', steps: [{ assistantMessage: assistant, calls }], receipts: { done: { success: true, content: 'actual result' } }, interruptedThinking: [{ text: 'unsaved partial' }] }] };
  const before = JSON.stringify(book);
  const ctx = contextFor(book, null, 'u2');
  assert.equal(ctx.messages.length, 5);
  assert.equal(ctx.messages[1].reasoning_content, 'saved thought');
  assert.equal(JSON.parse(ctx.messages[2].content).content, 'actual result');
  assert.match(JSON.parse(ctx.messages[3].content).error, /结果未知/);
  assert.ok(!JSON.stringify(ctx).includes('unsaved partial'));
  assert.equal(JSON.stringify(book), before);
  const switched = contextFor(book, null, 'u2', 'anthropic');
  assert.ok(switched.messages.every(m => ['user', 'assistant'].includes(m.role)));
  assert.ok(JSON.stringify(switched).includes('actual result'));
});

test('system metadata is title-only; reminders are stable, escaped and shared by both protocols', () => {
  const { contextFor, requestBody } = require('./contracts/mobile-providers.cjs');
  const book = { title: '作品', description: '可变简介', documents: [{ id: 'a', path: '正文/A.md' }, { id: 'b', path: '正文/B.md' }], messages: [
    { id: 'old', role: 'user', status: 'done', text: '旧消息' },
    { id: 'new', role: 'user', status: 'done', text: '新消息', context: { 当前文件路径: '正文/</system_reminder>.md' } },
  ] };
  const first = contextFor(book, 'a', 'new');
  const second = contextFor({ ...book, description: '另一简介' }, 'b', 'new');
  assert.deepEqual(first, second);
  assert.equal(first.messages[0].content, '旧消息');
  assert.ok(first.system.endsWith(JSON.stringify({ 作品名: book.title })));
  assert.ok(!first.system.includes(book.description));
  assert.equal(first.messages[1].content.match(/<\/system_reminder>/g).length, 1);
  for (const protocol of ['openai', 'anthropic']) {
    const body = requestBody({ protocol, model: 'test', baseUrl: 'https://example.com/v1' }, first);
    assert.ok(JSON.stringify(body).includes('system_reminder'));
  }
  book.messages[1].context = { 当前文件路径: null };
  assert.ok(contextFor(book, null, 'new').messages[1].content.includes('"当前文件路径":null'));
});
