'use strict';
// Real renderer with isolated long conversations and synthetic model events.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { app, BrowserWindow, ipcMain, protocol, net } = require('electron');
const workspace = path.resolve(__dirname, '..'), root = path.resolve(process.argv[2] || workspace);
const { Store } = require(path.join(root, 'src/main/store.cjs'));
const { Service } = require(path.join(root, 'src/main/service.cjs'));
const temp = fs.mkdtempSync(path.join(process.env.IMAGINE_SMOKE_DIR || os.tmpdir(), 'imagine-activity-'));
app.setPath('userData', path.join(temp, 'electron'));
protocol.registerSchemesAsPrivileged([{ scheme: 'imagine', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
let window, store, exitCode = 0;
const checks = [], evidence = {};
app.whenReady().then(async () => {
  store = new Store(temp);
  const novelId = store.state.novels[0].id, sessionId = store.activeSession(novelId), ids = [];
  for (let i = 0; i < 18; i++) {
    const id = store.startMessage({ novelId, sessionId, text: `检查第 ${i + 1} 段情节`, runId: 'r' + i }); ids.push(id);
    store.initRun(novelId, id, 'openai', []);
    const calls = [
      { id: 'list' + i, name: 'ls', arguments: '{"path":"背景"}' },
      { id: 'read' + i, name: 'read', arguments: JSON.stringify({ path: '背景/人物设定.md', offset: 10, limit: 30 }) },
      { id: 'command' + i, name: 'bash', arguments: JSON.stringify({ command: 'printf "%s" "<sample>"', timeout: 10 }) },
    ];
    store.saveAssistantStep(novelId, id, { text: '', reasoning: '先阅读背景与人物设定，再检查动机和伏笔是否一致。\n\n'.repeat(30), calls, assistantMessage: { role: 'assistant', content: '' } }, []);
    const text = '已检查这一段的人物动机和伏笔衔接。'.repeat(8);
    store.saveAssistantStep(novelId, id, { text, calls: [], assistantMessage: { role: 'assistant', content: text } }, []);
    store.finishRun(novelId, id, text);
    store.transact(s => { const run = s.novels[0].agentRuns.find(r => r.messageId === id); for (const call of calls) run.receipts[call.id] = { success: true, output: 'OUTPUT_MUST_STAY_HIDDEN' }; });
  }
  const service = new Service(store, { available: () => true });
  let detailCalls = 0;
  const handlers = { getState: i => service.state(i), contextUsage: () => null, getRunDetails: i => store.getRunDetails(i), getDocument: i => store.getDocument(i) };
  for (const [name, handler] of Object.entries(handlers)) ipcMain.handle('imagine:' + name, async (_event, input) => {
    try { const value = handler(input); if (name === 'getRunDetails') { detailCalls++; await delay(120); } return { ok: true, value }; }
    catch (error) { return { ok: false, error: error.message }; }
  });
  protocol.handle('imagine', request => {
    const file = new URL(request.url).pathname.slice(1) || 'index.html';
    if (!['index.html', 'provider-config.js', 'app.js', 'layout.js', 'appearance.js', 'dropdown.js', 'markdown.js', 'vendor/markdown-it.min.js', 'style.css', 'icon.png'].includes(file)) return new Response('Not found', { status: 404 });
    return net.fetch(pathToFileURL(path.join(root, file === 'provider-config.js' ? 'src/shared/provider-config.js' : 'src/renderer/' + file)).href);
  });
  window = new BrowserWindow({ show: false, width: 1480, height: 900, webPreferences: { preload: path.join(root, 'src/preload/index.cjs'), sandbox: true, contextIsolation: true, backgroundThrottling: false } });
  const js = code => window.webContents.executeJavaScript(code);
  const until = async code => { for (let n = 0; n < 160; n++) { if (await js(code)) return; await delay(25); } throw new Error('Timed out: ' + code); };
  const q = JSON.stringify, key = suffix => q(`${novelId}:${ids[6]}:${suffix}`);
  const row = suffix => `$$('[data-activity]').find(el => el.dataset.activity === ${key(suffix)})`;
  const click = suffix => js(`${row(suffix)}.querySelector('summary').click()`);
  const measure = () => js(`({ top:$('#chat-scroll').scrollTop, bottom:$('#chat-scroll').scrollHeight-$('#chat-scroll').clientHeight, heading:${row('tool:read6')}.querySelector('summary').getBoundingClientRect().top })`);
  const near = (actual, expected, label) => assert.ok(Math.abs(actual - expected) <= 1, `${label}: ${actual} != ${expected}`);
  const emit = event => window.webContents.send('imagine:event', { novelId, sessionId, runId: 'live', ...event });
  await window.loadURL('imagine://app/'); await until(`!!state && $$('[data-activity]').length === 72`);
  assert.equal(detailCalls, 0);
  assert.equal(await js(`$$('[data-activity][open]').length`), 0);
  assert.equal(await js(`$$('[data-activity-group][open]').length`), 18);
  assert.doesNotMatch(await js(`$('#messages').textContent`), /先阅读背景|OUTPUT_MUST_STAY_HIDDEN/);
  checks.push('All process lists are visible; each thought/tool starts closed and no details are fetched eagerly');

  await js(`globalThis.originalRow=${row('tool:read6')}; originalRow.scrollIntoView({block:'center'}); originalRow.querySelector('summary').focus({preventScroll:true})`); await delay(80);
  const before = await measure();
  await click('tool:read6'); await until(`${row('tool:read6')}.textContent.includes('"offset": 10')`);
  const expanded = await measure(); near(expanded.heading, before.heading, 'Clicked heading after async load');
  assert.equal(await js(`${row('tool:read6')} === originalRow && document.activeElement === originalRow.querySelector('summary')`), true);
  await click('tool:read6'); await delay(40); near((await measure()).heading, before.heading, 'Clicked heading after collapse');
  evidence.disclosure = { before, expanded, collapsed: await measure() };
  checks.push('Expanding/collapsing a middle record and its delayed payload retain heading position, DOM identity and keyboard focus');

  await click('thought:0'); await click('tool:command6');
  await until(`${row('tool:command6')}.textContent.includes('"timeout": 10')`);
  assert.equal(await js(`${row('thought:0')}.open && ${row('tool:command6')}.open`), true);
  assert.equal(await js(`${row('tool:command6')}.querySelector('sample') === null`), true);
  await js(`globalThis.thoughtNode=${row('thought:0')}; globalThis.thoughtBody=thoughtNode.querySelector('.activity-detail'); thoughtBody.scrollTop=70; globalThis.selectedNode=thoughtBody.querySelector('p').firstChild; const range=document.createRange();range.setStart(selectedNode,0);range.setEnd(selectedNode,4);getSelection().removeAllRanges();getSelection().addRange(range)`);
  store.transact(s => { s.novels[0].agentRuns.find(r => r.messageId === ids[6]).receipts.list6.success = false; });
  await js('refresh()'); await until(`${row('tool:list6')}.querySelector('.failed') !== null`); await delay(250);
  near(await js('thoughtBody.scrollTop'), 70, 'Inner scroll survives record refresh');
  assert.equal(await js(`thoughtNode === ${row('thought:0')} && selectedNode.isConnected && getSelection().toString() === '先阅读背'`), true);
  assert.doesNotMatch(await js(`$('#messages').textContent`), /OUTPUT_MUST_STAY_HIDDEN/);
  checks.push('Independent panels keep text selection and internal scroll across run-version changes; command parameters are escaped and outputs never render');

  await js(`${row('tool:read6')}.scrollIntoView({block:'center'})`); await delay(60);
  const beforeIdle = await measure(); emit({ type: 'idle' }); await delay(220);
  const afterIdle = await measure(); near(afterIdle.heading, beforeIdle.heading, 'Idle does not steal history position');
  evidence.idle = { before: beforeIdle, after: afterIdle };
  checks.push('The previously reproduced idle-event jump to the last message is fixed');

  const liveId = store.startMessage({ novelId, sessionId, text: '继续检查', runId: 'live' }); store.initRun(novelId, liveId, 'openai', []);
  const live = { id: 'live', novelId, sessionId, messageId: liveId, round: 1, phase: '模型生成', text: '', reasoning: '' };
  service.runs.set(novelId, live); await js('refresh()');
  const reading = await measure();
  live.reasoning = '流式思考'; emit({ type: 'reasoning', delta: live.reasoning });
  live.text = '新回复正在追加。'.repeat(40); emit({ type: 'delta', delta: live.text });
  await until(`$('#stream-text')?.textContent.includes('新回复正在追加')`);
  assert.equal(await js(`$('#live-thinking > summary .activity-state')`), null);
  near((await measure()).heading, reading.heading, 'Streaming leaves middle reading position unchanged');
  assert.equal(await js(`$('#live-thinking').open`), false);
  await js(`$('#jump-to-latest').click()`); await delay(50);
  const delta = '更多新内容。'.repeat(40); live.text += delta; emit({ type: 'delta', delta }); await delay(100);
  assert.equal(await js('chatAtBottom() && followLatest'), true);
  await js(`$('#live-thinking').querySelector('summary').click()`); await delay(60);
  const liveKey = await js(`$('#live-thinking').dataset.activity`);
  store.saveAssistantStep(novelId, liveId, { text: live.text, reasoning: live.reasoning, calls: [], assistantMessage: { role: 'assistant', content: live.text } }, []);
  store.finishRun(novelId, liveId, live.text); service.runs.clear(); emit({ type: 'idle' });
  await until(`!sessionRunning() && !$('#stream-text')`);
  assert.equal(await js(`$$('[data-activity]').find(e=>e.dataset.activity===${q(liveKey)}).open`), true);
  checks.push('Streaming respects history reading; return-to-bottom restores following, and live thought disclosure survives settlement');

  // User movement while detail loading is in flight must win over old anchors.
  await js(`$$('[data-activity]')[3].querySelector('summary').click()`); await delay(20);
  await js(`$('#chat-scroll').scrollTop=900`); await delay(40);
  const moved = await js(`globalThis.movedViewport=captureChatViewport(); movedViewport.anchorTop`); await delay(220);
  near(await js(`movedViewport.anchor.getBoundingClientRect().top`), moved, 'Delayed load respects subsequent user scrolling');
  checks.push('Late detail responses preserve the current viewport instead of restoring an obsolete click position');

  for (const theme of ['dark', 'light', 'github-dark', 'github-light']) {
    await js(`ImagineAppearance.update({theme:${q(theme)}})`);
    window.setContentSize(600, 900); await delay(60);
    assert.equal(await js(`$('#chat-scroll').scrollWidth <= $('#chat-scroll').clientWidth + 1`), true, theme + ' overflows');
  }
  checks.push('Four themes fit a narrow conversation with fixed typography');
  window.setContentSize(1480, 900);
  store.transact(s => { const run = s.novels[0].agentRuns.find(r => r.messageId === ids[6]); run.steps[0].reasoning = '先阅读背景与人物设定，再检查动机和伏笔是否一致。'; run.receipts.list6.success = true; });
  await js(`ImagineAppearance.update({theme:'github-dark'}); refresh()`);
  await until(`detailRequests.size === 0`); await delay(80);
  await js(`getSelection().removeAllRanges(); followLatest=false; setChatScroll($('#chat-scroll').scrollTop + ${row('thought:0')}.closest('[data-message-id]').getBoundingClientRect().top - $('#chat-scroll').getBoundingClientRect().top - 16)`); await delay(80);
  const rect = await js(`(() => { const r=$('#chat-panel').getBoundingClientRect();return {x:Math.round(r.x),y:Math.round(r.y),width:Math.floor(r.width),height:Math.floor(r.height)}; })()`);
  const out = path.resolve(process.argv[3] || path.join(workspace, 'spec/validation')); fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, 'compact-activity-desktop.png'), (await window.webContents.capturePage(rect)).toPNG());
  const report = { capturedAt: new Date().toISOString(), sourceRoot: root, electron: process.versions.electron, checks, evidence, note: 'Isolated real Electron renderer with synthetic sessions/events; no real model or installed application acceptance.' };
  fs.writeFileSync(path.join(out, 'compact-activity-ui-smoke.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report, null, 2));
}).catch(error => { console.error(error.stack); exitCode = 1; }).finally(() => {
  window?.destroy(); store?.close();
  if (!process.env.IMAGINE_SMOKE_DIR) fs.rmSync(temp, { recursive: true, force: true });
  app.exit(exitCode);
});
