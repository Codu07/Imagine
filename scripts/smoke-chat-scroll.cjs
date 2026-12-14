'use strict';
// Exercise nested wheel scrolling and bottom-following in an isolated Electron renderer.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { app, BrowserWindow, ipcMain, protocol, net } = require('electron');
const workspace = path.resolve(__dirname, '..'), root = path.resolve(process.argv[2] || workspace);
const { Store } = require(path.join(root, 'src/main/store.cjs'));
const { Service } = require(path.join(root, 'src/main/service.cjs'));
const temp = fs.mkdtempSync(path.join(process.env.IMAGINE_SMOKE_DIR || os.tmpdir(), 'imagine-chat-scroll-'));
const reportPath = path.resolve(process.argv[3] || path.join(workspace, 'spec/validation/chat-scroll.json'));
app.setPath('userData', path.join(temp, 'electron'));
protocol.registerSchemesAsPrivileged([{ scheme: 'imagine', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const checks = [];
let window, store, exitCode = 0;
app.whenReady().then(async () => {
  store = new Store(temp);
  const novelId = store.state.novels[0].id, sessionId = store.activeSession(novelId);
  for (let i = 0; i < 8; i++) {
    const id = store.startMessage({ novelId, sessionId, text: `修改第 ${i + 1} 段`, runId: 'r' + i });
    store.initRun(novelId, id, 'openai', []);
    const calls = [{ id: 'write' + i, name: 'write', arguments: JSON.stringify({ path: '正文/场景.md', content: '她推开窗，望向雨中的街道。\n'.repeat(100) }) }];
    store.saveAssistantStep(novelId, id, { text: '', reasoning: '检查人物动机与场景衔接。\n\n'.repeat(80), calls, assistantMessage: { role: 'assistant', content: '' } }, []);
    const text = '这一段已经修改，人物动机和场景衔接已补齐。\n\n最后一行应当完整可见。';
    store.saveAssistantStep(novelId, id, { text, calls: [], assistantMessage: { role: 'assistant', content: text } }, []);
    store.finishRun(novelId, id, text);
  }
  const service = new Service(store, { available: () => true });
  const handlers = { getState: i => service.state(i), contextUsage: () => null, getRunDetails: i => store.getRunDetails(i), getDocument: i => store.getDocument(i) };
  for (const [name, handler] of Object.entries(handlers)) ipcMain.handle('imagine:' + name, async (_event, input) => {
    try { const value = handler(input); if (name === 'getRunDetails') await delay(100); return { ok: true, value }; }
    catch (error) { return { ok: false, error: error.message }; }
  });
  protocol.handle('imagine', request => {
    const file = new URL(request.url).pathname.slice(1) || 'index.html';
    if (!['index.html', 'provider-config.js', 'app.js', 'layout.js', 'appearance.js', 'dropdown.js', 'markdown.js', 'vendor/markdown-it.min.js', 'style.css', 'icon.png'].includes(file)) return new Response('Not found', { status: 404 });
    return net.fetch(pathToFileURL(path.join(root, file === 'provider-config.js' ? 'src/shared/provider-config.js' : 'src/renderer/' + file)).href);
  });
  // Hidden Windows surfaces need an active compositor to receive native wheel input.
  window = new BrowserWindow({ show: false, width: 1480, height: 900, webPreferences: { offscreen: process.platform === 'win32', preload: path.join(root, 'src/preload/index.cjs'), sandbox: true, contextIsolation: true, backgroundThrottling: false } });
  const js = code => window.webContents.executeJavaScript(code);
  const until = async code => { for (let n = 0; n < 120; n++) { if (await js(code)) return; await delay(25); } throw new Error('Timed out: ' + code); };
  const check = async (name, fn) => { try { const evidence = await fn(); checks.push({ name, passed: true, evidence }); } catch (error) { checks.push({ name, passed: false, error: error.message }); } };
  const metrics = () => js(`({top:$('#chat-scroll').scrollTop,gap:$('#chat-scroll').scrollHeight-$('#chat-scroll').clientHeight-$('#chat-scroll').scrollTop,following:followLatest,jumpVisible:!$('#jump-to-latest').hidden})`);
  const wheel = async (selector, deltaY) => {
    const point = await js(`(() => {const r=$(${JSON.stringify(selector)}).getBoundingClientRect(),s=$('#chat-scroll').getBoundingClientRect();return {x:Math.round(r.left+40),y:Math.round((Math.max(r.top,s.top)+Math.min(r.bottom,s.bottom))/2)};})()`);
    window.webContents.sendInputEvent({ type: 'mouseMove', ...point });
    window.webContents.sendInputEvent({ type: 'mouseWheel', ...point, deltaX: 0, deltaY });
    // Wait for the wheel animation to settle before comparing scroll positions.
    await delay(process.platform === 'win32' ? 500 : 160);
  };
  await window.loadURL('imagine://app/'); await until(`!!state && $$('[data-activity]').length === 16`);
  for (const kind of ['tool', 'thought']) {
    await js(`globalThis.record=$$('[data-activity]').find(e=>e.dataset.activity.includes(':${kind}:'));record.querySelector('summary').click()`);
    await until(`record.open && record.querySelector('.activity-detail')?.scrollHeight>300 && detailRequests.size===0`);
    await js(`globalThis.detail=record.querySelector('.activity-detail');detail.id='scroll-test-detail';followLatest=false;setChatScroll($('#chat-scroll').scrollTop+record.getBoundingClientRect().top-$('#chat-scroll').getBoundingClientRect().top-40);detail.scrollTop=0;document.activeElement.blur()`);
    await delay(100);
    await check(kind + ': detail scrolls internally before reaching its edge', async () => {
      const before = await metrics(); await wheel('#scroll-test-detail', -100);
      const after = await metrics(), innerTop = await js('detail.scrollTop');
      assert.ok(innerTop > 0, 'wheel did not scroll detail'); assert.ok(Math.abs(after.top - before.top) <= 1, 'outer scrolled before detail edge');
      return { before, after, innerTop };
    });
    await check(kind + ': downward wheel at detail bottom continues the conversation', async () => {
      await js('detail.scrollTop=detail.scrollHeight'); await delay(100);
      const before = await metrics(); await wheel('#scroll-test-detail', -280); const after = await metrics();
      assert.ok(after.top > before.top + 20, JSON.stringify({ before, after })); return { before, after };
    });
    await check(kind + ': upward wheel at detail top continues the conversation', async () => {
      await js(`setChatScroll($('#chat-scroll').scrollTop+record.getBoundingClientRect().top-$('#chat-scroll').getBoundingClientRect().top+50);detail.scrollTop=0`); await delay(100);
      const before = await metrics(); await wheel('#scroll-test-detail', 100); const after = await metrics();
      assert.ok(after.top < before.top - 20, JSON.stringify({ before, after })); return { before, after };
    });
    await js(`detail.removeAttribute('id');record.querySelector('summary').click()`); await delay(60);
  }
  await check('manual scrolling past the last expanded record reaches bottom and resumes following', async () => {
    await js(`globalThis.record=$$('[data-activity]').filter(e=>e.dataset.activity.includes(':tool:')).at(-1);record.querySelector('summary').click()`);
    await until(`record.querySelector('.activity-detail')?.scrollHeight>300 && detailRequests.size===0`);
    await js(`globalThis.detail=record.querySelector('.activity-detail');detail.id='scroll-test-detail';detail.scrollTop=detail.scrollHeight;followLatest=false;setChatScroll($('#chat-scroll').scrollHeight-$('#chat-scroll').clientHeight-80)`); await delay(100);
    await wheel('#scroll-test-detail', -300);
    // Native wheel scrolling may still be animating after the initial dispatch delay.
    await until(`$('#chat-scroll').scrollHeight-$('#chat-scroll').clientHeight-$('#chat-scroll').scrollTop <= 4 && followLatest && $('#jump-to-latest').hidden`);
    const after = await metrics();
    assert.ok(after.gap <= 4 && after.following && !after.jumpVisible, JSON.stringify(after)); return after;
  });
  await check('bottom following survives a shorter viewport', async () => {
    await js(`$('#jump-to-latest').click()`); await delay(80);
    window.setContentSize(1480, 680); await delay(150); const after = await metrics();
    assert.ok(after.gap <= 4 && after.following, JSON.stringify(after)); return after;
  });
  await check('bottom following survives narrower conversation wrapping', async () => {
    await js(`$('#jump-to-latest').click();$('[data-resize="chat"]').dispatchEvent(new KeyboardEvent('keydown',{key:'Home',bubbles:true,cancelable:true}))`);
    await delay(150); const after = await metrics();
    assert.ok(after.gap <= 4 && after.following, JSON.stringify(after)); return after;
  });
  await check('a scrolled-up history reader stays put when the viewport height changes', async () => {
    await js(`followLatest=false;setChatScroll(400)`); await delay(80); const before = await metrics();
    window.setContentSize(1480, 800); await delay(150); const after = await metrics();
    assert.ok(Math.abs(after.top - before.top) <= 1 && !after.following && after.jumpVisible, JSON.stringify({ before, after })); return { before, after };
  });
  await check('return-to-bottom puts the last line above the composer fade', async () => {
    await js(`$('#jump-to-latest').click()`); await delay(80);
    const after = await metrics();
    const geometry = await js(`({lastBottom:$$('.agent-reply').at(-1).getBoundingClientRect().bottom,fadeTop:$('.compose-wrap').getBoundingClientRect().top-parseFloat(getComputedStyle($('#chat-panel')).getPropertyValue('--composer-fade-height'))})`);
    assert.ok(after.gap <= 4 && geometry.lastBottom <= geometry.fadeTop, JSON.stringify({ after, geometry })); return { after, geometry };
  });
  const liveId = store.startMessage({ novelId, sessionId, text: '继续写作', runId: 'live' });
  store.initRun(novelId, liveId, 'openai', []);
  const live = { id: 'live', novelId, sessionId, messageId: liveId, round: 1, phase: '模型生成', text: '', reasoning: '' };
  service.runs.set(novelId, live); await js('refresh()');
  const append = async text => {
    live.text += text;
    window.webContents.send('imagine:event', { novelId, sessionId, runId: 'live', type: 'delta', delta: text });
    await until(String.raw`$('#stream-text')?.textContent.replace(/\s/g,'') === ${JSON.stringify(live.text.replace(/\s/g, ''))}`); await delay(80);
  };
  await check('streaming follows the bottom with an earlier tool record still expanded', async () => {
    await append('她沿着长街往前走。\n\n'.repeat(30)); const after = await metrics();
    assert.ok(after.gap <= 4 && after.following, JSON.stringify(after));
    assert.ok(await js(`$$('[data-activity][open]').some(e=>e.dataset.activity.includes(':tool:'))`)); return after;
  });
  await check('scrolling up stops following and new tokens preserve the reading position', async () => {
    await wheel('#stream-text', 250); const before = await metrics();
    assert.ok(!before.following && before.gap > 20, JSON.stringify(before));
    await append('远处传来脚步声。\n\n'.repeat(10)); const after = await metrics();
    assert.ok(!after.following && after.jumpVisible && Math.abs(after.top-before.top) <= 1, JSON.stringify({ before, after })); return { before, after };
  });
  await check('return-to-bottom resumes streaming and survives the final saved reply', async () => {
    await js(`$('#jump-to-latest').click()`); await append('她停下脚步，回头望去。\n\n');
    store.saveAssistantStep(novelId, liveId, { text: live.text, calls: [], assistantMessage: { role: 'assistant', content: live.text } }, []);
    store.finishRun(novelId, liveId, live.text); service.runs.clear();
    window.webContents.send('imagine:event', { novelId, sessionId, runId: 'live', type: 'idle' });
    await until(`!sessionRunning() && !$('#stream-text')`); await delay(80); const after = await metrics();
    assert.ok(after.gap <= 4 && after.following && !after.jumpVisible, JSON.stringify(after)); return after;
  });
  const report = { capturedAt: new Date().toISOString(), sourceRoot: root, electron: process.versions.electron, checks, note: 'Real isolated Electron renderer and native wheel events with synthetic records; no installed-app or real-model validation.' };
  fs.mkdirSync(path.dirname(reportPath), { recursive: true }); fs.writeFileSync(reportPath, JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report, null, 2));
  assert.ok(checks.every(c => c.passed), 'Chat scroll regression failed');
}).catch(error => { console.error(error.stack); exitCode = 1; }).finally(() => {
  window?.destroy(); store?.close();
  if (!process.env.IMAGINE_SMOKE_DIR) fs.rmSync(temp, { recursive: true, force: true });
  app.exit(exitCode);
});
