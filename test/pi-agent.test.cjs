const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { desktopWorkspace, linkDirectory } = require('./contracts/desktop-fixture.cjs');
const { Service } = require('../src/main/service.cjs');
const windows = process.platform === 'win32';
const shellName = windows ? 'powershell' : 'bash';
const listCommand = windows ? 'Get-ChildItem -Name' : 'ls -1';
const vault = { available: () => true, encrypt: s => s, decrypt: s => s };
const call = (id, name, args) => ({ id, name, arguments: JSON.stringify(args) });
function response(calls = [], text = '完成') {
  return { text, calls, assistantMessage: { role: 'assistant', content: text, ...(calls.length ? { tool_calls: calls.map(c => ({ id: c.id, type: 'function', function: { name: c.name, arguments: c.arguments } })) } : {}) } };
}
function fixture(t, generate, options = {}) {
  const { dir, openStore } = desktopWorkspace(t, 'pi');
  const store = openStore(), service = new Service(store, vault, () => {}, { generate, ...options });
  service.saveProvider({ name: 'mock', protocol: 'openai', model: 'test', baseUrl: 'http://localhost:4189', maxTokens: 4096 });
  const novelId = store.state.novels[0].id, sessionId = service.createSession({ novelId, title: '测试' });
  return { openStore, store, service, dir, novelId, sessionId };
}
async function run(f, extra = {}, onEvent = () => {}) {
  const idle = new Promise(resolve => { f.service.emit = event => { onEvent(event); if (event.type === 'idle') resolve(); }; });
  const result = f.service.start({ novelId: f.novelId, sessionId: f.sessionId, text: '请完成写作任务', ...extra });
  await idle;
  return result.messageId;
}
const book = f => f.store.getBook(f.novelId);
const user = f => book(f).messages.filter(m => m.sessionId === f.sessionId && m.role === 'user').at(-1);

test('desktop prompts identify the current OS and its shell before inserting user text', async () => {
  const { writingPrompt } = await import('../src/main/agent/writing-resources.mjs');
  for (const [platform, os, shell] of [
    ['win32', 'Windows', 'PowerShell'], ['darwin', 'macOS', 'Bash'], ['linux', 'Linux', 'Bash'],
  ]) {
    const prompt = writingPrompt('书名 {{SHELL_TOOL}}', '保留 {{OS}}', platform);
    assert.ok(prompt.includes('当前工作环境为 ' + os));
    assert.ok(prompt.includes('使用 ' + shell + ' 命令'));
    assert.ok(prompt.includes('调用 `' + shell.toLowerCase() + '` 工具'));
    assert.doesNotMatch(prompt, platform === 'win32' ? /\bbash\b/i : /\bpowershell\b/i);
    assert.ok(prompt.includes('书名 {{SHELL_TOOL}}'));
    assert.ok(prompt.endsWith('保留 {{OS}}'));
  }
});

function assertShellGuidance(system, tools) {
  assert.deepEqual(tools.map(t => t.name).sort(), ['read', shellName, 'edit', 'write'].sort());
  const shell = tools.find(t => t.name === shellName);
  const schema = shell.parameters ?? shell.input_schema;
  assert.deepEqual(schema.required, ['command']);
  assert.equal(schema.properties.timeout.type, 'number');
  assert.match(system, windows ? /使用 PowerShell 命令/ : /使用 Bash 命令/);
  assert.match(shell.description, /stdout and stderr/);
  assert.match(shell.description, /查找文件和检索文本/);
  assert.match(shell.description, windows ? /Get-ChildItem/ : /ls -1/);
  assert.doesNotMatch(shell.description, windows ? /ls -1|\bbash\b/i : /Get-ChildItem|PowerShell/);
  assert.ok(shell.description.includes("rg --files -g '*.md' -- '正文'"));
  assert.ok(shell.description.includes("rg -n -F -- '林舟' ."));
  assert.ok(shell.description.includes("rg -n -- '林舟|林船' '正文'"));
  assert.doesNotMatch(system, /rg --files|rg -n|ls -1|Get-ChildItem/);
}

