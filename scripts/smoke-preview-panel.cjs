'use strict';
// Preview visibility, persistence and reading-position regression in the real renderer.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { app, BrowserWindow, ipcMain, protocol, net } = require('electron');
const workspace = path.resolve(__dirname, '..'), root = path.resolve(process.argv[2] || workspace);
const { Store } = require(path.join(root, 'src/main/store.cjs'));
const { Service } = require(path.join(root, 'src/main/service.cjs'));
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'imagine-preview-')); 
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
  const previewDocument = store.getDocuments(novelId)[0];
  store.editDocument({ novelId, documentId: previewDocument.id, expectedRevision: previewDocument.revision, content: '# 预览关闭回归\n\n' + '这是需要保留阅读位置的文章段落。\n\n'.repeat(120) });
  const service = new Service(store, { available: () => true });
  let detailCalls = 0;
  const handlers = { selectSession: i => store.selectSession(i), getState: i => service.state(i), contextUsage: () => null, getRunDetails: i => store.getRunDetails(i), getDocument: i => store.getDocument(i) };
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
  const js = code => window.webContents.executeJavaScript(code).catch(error => { throw new Error(error.message + ' in: ' + code.slice(0, 250)); });
  const until = async code => { for (let n = 0; n < 160; n++) { if (await js(code)) return; await delay(25); } throw new Error('Timed out: ' + code); };
  const q = JSON.stringify, key = suffix => q(`${novelId}:${ids[6]}:${suffix}`);
  const row = suffix => `$$('[data-activity]').find(el => el.dataset.activity === ${key(suffix)})`;
  const click = suffix => js(`${row(suffix)}.querySelector('summary').click()`);
  const measure = () => js(`({ top:$('#chat-scroll').scrollTop, bottom:$('#chat-scroll').scrollHeight-$('#chat-scroll').clientHeight, heading:${row('tool:read6')}.querySelector('summary').getBoundingClientRect().top })`);
  const near = (actual, expected, label) => assert.ok(Math.abs(actual - expected) <= 1, `${label}: ${actual} != ${expected}`);
  const emit = event => window.webContents.send('imagine:event', { novelId, sessionId, runId: 'live', ...event });
  await window.loadURL('imagine://app/'); await until(`!!state && $$('[data-activity]').length === 72`);
  const visible = selector => js(`!!$(${q(selector)}).getClientRects().length`);
  const geometry = () => js(`({chat:$('#chat-panel').getBoundingClientRect().width,preview:$('#preview-panel').getBoundingClientRect().width,main:$('.panels').getBoundingClientRect().width,messages:$('#messages').getBoundingClientRect().width,overflow:$('#chat-scroll').scrollWidth-$('#chat-scroll').clientWidth})`);
  const out = path.resolve(process.argv[3] || path.join(workspace, 'spec/validation/preview-panel'));
  fs.mkdirSync(out, { recursive: true });
  assert.equal(await visible('#preview-panel'), true);
  assert.equal(await visible('#open-preview'), false);
  await js(`$('[data-resize="chat"]').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',shiftKey:true,bubbles:true,cancelable:true}));
    $('#document-scroll').scrollTo({top:420,behavior:'instant'});globalThis.originalDocument=$('#document').firstElementChild;
    globalThis.originalInput=$('#prompt');originalInput.value='尚未发送的草稿';originalInput.setSelectionRange(2,5);
    followLatest=false;setChatScroll($('#chat-scroll').scrollTop+$$('[data-message-id]')[6].getBoundingClientRect().top-$('#chat-scroll').getBoundingClientRect().top-12);
    globalThis.reading=captureChatViewport()`);
  const split = await geometry(), ratio = await js('ImagineLayout.get().chatRatio');
  const selectedDocument = await js('documentId'), documentTop = await js(`$('#document-scroll').scrollTop`);
  assert.ok(documentTop > 0);
  await js(`$('#document-picker').click();$('#close-preview').click()`); await delay(60);
  assert.equal(await visible('#preview-panel'), false);
  assert.equal(await visible('[data-resize="chat"]'), false);
  assert.equal(await visible('#open-preview'), true);
  assert.equal(await js(`$('#document-menu').matches(':popover-open')`), false);
  assert.equal(await js(`document.activeElement.id`), 'open-preview');
  const closed = await geometry(); near(closed.chat, closed.main, 'Chat takes available panel space');
  assert.ok(closed.messages <= 760.5 && closed.overflow <= 1);
  near(await js(`reading.anchor.getBoundingClientRect().top`), await js('reading.anchorTop'), 'Closing preserves reading anchor');
  assert.equal(await js(`$('#prompt')===originalInput && originalInput.value==='尚未发送的草稿' && originalInput.selectionStart===2 && originalInput.selectionEnd===5`), true);
  assert.equal(await js(`JSON.parse(localStorage.getItem('imagine.layout.v1')).previewOpen`), false);
  evidence.closed = closed;
  await delay(180);
  fs.writeFileSync(path.join(out, 'preview-closed.png'), (await window.webContents.capturePage()).toPNG());
  await js(`$('#open-preview').click()`); await delay(60);
  near((await geometry()).chat, split.chat, 'Reopening restores preferred split');
  assert.equal(await js('ImagineLayout.get().chatRatio'), ratio);
  assert.equal(await js(`documentId===${q(selectedDocument)} && $('#document').firstElementChild===originalDocument`), true);
  near(await js(`$('#document-scroll').scrollTop`), documentTop, 'Preview reading position restored');
  near(await js(`reading.anchor.getBoundingClientRect().top`), await js('reading.anchorTop'), 'Reopening preserves conversation anchor');
  assert.equal(await js('document.activeElement.id'), 'document-picker');
  checks.push('Close/reopen preserves both reading positions, draft and selection, document DOM and preferred split; closed chat fills available space with a 760px content cap');
  await delay(180);
  fs.writeFileSync(path.join(out, 'preview-open.png'), (await window.webContents.capturePage()).toPNG());

  await js(`$('#close-preview').click()`);
  const otherSession = store.createSession({novelId});
  await js(`switchSession(${q(novelId)},${q(otherSession)})`);
  assert.equal(await visible('#preview-panel'), false);
  await js(`switchSession(${q(novelId)},${q(sessionId)})`);
  window.webContents.reload(); await until(`!!state && !!window.ImagineLayout`); await delay(80);
  assert.equal(await visible('#preview-panel'), false);
  assert.equal(await visible('#open-preview'), true);
  assert.equal(await js('ImagineLayout.get().chatRatio'), ratio);
  await js(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))`);
  assert.equal(await visible('#preview-panel'), false, 'Escape must not reopen a closed preview');
  await js(`$('#open-preview').click();$('#document-picker').click()`); await delay(50);
  assert.equal(await visible('#preview-panel'), true);
  assert.equal(await js(`$('#document-menu').matches(':popover-open') && $('#document-menu').offsetWidth>200`), true);
  await js(`closeFileMenu();$('#focus').click()`);
  assert.equal(await visible('#chat-panel'), false);
  await js(`$('#close-preview').click()`);
  assert.equal(await visible('#chat-panel'), true);
  assert.equal(await visible('#sidebar'), true);
  assert.equal(await js(`$('.workspace').classList.contains('focus-mode')`), false);
  checks.push('Closed preference persists across session switches and reload; file picker explicitly reopens a usable preview; closing in focus mode restores chat and sidebar');

  const liveId = store.startMessage({novelId,sessionId,text:'继续创作',runId:'live'});
  store.initRun(novelId,liveId,'openai',[]);
  const live = {id:'live',novelId,sessionId,messageId:liveId,round:1,phase:'模型生成',text:'',reasoning:''};
  service.runs.set(novelId,live);await js('refresh()');
  live.text='关闭预览时仍在生成的回复。';emit({type:'delta',delta:live.text});
  await until(`$('#stream-text')?.textContent.includes('关闭预览时仍在生成')`);
  assert.equal(await visible('#preview-panel'), false);
  assert.equal(await js(`!!sessionRunning() && $('#send').getAttribute('aria-label')==='停止生成'`), true);
  await js(`$('#open-preview').click()`);
  assert.equal(await js(`!!sessionRunning()`), true);
  service.runs.clear();await js('refresh()');
  checks.push('Closing the preview does not stop or hide the active conversation stream');

  for(const width of [920,600]){
    window.setContentSize(width,800);await delay(80);
    for(const theme of ['dark','light','github-dark','github-light']){
      await js(`ImagineAppearance.update({theme:${q(theme)}});setPreviewOpen(true,false)`);await delay(40);
      assert.equal(await visible('#close-preview'), true);
      await js(`$('#close-preview').click()`);
      assert.equal(await visible('#chat-panel'), true);
      assert.ok((await geometry()).overflow<=1);
      assert.equal(await js(`(()=>{const r=$('#open-preview').getBoundingClientRect();return r.width>0&&r.left>=0&&r.right<=innerWidth})()`), true);
      if(width===600){
        assert.equal(await js(`$('[data-pane="chat"]').classList.contains('active')`), true);
        await js(`$('[data-pane="preview"]').click()`);
        assert.equal(await visible('#preview-panel'), true);
        assert.equal(await visible('#chat-panel'), false);
        await js(`$('[data-pane="chat"]').click()`);
        assert.equal(await visible('#chat-panel'), true);
      }
    }
  }
  await js(`globalThis.savedSetItem=Storage.prototype.setItem;Storage.prototype.setItem=()=>{throw new Error('Unavailable')};$('#close-preview').click();$('#open-preview').click();Storage.prototype.setItem=savedSetItem;true`);
  assert.equal(await visible('#preview-panel'), true);
  checks.push('Four themes with fixed typography fit narrow/compact windows; mobile tabs reopen closed preview and storage failure does not block toggling');
  const report={capturedAt:new Date().toISOString(),sourceRoot:root,checks,evidence,note:'Isolated production Electron renderer with synthetic sessions/events; no installed-app or real-model acceptance.'};
  fs.writeFileSync(path.join(out,'preview-panel-smoke.json'),JSON.stringify(report,null,2)+'\n');
  console.log(JSON.stringify(report,null,2));
}).catch(error=>{console.error(error.stack);exitCode=1}).finally(()=>{window?.destroy();store?.close();fs.rmSync(temp,{recursive:true,force:true});app.exit(exitCode)});
