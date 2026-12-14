'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { app, BrowserWindow, ipcMain, protocol, net } = require('electron');
const root = path.resolve(__dirname, '../../..'), out = __dirname;
const before = process.argv.includes('--before');
const { Store } = require(path.join(root, 'src/main/store.cjs'));
const { Service } = require(path.join(root, 'src/main/service.cjs'));
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'imagine-empty-activity-'));
app.setPath('userData', path.join(temp, 'electron'));
protocol.registerSchemesAsPrivileged([{ scheme: 'imagine', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
let window, store, exitCode = 0;
const checks = [], rendererErrors = [];
app.whenReady().then(async () => {
  store = new Store(temp);
  const service = new Service(store, { available: () => true });
  const novelId = store.state.novels[0].id, sessionId = store.activeSession(novelId);
  const start = (id, text) => {
    const messageId = store.startMessage({ novelId, sessionId, text, runId: id });
    store.initRun(novelId, messageId, 'openai', []);
    const run = { id, novelId, sessionId, messageId, round: 0, phase: '正在处理', text: '', reasoning: '' };
    service.runs.set(novelId, run); return run;
  };
  let live = start('pending', '把第二幕改成雨夜的车站重逢，先检查人物设定。');
  const handlers = { getState: i => service.state(i), contextUsage: () => null, getRunDetails: i => store.getRunDetails(i), getDocument: i => store.getDocument(i) };
  for (const [name, handler] of Object.entries(handlers)) ipcMain.handle('imagine:' + name, async (_e, input) => {
    try { return { ok: true, value: handler(input) }; } catch (e) { return { ok: false, error: e.message }; }
  });
  protocol.handle('imagine', request => {
    const name = new URL(request.url).pathname.slice(1) || 'index.html';
    if (!['index.html', 'provider-config.js', 'app.js', 'layout.js', 'appearance.js', 'dropdown.js', 'markdown.js', 'vendor/markdown-it.min.js', 'style.css', 'icon.png'].includes(name)) return new Response('Not found', { status: 404 });
    const file = before && name === 'style.css' ? path.join(out, 'before-style.css') : path.join(root, name === 'provider-config.js' ? 'src/shared/provider-config.js' : 'src/renderer/' + name);
    return net.fetch(pathToFileURL(file).href);
  });
  window = new BrowserWindow({ show: false, width: 1480, height: 900, webPreferences: { preload: path.join(root, 'src/preload/index.cjs'), sandbox: true, contextIsolation: true, backgroundThrottling: false } });
  window.webContents.on('console-message', (_event, level, message) => { if (level === 3) rendererErrors.push(message); });
  const js = code => window.webContents.executeJavaScript(code);
  const until = async code => { for (let i = 0; i < 120; i++) { if (await js(code)) return; await delay(25); } throw Error('Timed out: ' + code); };
  const emit = event => window.webContents.send('imagine:event', { novelId, sessionId, runId: live.id, ...event });
  const measure = () => js(`(() => {const s=$('#activity-status'),g=s.closest('.agent-activity'),p=g.querySelector('.activity-events'),r=p.getBoundingClientRect();return {status:s.textContent,summaryTop:s.getBoundingClientRect().top,empty:p.childElementCount===0,panelHeight:r.height,panelDisplay:getComputedStyle(p).display,blankVisible:$$('.activity-events').filter(e=>!e.childElementCount&&e.getBoundingClientRect().height>0).length,overflow:$('#chat-scroll').scrollWidth>$('#chat-scroll').clientWidth+1}})()`);
  const capture = async name => {
    const r = await js(`(() => {const r=$('#chat-panel').getBoundingClientRect();return {x:Math.round(r.x),y:Math.round(r.y),width:Math.floor(r.width),height:Math.floor(r.height)}})()`);
    fs.writeFileSync(path.join(out, name + '.png'), (await window.webContents.capturePage(r)).toPNG());
  };
  await window.loadURL('imagine://app/'); await until(`!!$('#activity-status')`);
  await js(`ImagineAppearance.update({theme:'dark'})`); await delay(80);
  if (before) {
    const m = await measure(); assert.equal(m.empty, true); assert.equal(m.panelHeight, 8);
    await capture('before-pending');
    fs.writeFileSync(path.join(out, 'before-metrics.json'), JSON.stringify(m, null, 2) + '\n');
    console.log(JSON.stringify(m)); return;
  }
  for (const width of [1480, 600]) for (const theme of ['dark', 'light', 'github-dark', 'github-light']) {
    window.setContentSize(width, 900); await js(`ImagineAppearance.update({theme:${JSON.stringify(theme)}})`); await delay(70);
    const m = await measure(); assert.equal(m.empty, true); assert.equal(m.panelHeight, 0); assert.equal(m.blankVisible, 0); assert.equal(m.overflow, false); assert.equal(m.status, '正在处理');
    checks.push({ label: `${theme} ${width}: pending has status without blank strip`, ...m });
  }
  window.setContentSize(1480, 900); await js(`ImagineAppearance.update({theme:'dark'}); globalThis.statusNode=$('#activity-status')`); await delay(80);
  await capture('after-pending'); const pending = await measure();
  live.round = 1; live.phase = '模型生成'; emit({ type: 'round', round: 1, phase: live.phase });
  await until(`$('#activity-status').textContent==='模型生成'`);
  const generating = await measure(); assert.equal(generating.panelHeight, 0); assert.equal(generating.summaryTop, pending.summaryTop);
  checks.push({ label: 'Generation before first token remains compact and stable', ...generating });
  live.reasoning = '先阅读人物设定，再检查两个人重逢时的动机。'; emit({ type: 'reasoning', delta: live.reasoning });
  await until(`!!$('#live-thinking')`);
  const thinking = await measure(); assert.ok(thinking.panelHeight >= 26); assert.equal(thinking.blankVisible, 0); assert.equal(thinking.summaryTop, pending.summaryTop); assert.equal(await js(`statusNode === $('#activity-status')`), true);
  await capture('after-thinking');
  checks.push({ label: 'First thought appears immediately in the same activity group', ...thinking });
  await js(`$('#live-thinking > summary').click()`); await until(`$('#live-thinking-text')?.textContent.includes('先阅读人物设定')`);
  assert.equal(await js(`getComputedStyle($('#live-thinking .activity-detail')).borderRadius`), '0px');
  await js(`$('#live-thinking > summary').click()`); await until(`!$('#live-thinking').open`);
  live.text = '已经整理好人物动机。'; emit({ type: 'delta', delta: live.text }); await until(`$('#stream-text')?.textContent.includes('已经整理好人物动机')`);
  checks.push({ label: 'Thought expansion and streamed reply remain usable', ...(await measure()) });
  store.saveAssistantStep(novelId, live.messageId, { text: live.text, reasoning: live.reasoning, calls: [], assistantMessage: { role: 'assistant', content: live.text } }, []);
  store.finishRun(novelId, live.messageId, live.text); service.runs.clear(); await js('refresh()');
  live = start('reply-only', '直接给出简短回复。'); await js('refresh()');
  live.round = 1; live.text = '这是简短回复。'; emit({ type: 'delta', delta: live.text }); await until(`$('#stream-text')?.textContent.includes('这是简短回复')`);
  const replyOnly = await measure(); assert.equal(replyOnly.panelHeight, 0); assert.equal(replyOnly.blankVisible, 0); assert.equal(replyOnly.status, '正在回复');
  checks.push({ label: 'Reply without reasoning never paints an empty activity card', ...replyOnly });
  store.saveAssistantStep(novelId, live.messageId, { text: live.text, calls: [], assistantMessage: { role: 'assistant', content: live.text } }, []);
  store.finishRun(novelId, live.messageId, live.text); service.runs.clear();
  live = start('tool-only', '读取人物设定。'); live.round = 1;
  const call = { id: 'read-setting', name: 'read', arguments: '{"path":"背景/人物设定.md"}' };
  store.saveAssistantStep(novelId, live.messageId, { text: '', calls: [call], assistantMessage: { role: 'assistant', content: '' } }, []);
  live.activeToolCallId = call.id; await js('refresh()');
  const tool = await measure(); assert.ok(tool.panelHeight >= 26); assert.equal(tool.blankVisible, 0); assert.equal(tool.status, '正在执行工具');
  checks.push({ label: 'Tools without reasoning still show their rows', ...tool });
  assert.deepEqual(rendererErrors, []);
  fs.writeFileSync(path.join(out, 'visual-checks.json'), JSON.stringify({ checks, rendererErrors, note: 'Isolated source Electron renderer and synthetic lifecycle events; no installed-app or real-model acceptance.' }, null, 2) + '\n');
  console.log(JSON.stringify({ scenarios: checks.length, rendererErrors }));
}).catch(e => { console.error(e.stack); exitCode = 1; }).finally(() => { window?.destroy(); store?.close(); fs.rmSync(temp, { recursive: true, force: true }); app.exit(exitCode); });