test('Pi edit and write update the manuscript and preview without creating versions', async t => {
  let n = 0;
  const f = fixture(t, async (_p, _k, context) => {
    assert.match(context.system, /小说创作助理/);
    assert.doesNotMatch(context.system, /版本会自动记录|回滚/);
    assert.doesNotMatch(context.system, /You are an expert coding|coding assistant|CLAUDE\.md/);
    assertShellGuidance(context.system, context.tools);
    if (++n === 1) return response([call('w', 'write', { path: '正文/测试.md', content: '海雾来了。' })], '开始写作');
    assert.ok(context.messages.some(m => m.role === 'tool'));
    if (n === 2) return response([call('e', 'edit', { path: '正文/测试.md', edits: [{ oldText: '来了', newText: '散去' }] })], '修改');
    if (n === 3) return response([
      call('r', 'read', { path: path.join('正文', '测试.md') }),
      call('l', shellName, { command: windows ? "Get-ChildItem -LiteralPath '正文' -Name" : 'ls -1 正文' }),
    ]);
    assert.match(context.messages.find(m => m.tool_call_id === 'r').content, /海雾散去/);
    assert.match(context.messages.find(m => m.tool_call_id === 'l').content, /测试\.md/);
    return response([], '已写好。');
  });
  const events = [];
  await run(f, {}, e => { if (e.type === 'tool') events.push(e); });
  assert.equal(user(f).status, 'done', user(f).error);
  assert.equal(n, 4);
  assert.equal(f.store.projects.read(f.novelId, '正文/测试.md'), '海雾散去。');
  const b = book(f), doc = b.documents.find(d => d.path === '正文/测试.md');
  assert.equal(doc.content, '海雾散去。');
  assert.deepEqual(events.map(e => [e.name, e.documentId]), [['write', doc.id], ['edit', doc.id]]);
  assert.deepEqual(b.history, []);
  assert.equal(b.piOperations, undefined);
  assert.equal(b.messages.some(m => m.changeId), false);
  const saved = b.agentRuns.find(r => r.sessionId === f.sessionId);
  assert.equal(saved.steps.length, 4);
  assert.ok(saved.receipts.w.success && saved.receipts.e.success);
  assert.equal(f.store.database.db.prepare("SELECT count(*) AS n FROM records WHERE kind IN ('history','snapshots','changes','piOperations')").get().n, 0);
  assert.equal(f.store.database.load().novels[0].documents.find(d => d.id === doc.id).content, doc.content);
});

test('Pi histories survive restart and do not depend on SQLite transcript projections', async t => {
  let context;
  const f = fixture(t, async (_p, _k, c) => { context = c; return response([], '第一轮回复'); });
  await run(f, { text: '第一轮问题' });
  assert.equal(user(f).status, 'done', user(f).error);
  f.store.transact(state => { const b = f.store.book(state, f.novelId); b.messages = []; b.agentRuns = []; });
  f.store.close(); f.store = f.openStore();
  f.service = new Service(f.store, vault, () => {}, { generate: async (_p, _k, c) => { context = c; return response([], '第二轮回复'); } });
  await f.service.initialize();
  assert.equal(user(f).text, '第一轮问题');
  await run(f, { text: '第二轮问题' });
  assert.equal(user(f).status, 'done', user(f).error);
  assert.equal(context.messages.filter(m => m.role === 'user').length, 2);
  assert.equal(context.messages.filter(m => m.role === 'assistant').length, 1);
});

const oldShell = windows ? 'bash' : 'powershell';
for (const oldTools of [['ls', 'find', 'grep'], [oldShell]]) test(`resuming a Pi conversation replaces ${oldTools.join(', ')} with the current shell`, async t => {
  let context;
  const f = fixture(t, async (_p, _k, c) => { context = c; return response(); });
  await run(f, { text: '之前的讨论' });
  const meta = book(f).sessions.find(s => s.id === f.sessionId);
  const file = path.join(f.dir, 'pi/sessions', f.novelId, meta.piFile);
  const entries = fs.readFileSync(file, 'utf8').trimEnd().split('\n').map(JSON.parse);
  const system = entries.filter(e => e.message?.role === 'system').map(e => e.message);
  system.find(m => m.sections?.preamble).sections.preamble = '旧版工具说明 ' + oldTools.join(', ');
  const declaration = system.find(m => m.toolsAdded?.some(t => t.name === shellName));
  declaration.toolsAdded = declaration.toolsAdded.filter(t => t.name !== shellName).concat(
    oldTools.map(name => ({ name, description: name, parameters: { type: 'object', properties: {} } })));
  fs.writeFileSync(file, entries.map(e => JSON.stringify(e)).join('\n') + '\n');
  await run(f, { text: '继续讨论' });
  assert.equal(user(f).status, 'done', user(f).error);
  assertShellGuidance(context.system, context.tools);
  assert.doesNotMatch(context.system, /旧版工具说明/);
  assert.match(JSON.stringify(context.messages), /之前的讨论/);
});

