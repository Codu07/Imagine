'use strict';
// Real API smoke test. Key enters through stdin, remains in memory only.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const readline = require('node:readline');
const assert = require('node:assert/strict');
const { Store } = require('../src/main/store.cjs');
const { Service } = require('../src/main/service.cjs');

async function main() {
  const input = readline.createInterface({ input: process.stdin });
  const key = await new Promise(resolve => input.once('line', line => { input.close(); resolve(line.trim()); }));
  if (!key) throw new Error('Missing API key on stdin');
  const response = await fetch('https://api.deepseek.com/models', { headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(30000) });
  if (!response.ok) { await response.body?.cancel(); throw new Error(`Models HTTP ${response.status}`); }
  const models = (await response.json()).data.map(m => m.id);
  console.log(JSON.stringify({ models }));
  const model = models.includes('deepseek-flash') ? 'deepseek-flash' : models.includes('deepseek-chat') ? 'deepseek-chat' : models[0];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imagine-deepseek-'));
  const shell = process.platform === 'win32' ? 'powershell' : 'bash';
  const list = process.platform === 'win32' ? 'Get-ChildItem -Name' : 'ls -1';
  let store;
  try {
    store = new Store(dir);
    const vault = { available: () => true, encrypt: () => 'memory-only-key', decrypt: () => key };
    const service = new Service(store, vault);
    const provider = service.saveProvider({ name: 'DeepSeek smoke', protocol: 'openai', baseUrl: 'https://api.deepseek.com', model, maxTokens: 2048, apiKey: key });
    console.log(JSON.stringify({ connection: await service.testProvider(provider), model }));
    const book = store.state.novels[0];
    const started = Date.now();
    let messageId;
    await new Promise(resolve => {
      service.emit = event => {
        if (['round', 'tool', 'error'].includes(event.type)) console.log(JSON.stringify(event));
        if (event.type === 'idle') resolve();
      };
      ({ messageId } = service.start({ novelId: book.id, documentId: book.documents[2].id, text: `这是工具联调任务，请严格按顺序实际执行：1. ${shell} 执行 ${list} 列出项目。2. write 创建 资料/API联调.md，内容严格为「海雾来了。林深握紧怀表。」（不要书名号）。3. read 读取该文件。4. edit 将唯一的「海雾来了」替换为「海雾散去」。5. read 再次读取核对。最后简短报告结果。每步等待工具结果，不要修改其他文件。` }));
    });
    const result = store.getBook(book.id), run = store.getRun(book.id, messageId);
    const message = result.messages.find(m => m.id === messageId);
    assert.equal(message.status, 'done', message.error);
    assert.equal(store.projects.read(book.id, '资料/API联调.md'), '海雾散去。林深握紧怀表。');
    const receipts = Object.values(run.receipts);
    assert.ok(receipts.every(r => r.success));
    assert.deepEqual(run.steps.flatMap(s => s.calls.map(c => c.name)), [shell, 'write', 'read', 'edit', 'read']);
    assert.deepEqual(result.history, []);
    assert.equal(result.documents.find(d => d.path === '资料/API联调.md').content, '海雾散去。林深握紧怀表。');
    console.log(JSON.stringify({ success: true, model, rounds: run.rounds, tools: receipts.length, elapsedMs: Date.now() - started, reply: result.messages.at(-1).text }));
  } finally {
    store?.close();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
