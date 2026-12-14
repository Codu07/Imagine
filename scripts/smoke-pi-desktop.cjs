'use strict';
// Electron renderer + actual Pi SDK + native filesystem/search, isolated fixtures.
// An optional app.asar path exercises the packaged source and its dependencies.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { app, BrowserWindow, ipcMain, protocol, net } = require('electron');
const root = path.resolve(process.argv[2] || path.join(__dirname, '..'));
const shellName = process.platform === 'win32' ? 'powershell' : 'bash';
const { Store } = require(path.join(root, 'src/main/store.cjs'));
const { Service } = require(path.join(root, 'src/main/service.cjs'));
const temp = fs.mkdtempSync(path.join(process.env.IMAGINE_SMOKE_DIR || os.tmpdir(), 'imagine-pi-electron-'));
app.setPath('userData', path.join(temp, 'electron'));
// Only macOS arm64 ships a bundled rg. Other platforms use the installed binary.
if (process.platform === 'darwin' && process.arch === 'arm64') process.env.PATH = '/usr/bin:/bin';
protocol.registerSchemesAsPrivileged([{ scheme: 'imagine', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
let store, window;
app.whenReady().then(async () => {
  store = new Store(temp);
  const novelId = store.state.novels[0].id;
  const archivedId = store.activeSession(novelId);
  // Seed a pre-Pi record, then reopen through the production archive migration.
  const oldMessage = store.startMessage({ novelId, sessionId: archivedId, text: '旧对话原文', runId: 'old-run' });
  store.initRun(novelId, oldMessage, 'openai', []);
  store.saveAssistantStep(novelId, oldMessage, { text: '旧回复', reasoning: '旧思考记录', calls: [], assistantMessage: { role: 'assistant', content: '旧回复' } }, []);
  store.failMessage(novelId, oldMessage, 'failed', '旧任务失败');
  store.transact(state => { delete state.novels[0].sessions[0].engine; });
  store.close(); store = new Store(temp);
  let round = 0;
  const events = [], errors = [];
  const service = new Service(store, { available: () => true, encrypt: () => 'test-only', decrypt: () => 'mock' }, event => {
    events.push(event); window?.webContents.send('imagine:event', event);
  }, { generate: async (_p, _k, context, { onText }) => {
    ++round;
    assert.deepEqual(context.tools.map(t => t.name).sort(), [shellName, 'edit', 'read', 'write'].sort());
    assert.match(context.system, process.platform === 'win32' ? /Windows.*PowerShell/ : /使用 Bash 命令/);
    assert.doesNotMatch(context.system, /rg --files|rg -n/);
    const description = context.tools.find(t => t.name === shellName).description;
    assert.match(description, /rg --files/);
    assert.match(description, /rg -n -F/);
    if (round === 1) {
      for (const delta of ['我来', '写下', '这个故事。']) { onText(delta); await delay(50); }
      const args = { path: '正文/烟雾测试.md', content: '海风拂过灯塔。' };
      return { text: '我来写下这个故事。', calls: [{ id: 'write1', name: 'write', arguments: JSON.stringify(args) }], assistantMessage: { role: 'assistant', content: '我来写下这个故事。', tool_calls: [{ id: 'write1', type: 'function', function: { name: 'write', arguments: JSON.stringify(args) } }] } };
    }
    if (round === 2) {
      const calls = ["rg --files -g '*.md' -- '正文'", "rg -n -F -- '海风吹过' ."].map((command, i) =>
        ({ id: 'search' + i, name: shellName, arguments: JSON.stringify({ command }) }));
      calls.unshift({ id: 'edit1', name: 'edit', arguments: JSON.stringify({ path: '正文/烟雾测试.md', edits: [{ oldText: '拂过', newText: '吹过' }] }) });
      return { text: '', calls, assistantMessage: { role: 'assistant', content: null,
        tool_calls: calls.map(({ id, ...fn }) => ({ id, type: 'function', function: fn })) } };
    }
    assert.match(context.messages.find(m => m.tool_call_id === 'search0').content, /正文[\\/]烟雾测试\.md/);
    assert.match(context.messages.find(m => m.tool_call_id === 'search1').content, /烟雾测试\.md:1:海风吹过灯塔/);
    onText('已完成并核对正文。');
    return { text: '已完成并核对正文。', calls: [], assistantMessage: { role: 'assistant', content: '已完成并核对正文。' }, usage: { input: 1200, output: 16, cacheRead: 200 } };
  } });
  service.saveProvider({ name: 'isolated', protocol: 'openai', model: 'fake', baseUrl: 'http://localhost:4189', maxTokens: 4096 });
  const sessionId = service.createSession({ novelId, title: '写作验证' });
  let contextOverride;
  const handlers = {
    getState: i => service.state(i), contextUsage: i => contextOverride || service.contextUsage(i), send: i => service.start(i), cancel: i => service.cancel(i),
    getRunDetails: i => store.getRunDetails(i), getDocument: i => store.getDocument(i),
    selectSession: i => store.selectSession(i), createSession: i => service.createSession(i),
    saveProvider: i => service.saveProvider(i),
  };
  for (const [name, handler] of Object.entries(handlers)) ipcMain.handle('imagine:' + name, async (_event, input) => {
    try { return { ok: true, value: await handler(input) }; } catch (error) { return { ok: false, error: error.message }; }
  });
  protocol.handle('imagine', request => {
    const file = new URL(request.url).pathname.slice(1) || 'index.html';
    if (!['index.html', 'provider-config.js', 'app.js', 'layout.js', 'appearance.js', 'dropdown.js', 'markdown.js', 'vendor/markdown-it.min.js', 'style.css', 'icon.png'].includes(file)) return new Response('Not found', { status: 404 });
    return net.fetch(pathToFileURL(path.join(root, file === 'provider-config.js' ? 'src/shared/provider-config.js' : 'src/renderer/' + file)).href);
  });
  window = new BrowserWindow({ show: false, webPreferences: { preload: path.join(root, 'src/preload/index.cjs'), sandbox: true, contextIsolation: true, backgroundThrottling: false } });
  window.webContents.on('console-message', (_event, level, message) => { if (level === 3) errors.push(message); });
  const js = code => window.webContents.executeJavaScript(code);
  const until = async code => { for (let i = 0; i < 400; i++) { if (await js(code)) return; await delay(25); } throw new Error('UI timed out: ' + code + '\n' + JSON.stringify(store.publicView())); };
  await window.loadURL('imagine://app/'); await until('!!state');
  await js(`$('#prompt').value='请写一段正文'; $('#chat-form').requestSubmit()`);
  await until(`!state.runs.length && $('#messages').textContent.includes('已完成并核对正文。')`);
  assert.equal(round, 3);
  assert.equal(store.projects.read(novelId, '正文/烟雾测试.md'), '海风吹过灯塔。');
  assert.ok(events.some(e => e.type === 'delta')); assert.deepEqual(events.filter(e => e.type === 'tool').map(e => e.name), ['write', 'edit']);
  assert.ok(events.some(e => e.type === 'tool-start' && e.callId === 'write1'));
  assert.ok(events.some(e => e.type === 'tool-end' && e.callId === 'write1'));
  await until(`$('#context-usage').title.includes('1,216')`);
  assert.match(await js(`$('#context-usage-text').textContent`), /^上下文 \d+\.\d%$/);
  assert.match(await js(`$('#context-usage').title`), /1,216 \/ [\d,]+ Token（SDK 估算）/);
  assert.match(await js(`$('#context-usage').title`), /累计已报告消耗 1,216 Token/);
  assert.match(await js(`$('#context-usage').title`), /缓存读取 200/);
  assert.match(await js(`$('#context-usage').title`), /2 次响应未记录完整用量/);
  contextOverride = { inputTokens: null, windowTokens: 512000, outputTokens: 4096 };
  await js('updateContextUsage()');
  await until(`$('#context-usage').title.includes('待下次模型响应确认')`);
  assert.equal(await js(`$('#context-usage-text').textContent`), '上下文 —');
  assert.equal(await js(`$('#context-meter-fill').style.width`), '0%');
  assert.equal(await js(`$('#context-usage').classList.contains('near-limit')`), false);
  contextOverride = undefined;
  await js(`document.querySelectorAll('[data-activity]').forEach(e=>e.open=true)`);
  await until(`$('.activity-parameters')?.textContent.includes('正文/烟雾测试.md')`);
  assert.match(await js(`$('#messages').textContent`), /write/);
  await until(`$('#messages').textContent.includes('rg --files') && $('#messages').textContent.includes('rg -n -F')`);
  await until(`$('#document').textContent.includes('海风吹过灯塔')`);
  assert.deepEqual(store.getBook(novelId).history, []);
  assert.equal(await js(`document.querySelector('#history, #version-label, [data-change], [data-rollback]') === null`), true);
  assert.equal(await js(`['getHistoryDetails', 'rollback', 'restore'].some(name => name in api)`), false);
  assert.doesNotMatch(await js(`$('#messages').textContent`), /回滚|版本记录/);
  await js(`switchSession(${JSON.stringify(novelId)}, ${JSON.stringify(archivedId)})`);
  assert.match(await js(`$('#messages').textContent`), /旧对话原文/);
  assert.match(await js(`$('#messages').textContent`), /旧回复/);
  assert.equal(await js(`$('#archived-session').hidden`), false);
  assert.equal(await js(`getComputedStyle($('#chat-form')).display`), 'none');
  assert.equal(await js(`getComputedStyle($('#context-usage')).display`), 'none');
  assert.equal(await js(`$('#prompt').disabled && $('#send').disabled`), true);
  assert.equal(await js(`$$('[data-edit-message], [data-retry]').length`), 0);
  assert.match(await js(`$('#books').textContent`), /已封存/);
  await js(`$$('[data-activity]').forEach(e => e.open = true)`);
  await until(`$('#messages').textContent.includes('旧思考记录')`);
  await js(`openSessionMenu(document.querySelector('[data-session-more="${archivedId}"]'))`);
  assert.equal(await js(`$('#session-menu-rename').disabled`), true);
  await js(`closeSessionMenu()`);
  const denied = await js(`api.send({ novelId: ${JSON.stringify(novelId)}, sessionId: ${JSON.stringify(archivedId)}, retryMessageId: ${JSON.stringify(oldMessage)} }).then(() => '', e => e.message)`);
  assert.match(denied, /已封存/); assert.equal(round, 3);
  await js(`$('#archive-new-session').click()`);
  await until(`!$('#chat-form').hidden && activeSessionId !== ${JSON.stringify(archivedId)}`);
  assert.equal(await js(`book().sessions.find(s => s.id === activeSessionId).engine`), 'pi');
  assert.equal(await js(`$('#prompt').disabled`), false);
  assert.equal(await js(`document.activeElement.id`), 'prompt');
  await js(`$('#settings').click(); $('#new-config').click(); $('[data-preset="MiniMax"]').click()`);
  assert.deepEqual(await js(`['protocol','url','model','tokens','context'].map(id => $('#provider-' + id).value)`),
    ['anthropic', 'https://api.minimax.cn/anthropic/v1', 'MiniMax-M4', '131072', '1000000']);
  assert.ok(await js(`$('#provider-thinking').checked && $('#provider-thinking').disabled && $('#provider-auto-limits').checked && $('#minimax-key-help').getClientRects().length`));
  assert.deepEqual(await js(`[...$('#model-options').options].map(o => o.value)`), ['MiniMax-M4', 'MiniMax-M3.1-Flash']);
  assert.deepEqual(await js(`[...$('#provider-effort').options].map(o => o.value)`), ['low', 'medium', 'high', 'xhigh', 'max']);
  assert.equal(await js(`$('#provider-effort-field .dropdown-trigger').textContent`), '中');
  await js(`$('#provider-effort-field .dropdown-trigger').click(); $$('#provider-effort-field [role=option]')[3].click();
    $('#provider-model').click(); $('#provider-model').parentElement.querySelectorAll('[role=option]')[1].click()`);
  assert.equal(await js(`$('#provider-effort').value`), 'xhigh');
  assert.equal(await js(`$('#provider-model').value`), 'MiniMax-M3.1-Flash');
  await js(`$('#provider-key').value='mock'; $('#save-provider').click()`);
  await until(`!$('#dialog').open && state.providers.some(p => p.model === 'MiniMax-M3.1-Flash')`);
  assert.equal(store.database.load().providers.find(p => p.model === 'MiniMax-M3.1-Flash').reasoningEffort, 'xhigh');
  await js(`$$('[data-config]').at(-1).click()`);
  assert.equal(await js(`$('#provider-effort-field .dropdown-trigger').textContent`), '很高');
  assert.equal(await js(`$('#provider-key').value`), '');
  assert.match(await js(`$('#provider-key').placeholder`), /已加密/);
  await js(`$('#provider-url').value = 'https://api.minimax.io/anthropic/v1'; $('#provider-url').dispatchEvent(new Event('input'))`);
  assert.equal(await js(`$('[data-preset="MiniMax"]').getAttribute('aria-pressed')`), 'true');
  assert.match(await js(`$('#provider-key').placeholder`), /填写 M Plan 订阅 Key/);
  await js(`$('[data-preset="Kimi"]').click(); $('#provider-model').value='kimi-k3'; $('#provider-model').dispatchEvent(new Event('input'))`);
  assert.deepEqual(await js(`[...$('#provider-effort').options].map(o => o.value)`), ['low', 'high', 'max']);
  assert.equal(await js(`$('#provider-effort').value`), 'max');
  assert.equal(await js(`$('#minimax-key-help').getClientRects().length`), 0);
  await js(`$('[data-preset="Anthropic"]').click()`);
  assert.equal(await js(`$('#provider-effort-field').getClientRects().length`), 0);
  assert.equal(errors.length, 0, errors.join('\n'));
  console.log(JSON.stringify({ ok: true, root, checks: ['SDK loaded in Electron', 'MiniMax desktop preset, effort selection, save, reopen, international URL and provider switching', 'SDK context, cumulative cache usage, incomplete reports and unknown context render correctly', 'Chinese text streams through IPC and renderer', 'native write and edit refresh manuscript without history or rollback controls', shellName + ' finds files and text with rg', 'final reply, file paths and shell commands render', 'legacy archive renders full history without send/edit/retry/rename', 'archive IPC rejects execution and new-chat button opens writable Pi chat', 'no renderer errors'], note: 'Isolated fake model; no native IME or remote-provider acceptance.' }, null, 2));
}).catch(error => {
  console.error(error);
  process.exitCode = 1;
}).finally(() => {
  window?.destroy();
  store?.close();
  app.exit(process.exitCode || 0);
});