test('Pi edit resend creates a durable branch without undoing manuscript edits', async t => {
  let n = 0, context;
  const f = fixture(t, async (_p, _k, c) => { context = c; return ++n === 1 ? response([call('w', 'write', { path: '资料/记录.md', content: '已完成修改' })]) : response([], '回复'); });
  const previous = await run(f, { text: '旧问题' });
  await run(f, { editMessageId: previous, text: '新问题' });
  assert.equal(user(f).status, 'done', user(f).error);
  assert.equal(context.messages.filter(m => m.role === 'user').length, 1);
  assert.doesNotMatch(JSON.stringify(context.messages), /旧问题/);
  assert.equal(f.store.projects.read(f.novelId, '资料/记录.md'), '已完成修改');
  const meta = book(f).sessions.find(s => s.id === f.sessionId);
  const raw = fs.readFileSync(path.join(f.dir, 'pi/sessions', f.novelId, meta.piFile), 'utf8');
  assert.match(raw, /旧问题/); assert.match(raw, /新问题/);
});

test('native shell searches the current work with rg and skips internal history', async t => {
  let n = 0;
  const f = fixture(t, async (_p, _k, context) => {
    if (++n === 1) return response([
      call('g', shellName, { command: "rg -n -F -- '独特标记' .", timeout: 10 }),
      call('f', shellName, { command: "rg --files -g '*.md' -- ." }),
      call('gd', shellName, { command: "rg -n -- '独特标记|另一个' '资料 目录' | " + (windows ? 'Select-Object -First 1' : 'head -n 1') }),
    ]);
    const results = context.messages.filter(m => m.role === 'tool');
    assert.equal(results.length, 3);
    assert.match(results[0].content, /资料 目录[\\/]搜索\.md:1:独特标记/);
    assert.doesNotMatch(JSON.stringify(results), /内部秘密|\.imagine[\\/]/);
    assert.match(results[1].content, /资料 目录[\\/]搜索\.md/);
    assert.match(results[2].content, /资料 目录[\\/]搜索\.md:1:独特标记/);
    return response();
  });
  f.store.projects.write(f.novelId, '资料 目录/搜索.md', '独特标记');
  const secret = path.join(f.store.projects.root(f.novelId), '.imagine'); fs.mkdirSync(secret, { recursive: true }); fs.writeFileSync(path.join(secret, 'secret.md'), '独特标记：内部秘密');
  await run(f);
  assert.equal(user(f).status, 'done', user(f).error);
  assert.equal(book(f).history.filter(h => h.kind === 'ai').length, 0);
  assert.equal(book(f).piOperations?.length || 0, 0);
});

test('a failed shell command returns its exit status and any file change is synced once', async t => {
  const command = windows
    ? "Set-Content -LiteralPath '笔记.md' -Value '临时笔记' -NoNewline -Encoding UTF8\nexit 3"
    : "printf '临时笔记' > '笔记.md' && exit 3";
  let n = 0;
  const f = fixture(t, async (_p, _k, context) => {
    if (++n === 1) return response([call('shell', shellName, { command })]);
    assert.match(context.messages.find(m => m.tool_call_id === 'shell').content, /exited with code 3/);
    assert.equal(book(f).documents.find(d => d.path === '笔记.md')?.content, '临时笔记');
    return response();
  });
  await run(f);
  assert.equal(user(f).status, 'done', user(f).error);
  f.store.syncProject(f.novelId);
  assert.deepEqual(book(f).history, []);
  assert.equal(book(f).agentRuns.find(r => r.sessionId === f.sessionId).receipts.shell.success, false);
});

test('Pi write can overwrite the current file and identical content leaves the editor revision unchanged', async t => {
  let n = 0;
  const f = fixture(t, async () => {
    if (++n === 1) { f.store.projects.write(f.novelId, '资料/变更.md', '用户新写的'); return response([call('w', 'write', { path: '资料/变更.md', content: '按新要求写入' })]); }
    if (n === 2) return response([call('noop', 'write', { path: '资料/变更.md', content: '按新要求写入' })]);
    return response();
  });
  f.store.projects.write(f.novelId, '资料/变更.md', '旧的'); f.store.syncProject(f.novelId);
  const previous = book(f).revision;
  await run(f);
  assert.equal(user(f).status, 'done', user(f).error);
  assert.equal(f.store.projects.read(f.novelId, '资料/变更.md'), '按新要求写入');
  assert.equal(book(f).revision, previous + 1);
  assert.deepEqual(book(f).history, []);
});

