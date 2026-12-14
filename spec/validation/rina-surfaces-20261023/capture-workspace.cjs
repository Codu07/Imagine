'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { app, BrowserWindow, ipcMain, protocol, net } = require('electron');
const root = path.resolve(__dirname, '../../..');
const out = __dirname;
const before = process.argv.includes('--before');
const { Store } = require(path.join(root, 'src/main/store.cjs'));
const { Service } = require(path.join(root, 'src/main/service.cjs'));
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'imagine-chat-preview-'));
app.setPath('userData', path.join(temp, 'electron'));
protocol.registerSchemesAsPrivileged([{ scheme: 'imagine', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
let window, store, exitCode = 0;
const checks = [], errors = [];
app.whenReady().then(async () => {
  store = new Store(temp);
  const service = new Service(store, { available: () => true });
  service.saveProvider({ name: '创作模型', protocol: 'openai', model: 'DeepSeek V3.2', baseUrl: 'http://127.0.0.1:4189/v1', maxTokens: 4096 });
  const novelId = store.state.novels[0].id;
  const sessionId = service.createSession({ novelId, title: '雨夜重逢' });
  store.selectSession({ novelId, sessionId });
  const userText = '把第二幕改成雨夜的车站重逢。保留人物克制的对话，先埋下误会，暂时不揭晓答案。';
  const id = store.startMessage({ novelId, sessionId, text: userText, runId: 'preview' });
  store.initRun(novelId, id, 'openai', []);
  const calls = [
    { id: 'read', name: 'read', arguments: JSON.stringify({ path: '背景/人物设定.md' }) },
    { id: 'edit', name: 'edit', arguments: JSON.stringify({ path: '正文/第二幕.md', oldText: '他们在海边相遇。', newText: '末班车开走以后，站台上只剩下雨声。' }) }
  ];
  store.saveAssistantStep(novelId, id, { text: '', reasoning: '保留人物之间的距离感，让动作和停顿承担情绪，不急于解释当年的误会。', calls, assistantMessage: { role: 'assistant', content: '' } }, []);
  const reply = '已经把重逢移到雨夜的车站。两个人的距离，先交给雨声和停顿来写。\n\n### 这次调整\n\n- **场景**：末班车离站后的空站台。\n- **对话**：只谈眼前的小事，避开当年的离别。\n- **伏笔**：一封没有寄出的信，留到后文揭开。\n\n> 她把伞往他那边挪了一点。\n>\n> “你还是不看天气预报。”\n>\n> 他没有接话，只低头看了看她淋湿的左肩。\n\n这一版保留了克制的语气，也给下一场对话留下了余地。';
  store.saveAssistantStep(novelId, id, { text: reply, calls: [], assistantMessage: { role: 'assistant', content: reply } }, []);
  store.finishRun(novelId, id, reply);
  store.transact(s => { const run = s.novels[0].agentRuns.find(r => r.messageId === id); for (const call of calls) run.receipts[call.id] = { success: true, output: '' }; });
  const handlers = { getState: i => service.state(i), contextUsage: () => null, getRunDetails: i => store.getRunDetails(i), getDocument: i => store.getDocument(i) };
  for (const [name, handler] of Object.entries(handlers)) ipcMain.handle('imagine:' + name, async (_e, input) => {
    try { return { ok: true, value: handler(input) }; } catch (e) { return { ok: false, error: e.message }; }
  });
  protocol.handle('imagine', request => {
    const name = new URL(request.url).pathname.slice(1) || 'index.html';
    if (!['index.html', 'provider-config.js', 'app.js', 'layout.js', 'appearance.js', 'dropdown.js', 'markdown.js', 'vendor/markdown-it.min.js', 'style.css', 'icon.png'].includes(name)) return new Response('Not found', { status: 404 });
    let file = path.join(root, name === 'provider-config.js' ? 'src/shared/provider-config.js' : 'src/renderer/' + name);
    const saved = path.join(out, 'before/src/renderer', name);
    if (before && fs.existsSync(saved)) file = saved;
    return net.fetch(pathToFileURL(file).href);
  });
  window = new BrowserWindow({ show: false, width: 1480, height: 980, webPreferences: { preload: path.join(root, 'src/preload/index.cjs'), sandbox: true, contextIsolation: true, backgroundThrottling: false } });
  window.webContents.on('console-message', (_event, level, message) => { if (level === 3) errors.push(message); });
  const js = code => window.webContents.executeJavaScript(code);
  const until = async code => { for (let n = 0; n < 120; n++) { if (await js(code)) return; await delay(30); } throw Error('Timed out: ' + code); };
  const capture = async name => {
    await delay(120);
    const rect = await js(`(() => {const r=$('#chat-panel').getBoundingClientRect();return {x:Math.round(r.x),y:Math.round(r.y),width:Math.floor(r.width),height:Math.floor(r.height)}})()`);
    fs.writeFileSync(path.join(out, name + '.png'), (await window.webContents.capturePage(rect)).toPNG());
  };
  const measure = async label => {
    const m = await js(`(() => {const s=$('#chat-scroll'),p=$('#prompt').getBoundingClientRect(),c=$('#chat-form').getBoundingClientRect(),b=$('.message.user>.message-body'),r=$('.agent-reply');return {scrollWidth:s.scrollWidth,clientWidth:s.clientWidth,promptInside:p.left>=c.left&&p.right<=c.right,userTextLeft:b&&b.getBoundingClientRect().left+parseFloat(getComputedStyle(b).paddingLeft),replyTextLeft:r&&r.getBoundingClientRect().left+parseFloat(getComputedStyle(r).paddingLeft),hintVisible:$('.composer-hint')&&getComputedStyle($('.composer-hint')).display!=='none'}})()`);
    assert.ok(m.scrollWidth <= m.clientWidth + 1 && m.promptInside, label + JSON.stringify(m));
    if (!before && m.userTextLeft && m.replyTextLeft) assert.ok(Math.abs(m.userTextLeft-m.replyTextLeft) <= 1, label + ': alignment');
    checks.push({ label, ...m });
  };
  await window.loadURL('imagine://app/'); await until('!!state && !!$(".agent-reply")');
  await js(`followLatest=false;setChatScroll(0)`);
  if (before) { await capture('before-dark'); fs.writeFileSync(path.join(out,'before-workspace.png'),(await window.webContents.capturePage()).toPNG()); console.log(JSON.stringify(await js(`({header:$('.topbar').offsetHeight,sidebar:$('#sidebar').offsetWidth,chatHeight:$('#chat-scroll').clientHeight,documentHeight:$('#document-scroll').clientHeight,conversationWidth:$('#messages').clientWidth})`))); return; }
  for (const theme of ['dark', 'light', 'github-dark', 'github-light']) {
    await js(`ImagineAppearance.update({theme:${JSON.stringify(theme)}});followLatest=false;setChatScroll(0)`);
    await measure(theme); await capture('chat-' + theme); fs.writeFileSync(path.join(out,'workspace-'+theme+'.png'),(await window.webContents.capturePage()).toPNG());
  }
  const surfaces = await js(`(() => {const selectors=['.sidebar','.topbar','.chat-panel','.document-toolbar','.document-footer','.activity-events','.activity-detail'];return selectors.map(selector=>{const el=$(selector),s=getComputedStyle(el);return {selector,borders:[s.borderTopWidth,s.borderRightWidth,s.borderBottomWidth,s.borderLeftWidth],background:s.backgroundColor,radius:s.borderRadius}})})()`);
  assert.ok(surfaces.every(s=>s.borders.every(b=>b==='0px')),JSON.stringify(surfaces));
  const compact=await js(`({header:$('.topbar').offsetHeight,sidebar:$('#sidebar').offsetWidth,chatHeight:$('#chat-scroll').clientHeight,documentHeight:$('#document-scroll').clientHeight,conversationWidth:$('#messages').clientWidth,documentToolbar:$('.document-toolbar').offsetHeight,documentFooter:$('.document-footer').offsetHeight})`);
  checks.push({label:'borderless distinct surfaces and compact geometry',surfaces,compact});
  assert.equal(compact.header,42);assert.equal(compact.sidebar,208);assert.equal(compact.documentToolbar,36);assert.equal(compact.documentFooter,26);
  await js(`ImagineAppearance.update({theme:'dark'});$('[data-activity]').querySelector('summary').click()`);
  await until('detailRequests.size===0 && !!$(".activity-detail .prose")');
  await capture('chat-expanded');
  await js(`$('[data-edit-message]').click()`); await until('!!$("#edit-message-text")');
  await measure('inline edit'); await capture('chat-editing');
  await js(`$('#cancel-edit-message').click();$('[data-activity][open]').querySelector('summary').click()`);
  window.setContentSize(920, 780); await delay(150); await js(`$('[data-resize="chat"]').dispatchEvent(new KeyboardEvent('keydown',{key:'Home',bubbles:true,cancelable:true}))`); await delay(80); await measure('narrow split'); await capture('chat-narrow'); fs.writeFileSync(path.join(out,'workspace-narrow.png'),(await window.webContents.capturePage()).toPNG());
  window.setContentSize(1480, 980); await delay(80);
  await js(`$('#close-preview').click()`); await delay(80); await measure('preview closed'); await capture('chat-wide');
  const emptyId = service.createSession({ novelId, title: '新的故事' }); store.selectSession({ novelId, sessionId: emptyId });
  await js(`activeSessionId=${JSON.stringify(emptyId)};refresh()`); await until('!!$(".empty-msg")'); await measure('empty'); await capture('chat-empty');
  store.selectSession({ novelId, sessionId });
  const liveId = store.startMessage({ novelId, sessionId, text: '继续写她如何回应。', runId: 'live' }); store.initRun(novelId, liveId, 'openai', []);
  const live = { id: 'live', novelId, sessionId, messageId: liveId, round: 1, phase: '模型生成', text: '', reasoning: '让人物先行动，再开口。' };
  service.runs.set(novelId, live); await js(`activeSessionId=${JSON.stringify(sessionId)};refresh()`); await until('!!$("#activity-status")');
  await js(`$('#jump-to-latest').click()`); await capture('chat-thinking');
  live.text = '她没有追问，只把手里那杯温热的茶递了过去。';
  window.webContents.send('imagine:event', { novelId, sessionId, runId: 'live', type: 'delta', delta: live.text });
  await until('$("#stream-text")?.textContent.includes("温热")');
  assert.equal(await js(`getComputedStyle($('#stream-text')).lineHeight===getComputedStyle($('.agent-reply')).lineHeight`),true);
  await capture('chat-streaming'); checks.push({ label: 'streaming uses the completed reply typography', passed: true });
  service.runs.clear();
  await js(`refresh();$('#settings').click()`); await until(`!$('#settings-page').hidden && !!$('#provider-library .model-list-row')`);
  for (const theme of ['dark','light']) {
    await js(`ImagineAppearance.update({theme:${JSON.stringify(theme)}})`); await delay(100);
    fs.writeFileSync(path.join(out,'settings-'+theme+'.png'),(await window.webContents.capturePage()).toPNG());
    const settings=await js(`(() => {const a=getComputedStyle($('.preferences-sidebar')),b=getComputedStyle($('.preferences-scroll'));return {sidebar:a.backgroundColor,content:b.backgroundColor,border:a.borderRightWidth,overflow:document.documentElement.scrollWidth>innerWidth}})()`);
    assert.equal(settings.border,'0px');assert.notEqual(settings.sidebar,settings.content);assert.equal(settings.overflow,false);checks.push({label:'settings '+theme,...settings});
  }
  await js(`$('#nav-appearance').click()`); await delay(100);fs.writeFileSync(path.join(out,'settings-appearance.png'),(await window.webContents.capturePage()).toPNG());
  await js(`$('#nav-models').click();$('#new-config').click()`); await until(`$('#dialog').open`); await delay(100);
  fs.writeFileSync(path.join(out,'settings-model-dialog.png'),(await window.webContents.capturePage()).toPNG());
  assert.deepEqual(errors, []);
  fs.writeFileSync(path.join(out, 'visual-checks.json'), JSON.stringify({ checks, rendererErrors: errors, note: 'Isolated source Electron renderer with synthetic Chinese conversation; no real model or installed app verification.' },null,2)+'\n');
  console.log(JSON.stringify({ checks: checks.length, rendererErrors: errors }));
}).catch(error => { console.error(error.stack); exitCode=1; }).finally(() => { window?.destroy();store?.close();fs.rmSync(temp,{recursive:true,force:true});app.exit(exitCode); });