test('Pi style is stable across restart and edit-resend; selected-file context belongs to each input', async t => {
  let context;
  const f = fixture(t, async (_p, _k, c) => { context = c; return response(); });
  f.store.projects.write(f.novelId, 'style.md', '冷静而克制');
  const docs = book(f).documents;
  await run(f, { documentId: docs[0].id, text: '先讨论' });
  f.store.projects.write(f.novelId, 'style.md', '热烈而奔放');
  const previous = await run(f, { documentId: docs[1].id, text: '继续讨论' });
  assert.match(context.system, /冷静而克制/); assert.doesNotMatch(context.system, /热烈而奔放/);
  const users = context.messages.filter(m => m.role === 'user');
  assert.match(users[0].content, new RegExp(docs[0].path)); assert.match(users[1].content, new RegExp(docs[1].path));
  await run(f, { editMessageId: previous, documentId: docs[2].id, text: '改后问题' });
  assert.match(context.system, /冷静而克制/); assert.match(context.messages.at(-1).content, new RegExp(docs[2].path));
  f.sessionId = f.service.createSession({ novelId: f.novelId, title: '新风格' }); await run(f);
  assert.match(context.system, /热烈而奔放/);
  assert.equal(book(f).history.filter(h => h.kind === 'ai').length, 0, 'discussion produced no writes');
});

test('cancel after a write preserves its receipt and continuing does not replay the write', async t => {
  let n = 0;
  const f = fixture(t, async () => ++n === 1 ? response([
    call('w', 'write', { path: '资料/保留.md', content: '只写一次' }),
    call('w2', 'write', { path: '资料/不要.md', content: '不要执行' }),
  ]) : response());
  const id = await run(f, {}, event => { if (event.type === 'tool') f.service.cancel(f.novelId); });
  assert.equal(user(f).status, 'cancelled');
  assert.equal(f.store.projects.read(f.novelId, '资料/保留.md'), '只写一次');
  assert.equal(f.store.projects.read(f.novelId, '资料/不要.md'), null);
  await run(f, { retryMessageId: id });
  assert.equal(user(f).status, 'done', user(f).error);
  assert.equal(f.store.projects.read(f.novelId, '资料/不要.md'), null);
  assert.equal(book(f).agentRuns.find(r => r.messageId === id).steps.flatMap(s => s.calls).filter(c => c.id === 'w').length, 1);
  assert.deepEqual(book(f).history, []);
});

test('reused tool IDs cannot overwrite a saved file in a later round or on retry', async t => {
  let n = 0;
  const f = fixture(t, async () => response([
    call('same', 'write', { path: '正文/保留.md', content: ++n === 1 ? '原文' : '重复写入' }),
  ]));
  const id = await run(f);
  assert.match(user(f).error, /重复或缺失/);
  await run(f, { retryMessageId: id });
  assert.match(user(f).error, /重复或缺失/);
  assert.equal(n, 3);
  assert.equal(f.store.projects.read(f.novelId, '正文/保留.md'), '原文');
  assert.equal(book(f).piOperations, undefined);
});

test('a post-write database failure stops further calls and a later scan imports the saved file', async t => {
  const f = fixture(t, async () => response([
    call('w', 'write', { path: '资料/第一个.md', content: '第一' }),
    call('w2', 'write', { path: '资料/第二个.md', content: '第二' }),
  ]));
  const persist = f.store.persist.bind(f.store);
  f.store.persist = (state, previous) => {
    if (state.novels[0].documents.some(d => d.path === '资料/第一个.md')) throw new Error('模拟数据库磁盘已满');
    return persist(state, previous);
  };
  await run(f);
  assert.equal(user(f).status, 'failed');
  assert.match(user(f).error, /同步失败/);
  assert.equal(f.store.projects.read(f.novelId, '资料/第一个.md'), '第一');
  assert.equal(f.store.projects.read(f.novelId, '资料/第二个.md'), null);
  f.store.persist = persist;
  f.store.syncProject(f.novelId);
  assert.equal(f.store.getDocumentByPath(f.novelId, '资料/第一个.md').content, '第一');
  assert.deepEqual(book(f).history, []);
});

test('failed edits, unsupported files, oversized and binary writes leave the manuscript intact', async t => {
  const file = '正文/未改.md';
  let round = 0;
  const f = fixture(t, async () => ++round === 1 ? response([
    call('mismatch', 'edit', { path: file, edits: [{ oldText: '不存在', newText: '错误' }] }),
    call('binary', 'write', { path: file, content: '错误\0' }),
    call('large', 'edit', { path: file, edits: [{ oldText: '原文', newText: '长'.repeat(200001) }] }),
    call('bad', 'write', { path: '资料/不支持.json', content: '{}' }),
    call('escape', 'write', { path: '../不允许.md', content: '越界' }),
  ]) : response());
  f.store.projects.write(f.novelId, file, '原文');
  await run(f);
  assert.equal(user(f).status, 'done', user(f).error);
  const receipts = Object.values(book(f).agentRuns.find(r => r.sessionId === f.sessionId).receipts);
  assert.equal(receipts.length, 5);
  assert.ok(receipts.every(r => !r.success));
  assert.equal(f.store.projects.read(f.novelId, file), '原文');
  assert.equal(f.store.projects.read(f.novelId, '资料/不支持.json'), null);
  assert.deepEqual(book(f).history, []);
});

for (const point of ['before', 'disk', 'synced', 'result']) test(`forced process death at ${point}: recovery repairs history and never replays a write`, async t => {
  const f = fixture(t, async () => response());
  const result = spawnSync(process.execPath, [path.join(__dirname, '../scripts/pi-crash-fixture.cjs'), f.dir, point], { timeout: 15000, encoding: 'utf8' });
  assert.ifError(result.error);
  assert.equal(result.stdout.trim(), 'crash point: ' + point, result.stderr);
  if (process.platform === 'win32') assert.equal(result.status, 1, result.stderr);
  else assert.equal(result.signal, 'SIGKILL', result.stderr);
  f.store.close(); f.store = f.openStore();
  let context;
  f.service = new Service(f.store, vault, () => {}, { generate: async (_p, _k, c) => { context = c; return response(); } });
  await f.service.initialize();
  const prior = user(f);
  assert.equal(prior.status, 'interrupted', prior.error);
  await run(f, { retryMessageId: prior.id });
  assert.equal(user(f).status, 'done', user(f).error);
  assert.equal(book(f).piOperations, undefined);
  assert.deepEqual(book(f).history, []);
  assert.equal(f.store.projects.read(f.novelId, '正文/crash.md'), point === 'before' ? null : '已写入');
  assert.equal(f.store.getDocumentByPath(f.novelId, '正文/crash.md')?.content, point === 'before' ? undefined : '已写入');
  assert.equal(context.messages.filter(m => m.role === 'tool' && m.tool_call_id === 'crash-write').length, 1);
  const receipt = context.messages.find(m => m.role === 'tool');
  if (point === 'result') assert.match(receipt.content, /Successfully wrote/);
  else assert.match(receipt.content, /未知/);
});

test('path boundaries block traversal, symlinks and internal data', async t => {
  let n = 0;
  const f = fixture(t, async (_p, _k, context) => {
    if (++n === 1) return response([
      call('outside', 'read', { path: path.join('..', 'outside.txt') }),
      call('internal', 'read', { path: path.join('.imagine', 'project.sqlite') }),
      call('link', 'read', { path: path.join('资料', 'link.md') }),
    ]);
    const errors = context.messages.filter(m => m.role === 'tool');
    assert.equal(errors.length, 3); assert.ok(errors.every(m => /不允许/.test(m.content)));
    assert.doesNotMatch(JSON.stringify(errors), /绝密原文/);
    return response();
  });
  fs.writeFileSync(path.join(f.dir, 'outside.txt'), '绝密原文');
  const dir = path.join(f.store.projects.root(f.novelId), '资料');
  if (process.platform === 'win32') {
    const outside = path.join(f.dir, 'outside');
    fs.mkdirSync(outside);
    fs.writeFileSync(path.join(outside, 'link.md'), '绝密原文');
    linkDirectory(outside, dir);
  } else {
    fs.mkdirSync(dir);
    fs.symlinkSync(path.join(f.dir, 'outside.txt'), path.join(dir, 'link.md'));
  }
  await run(f); assert.equal(user(f).status, 'done', user(f).error);
});

test('legacy pending writes never block sync or travel in a new backup', t => {
  const { projectBackup } = require('../src/main/project-backup.cjs');
  const { unzipSync, strFromU8 } = require('fflate');
  const f = fixture(t, async () => response());
  const file = '正文/旧稿.md', pending = { id: 'legacy', status: 'pending', path: file, before: '修改前' };
  f.store.transact(state => { state.novels[0].piOperations = [pending]; });
  f.store.projects.write(f.novelId, file, '磁盘上的新稿');
  const backup = unzipSync(projectBackup(f.service, f.novelId));
  assert.equal(strFromU8(backup[file]), '磁盘上的新稿');
  assert.deepEqual(JSON.parse(strFromU8(backup['.imagine/project.json'])).book.piOperations, []);
  assert.deepEqual(f.store.database.load().novels[0].piOperations, [pending]);
  assert.deepEqual(book(f).history, []);
});

test('full backup reopens with Pi tree and current manuscript; Android imports it and chat deletion retains files', async t => {
  const { projectBackup } = require('../src/main/project-backup.cjs');
  const { unzipSync, strFromU8, zipSync, strToU8 } = require('fflate');
  let n = 0;
  const f = fixture(t, async () => ++n === 1 ? response([call('w', 'write', { path: '资料/备份.md', content: '故事文件' })]) : response());
  await run(f);
  assert.equal(user(f).status, 'done', user(f).error);
  const bytes = projectBackup(f.service, f.novelId), unpacked = unzipSync(bytes);
  assert.doesNotMatch(Object.values(unpacked).map(strFromU8).join('\n'), new RegExp(f.dir));
  const { importProject } = await import('../src/mobile/exchange.js');
  const mobile = await importProject(bytes);
  assert.ok(mobile.piEntries.length > 0);
  assert.equal(mobile.documents.find(d => d.path === '资料/备份.md').content, '故事文件');
  const plain = JSON.parse(strFromU8(unpacked['.imagine/project.json'])); plain.version = 1;
  await assert.rejects(importProject(zipSync({ '.imagine/project.json': strToU8(JSON.stringify(plain)) })), /Pi/);
  const folder = path.join(f.dir, 'unpacked');
  for (const [file, data] of Object.entries(unpacked)) { const to = path.join(folder, file); fs.mkdirSync(path.dirname(to), { recursive: true }); fs.writeFileSync(to, data); }
  const other = f.openStore(path.join(f.dir, 'other'));
  const restored = other.openProject(folder), service = new Service(other, vault, () => {}, { generate: async () => response() });
  await service.initialize();
  assert.equal(other.getBook(restored).messages.find(m => m.role === 'user').status, 'done');
  assert.deepEqual(other.getBook(restored).history, []);
  assert.equal(other.getDocumentByPath(restored, '资料/备份.md').content, '故事文件');
  const meta = book(f).sessions.find(s => s.id === f.sessionId);
  f.service.deleteSession({ novelId: f.novelId, sessionId: f.sessionId });
  assert.equal(fs.existsSync(path.join(f.dir, 'pi/sessions', f.novelId, meta.piFile)), false);
  assert.equal(f.store.projects.read(f.novelId, '资料/备份.md'), '故事文件');
});

for (const protocol of ['openai', 'anthropic']) test(`Pi ${protocol} real HTTP transport sends native schemas and replays signed/reasoning history`, async t => {
  const http = require('node:http');
  const { generate } = require('../src/shared/providers.cjs');
  let n = 0, first;
  const server = http.createServer((req, res) => {
    let raw = ''; req.on('data', c => raw += c); req.on('end', () => {
      try {
        const body = JSON.parse(raw); n++;
        const tools = body.tools.map(t => t.function ?? t);
        assertShellGuidance(protocol === 'anthropic' ? body.system : body.messages[0].content, tools);
        if (n === 1) {
          first = protocol === 'anthropic'
            ? { role: 'assistant', content: [{ type: 'thinking', thinking: '先查看目录', signature: 'test-signature' }, { type: 'tool_use', id: 'native', name: shellName, input: { command: listCommand } }] }
            : { role: 'assistant', content: null, reasoning_content: '先查看目录', tool_calls: [{ id: 'native', type: 'function', function: { name: shellName, arguments: JSON.stringify({ command: listCommand }) } }] };
        } else {
          const assistant = body.messages.find(m => m.role === 'assistant');
          if (protocol === 'anthropic') assert.deepEqual(assistant, first);
          else assert.deepEqual(assistant.tool_calls, first.tool_calls);
        }
        res.setHeader('content-type', 'application/json');
        if (protocol === 'anthropic') res.end(JSON.stringify({ type: 'message', ...(n === 1 ? first : { role: 'assistant', content: [{ type: 'text', text: '已了解作品' }] }), stop_reason: n === 1 ? 'tool_use' : 'end_turn', usage: { input_tokens: 345, output_tokens: 15 } }));
        else res.end(JSON.stringify({ choices: [{ message: n === 1 ? first : { role: 'assistant', content: '已了解作品' }, finish_reason: n === 1 ? 'tool_calls' : 'stop' }], usage: { prompt_tokens: 345, completion_tokens: 15 } }));
      } catch (error) { res.statusCode = 500; res.end(error.message); }
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); t.after(() => server.close());
  const f = fixture(t, generate);
  f.service.saveProvider({ name: 'http', protocol, model: 'test', baseUrl: `http://127.0.0.1:${server.address().port}`, maxTokens: 4096 });
  await run(f); assert.equal(user(f).status, 'done', user(f).error); assert.equal(n, 2);
  const meta = book(f).sessions.find(s => s.id === f.sessionId);
  const raw = fs.readFileSync(path.join(f.dir, 'pi/sessions', f.novelId, meta.piFile), 'utf8').trim().split('\n').map(JSON.parse);
  assert.equal(raw.filter(e => e.message?.role === 'assistant').at(-1).message.usage.input, 345);
});

test('Pi transport rejects truncated tools and enforces response bytes, context, round and tool budgets', async t => {
  const { generate } = require('../src/shared/providers.cjs');
  const invalid = { choices: [{ message: { content: null, tool_calls: [{ id: 'never', type: 'function', function: { name: 'write', arguments: JSON.stringify({ path: '资料/不写.md', content: '禁止' }) } }] }, finish_reason: 'length' }], usage: { prompt_tokens: 123, completion_tokens: 4096 } };
  const f = fixture(t, (p, k, c, opts) => generate(p, k, c, { ...opts, fetchImpl: async () => new Response(JSON.stringify(invalid), { headers: { 'content-type': 'application/json' } }) }));
  await run(f); assert.equal(user(f).status, 'failed'); assert.match(user(f).error, /结束原因：length/); assert.match(user(f).error, /输入 123/); assert.equal(f.store.projects.read(f.novelId, '资料/不写.md'), null);
  const huge = fixture(t, (p, k, c, opts) => generate(p, k, c, { ...opts, fetchImpl: async () => new Response(new ReadableStream({ start(controller) { for (let i = 0; i < 21; i++) controller.enqueue(new Uint8Array(1000000).fill(32)); controller.close(); } }), { headers: { 'content-type': 'text/event-stream' } }) }));
  await run(huge); assert.equal(user(huge).status, 'failed'); assert.match(user(huge).error, /20 MB|响应.*限制|响应.*大/);
  const budget = fixture(t, generate);
  budget.store.transact(s => { s.providers[0].contextTokens = 1000; });
  await run(budget); assert.equal(user(budget).status, 'failed'); assert.match(user(budget).error, /历史未截断/);
  let count = 0;
  const rounds = fixture(t, async () => response([call('l' + ++count, shellName, { command: listCommand })]), { maxRounds: 2 });
  await run(rounds); assert.equal(user(rounds).status, 'failed'); assert.match(user(rounds).error, /轮次上限/); assert.equal(count, 2);
  const tools = fixture(t, async () => response([call('l1', shellName, { command: listCommand }), call('w', 'write', { path: '资料/超限.md', content: '不得写' })]), { maxTools: 1 });
  await run(tools); assert.equal(user(tools).status, 'failed'); assert.match(user(tools).error, /工具调用上限/); assert.equal(tools.store.projects.read(tools.novelId, '资料/超限.md'), null);
});

test('Pi transport deadline and cancel end an active request and leave other works usable', async t => {
  const f = fixture(t, async (_p, _k, _c, { signal }) => new Promise((_, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  }), { roundMs: 30 });
  // SDK timeouts are unref'd; keep the process alive while testing a fake socket.
  const keepAlive = setInterval(() => {}, 1000); t.after(() => clearInterval(keepAlive));
  await run(f); assert.equal(user(f).status, 'failed'); assert.match(user(f).error, /超时/);
  assert.equal(f.service.runs.size, 0);
  f.service.generate = async () => response();
  await run(f); assert.equal(user(f).status, 'done', user(f).error);
  const usage = await f.service.contextUsage({ novelId: f.novelId, sessionId: f.sessionId, draft: '中文草稿' });
  assert.ok(usage.inputTokens > 0); assert.equal(usage.outputTokens, 4096);
});

test('live text survives deferred projections, including a resumed turn with earlier steps', async t => {
  let n = 0;
  const f = fixture(t, async (_p, _k, _context, { onText, onReasoning }) => {
    ++n; onText('完整的开头'); onReasoning('完整的思考');
    await new Promise(resolve => setImmediate(resolve));
    const live = f.service.runs.get(f.novelId);
    assert.equal(live.text, '完整的开头'); assert.equal(live.reasoning, '完整的思考');
    if (n === 1) throw new Error('模拟断流');
    assert.ok(live.round > f.store.getRun(f.novelId, live.messageId).steps.length);
    return response([], '完整的开头，结尾');
  });
  const id = await run(f); assert.equal(user(f).status, 'failed');
  await run(f, { retryMessageId: id }); assert.equal(user(f).status, 'done', user(f).error);
});

test('resource isolation, runtime-only key and Pi-only desktop sessions', async t => {
  const f = fixture(t, async (_p, key, context) => {
    assert.equal(key, 'unit-secret-key'); assert.doesNotMatch(context.system, /DO_NOT_LOAD/);
    return response();
  });
  f.service.saveProvider({ id: f.store.state.selectedProviderId, name: 'mock', protocol: 'openai', model: 'test', baseUrl: 'http://localhost:4189', maxTokens: 4096, apiKey: 'unit-secret-key' });
  const root = f.store.projects.root(f.novelId), runtime = path.join(f.dir, 'pi/runtime');
  fs.mkdirSync(path.join(root, '.pi/extensions'), { recursive: true }); fs.mkdirSync(runtime, { recursive: true });
  fs.writeFileSync(path.join(root, 'AGENTS.md'), 'DO_NOT_LOAD coding role');
  fs.writeFileSync(path.join(runtime, 'SYSTEM.md'), 'DO_NOT_LOAD coding role');
  fs.writeFileSync(path.join(root, '.pi/extensions/test.js'), 'throw new Error("DO_NOT_LOAD extension")');
  await run(f); assert.equal(user(f).status, 'done', user(f).error);
  const meta = book(f).sessions.find(s => s.id === f.sessionId), raw = fs.readFileSync(path.join(f.dir, 'pi/sessions', f.novelId, meta.piFile), 'utf8');
  assert.doesNotMatch(raw, /unit-secret-key/);
  assert.equal(fs.existsSync(path.join(runtime, 'auth.json')), false);
  assert.equal(fs.existsSync(path.join(f.dir, 'library.sqlite.pre-pi.bak')), false, 'fresh databases need no migration backup');
  const other = f.service.createSession({ novelId: f.novelId });
  assert.equal(book(f).sessions.find(s => s.id === other).engine, 'pi');

});

test('deleting an idle chat during a write keeps the active manuscript and tool result', async t => {
  let n = 0;
  const f = fixture(t, async () => ++n === 1 ? response([call('w', 'write', { path: '资料/运行中.md', content: '内容' })]) : response());
  const idle = f.service.createSession({ novelId: f.novelId });
  await run(f, {}, event => {
    if (event.type === 'phase' && event.phase === '执行 write') f.service.deleteSession({ novelId: f.novelId, sessionId: idle });
  });
  assert.equal(user(f).status, 'done', user(f).error);
  assert.equal(book(f).sessions.some(s => s.id === idle), false);
  assert.equal(f.store.projects.read(f.novelId, '资料/运行中.md'), '内容');
  assert.ok(book(f).agentRuns.find(r => r.sessionId === f.sessionId).receipts.w.success);
});

test('a torn Pi file is retained and rejected rather than silently losing or replaying history', async t => {
  const f = fixture(t, async () => response()); await run(f);
  const meta = book(f).sessions.find(s => s.id === f.sessionId);
  const file = path.join(f.dir, 'pi/sessions', f.novelId, meta.piFile);
  fs.appendFileSync(file, '{"type":"message"');
  const before = fs.readFileSync(file, 'utf8');
  await f.service.initialize();
  assert.match(f.store.syncErrors.get(f.novelId), /不完整或损坏/);
  assert.equal(fs.readFileSync(file, 'utf8'), before);
});
