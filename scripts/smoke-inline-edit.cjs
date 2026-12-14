'use strict';
// Exercise the production renderer, IPC and Pi branch handling with an isolated fake model.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { app, BrowserWindow, ipcMain, protocol, net } = require('electron');
const workspace = path.resolve(__dirname, '..'), root = path.resolve(process.argv[2] || workspace);
const { Store } = require(path.join(root, 'src/main/store.cjs'));
const { Service } = require(path.join(root, 'src/main/service.cjs'));
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'imagine-inline-edit-'));
app.setPath('userData', path.join(temp, 'electron'));
protocol.registerSchemesAsPrivileged([{ scheme: 'imagine', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const q = JSON.stringify, checks = [], contexts = [], rendererErrors = [];
let window, store, exitCode = 0;
app.whenReady().then(async () => {
  store = new Store(temp);
  const novelId = store.state.novels[0].id;
  const original = '把第二幕写成海边重逢。\n\n保留人物克制的对话，以及 **尚未揭开的误会**。';
  const revised = '把第二幕改成雨夜的车站重逢。\n\n保留人物克制的对话，先埋下误会，暂时不揭晓答案。';
  let round = 0, editRequests = 0, rejectNextEdit = false, releaseEdit = null, holdNextEdit = false;
  const service = new Service(store, { available: () => true, decrypt: s => s }, event => window?.webContents.send('imagine:event', event), {
    generate: async (_p, _k, context, { onText }) => {
      contexts.push(structuredClone(context)); round++;
      if (round === 2) {
        const call = { id: 'write-before-edit', name: 'write', arguments: JSON.stringify({ path: '正文/重逢.md', content: '已写入的旧稿应当保留。' }) };
        return { text: '', calls: [call], assistantMessage: { role: 'assistant', content: null, tool_calls: [{ id: call.id, type: 'function', function: { name: call.name, arguments: call.arguments } }] } };
      }
      const text = round === 1 ? '前文约定：两人多年未见。' : round === 3 ? '旧分支回复。\n\n' + '海风吹过，他们在港口再次相遇。\n\n'.repeat(16) : '已按新消息重新构思车站重逢。';
      onText(text); await delay(40);
      return { text, calls: [], assistantMessage: { role: 'assistant', content: text } };
    },
  });
  service.saveProvider({ name: 'isolated', protocol: 'openai', model: 'fake', baseUrl: 'http://localhost:4189', maxTokens: 4096 });
  const sessionId = service.createSession({ novelId, title: '原位编辑验证' });
  const otherSessionId = service.createSession({ novelId, title: '另一段对话' });
  store.selectSession({ novelId, sessionId });
  const handlers = {
    getState: i => service.state(i), contextUsage: i => service.contextUsage(i),
    send: async i => {
      if (i.editMessageId) {
        editRequests++;
        if (rejectNextEdit) { rejectNextEdit = false; throw new Error('测试发送失败，请重试'); }
        if (holdNextEdit) { holdNextEdit = false; await new Promise(resolve => { releaseEdit = resolve; }); }
      }
      return service.start(i);
    },
    getRunDetails: i => store.getRunDetails(i), getDocument: i => store.getDocument(i),
    selectSession: i => store.selectSession(i), cancel: i => service.cancel(i),
  };
  for (const [name, handler] of Object.entries(handlers)) ipcMain.handle('imagine:' + name, async (_event, input) => {
    try { return { ok: true, value: await handler(input) }; }
    catch (error) { return { ok: false, error: error.message }; }
  });
  protocol.handle('imagine', request => {
    const file = new URL(request.url).pathname.slice(1) || 'index.html';
    if (!['index.html', 'provider-config.js', 'app.js', 'layout.js', 'appearance.js', 'dropdown.js', 'markdown.js', 'vendor/markdown-it.min.js', 'style.css', 'icon.png'].includes(file)) return new Response('Not found', { status: 404 });
    return net.fetch(pathToFileURL(path.join(root, file === 'provider-config.js' ? 'src/shared/provider-config.js' : 'src/renderer/' + file)).href);
  });
  window = new BrowserWindow({ show: false, width: 1480, height: 960, webPreferences: { preload: path.join(root, 'src/preload/index.cjs'), sandbox: true, contextIsolation: true, backgroundThrottling: false } });
  window.webContents.on('console-message', (_event, level, message) => { if (level === 3) rendererErrors.push(message); });
  const js = code => window.webContents.executeJavaScript(code);
  const until = async code => { for (let n = 0; n < 400; n++) { if (await js(code)) return; await delay(25); } throw new Error('Timed out: ' + code); };
  const draft = value => js(`$('#edit-message-text').value=${q(value)};$('#edit-message-text').dispatchEvent(new Event('input',{bubbles:true}))`);
  const open = () => js(`$('[data-edit-message]').scrollIntoView({block:'center'});$('[data-edit-message]').click()`);
  const key = (name, options = {}) => js(`$('#edit-message-text').dispatchEvent(new KeyboardEvent('keydown',{key:${q(name)},bubbles:true,cancelable:true,...${q(options)}}))`);
  const send = async text => {
    await js(`$('#prompt').value=${q(text)};$('#chat-form').requestSubmit()`);
    await until(`book().messages.some(m=>m.role==='user'&&m.text===${q(text)}&&m.status==='done')&&!state.runs.length`);
  };
  await window.loadURL('imagine://app/'); await until('!!state');
  await send('前文设定：两人多年未见。'); await send(original);
  const originalMessage = store.getBook(novelId).messages.filter(m => m.role === 'user').at(-1);
  assert.equal(round, 3);
  assert.equal(await js(`$$('[data-edit-message]').length`), 1);
  await js(`$('#prompt').value='下一条消息的草稿'`);
  await open();
  assert.equal(await js(`!$('#dialog').open && $('#edit-message-text').value===${q(original)} && document.activeElement.id==='edit-message-text' && $('#prompt').disabled`), true);
  assert.equal(await js(`$('#edit-message-form').closest('[data-message-id]').dataset.messageId`), originalMessage.id);
  assert.equal(await key('Enter'), true, 'Enter must keep its native newline behavior');
  assert.equal(editRequests, 0);
  await draft('暂时改写 <script>not executable</script>');
  await js(`$('#edit-message-text').dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}))`);
  await js('refresh()');
  await key('Enter', { metaKey: true }); await key('Escape');
  assert.equal(await js(`!!$('#edit-message-text')`), true); assert.equal(editRequests, 0);
  await js(`$('#edit-message-text').dispatchEvent(new CompositionEvent('compositionend',{bubbles:true}))`);
  await key('Escape');
  assert.equal(await js(`!$('#edit-message-form') && !$('#prompt').disabled && $('#prompt').value==='下一条消息的草稿' && document.activeElement.hasAttribute('data-edit-message')`), true);
  assert.equal(store.getBook(novelId).messages.find(m => m.id === originalMessage.id).text, original);
  checks.push('Edit opens inside the original bubble with raw Markdown; cancel/Escape preserve the original conversation and composer draft; Enter and IME composition do not submit');

  await open(); await draft('多行修改稿。\n'.repeat(70));
  await js(`globalThis.editNode=$('#edit-message-text');editNode.focus({preventScroll:true});editNode.setSelectionRange(2,6);editNode.scrollTop=150;globalThis.editTop=editNode.getBoundingClientRect().top;globalThis.editScroll=editNode.scrollTop`);
  await js('refresh()'); await delay(100);
  assert.equal(await js(`editNode===$('#edit-message-text') && document.activeElement===editNode && editNode.selectionStart===2 && editNode.selectionEnd===6 && editNode.scrollTop===editScroll && Math.abs(editNode.getBoundingClientRect().top-editTop)<=1`), true);
  await js(`switchSession(${q(novelId)},${q(otherSessionId)})`);
  assert.equal(await js(`!$('#edit-message-form') && !$('#prompt').disabled`), true);
  await js(`switchSession(${q(novelId)},${q(sessionId)})`);
  assert.equal(await js(`$('#edit-message-text').value`), '多行修改稿。\n'.repeat(70));
  await draft(' \n ');
  assert.equal(await js(`$('#edit-message-form [type=submit]').disabled`), true);
  await key('Enter', { ctrlKey: true }); assert.equal(editRequests, 0);
  checks.push('Background refresh retains textarea identity, selection, focus, inner scroll and viewport; session navigation retains the edit draft; blank submissions are blocked');

  await draft(revised); rejectNextEdit = true;
  await key('Enter', { ctrlKey: true });
  await until(`$('#edit-message-error')?.textContent.includes('测试发送失败')`);
  assert.equal(await js(`$('#edit-message-text').value===${q(revised)} && !$('#edit-message-text').disabled && document.activeElement.id==='edit-message-text'`), true);
  assert.equal(store.getBook(novelId).messages.find(m => m.id === originalMessage.id).text, original);
  await draft(revised);
  for (const theme of ['dark', 'light', 'github-dark', 'github-light']) {
    window.setContentSize(600, 960);
    await js(`ImagineAppearance.update({theme:${q(theme)}});render()`); await delay(40);
    assert.equal(await js(`$('#chat-scroll').scrollWidth <= $('#chat-scroll').clientWidth + 1 && $('#edit-message-form').scrollWidth <= $('#edit-message-form').clientWidth + 1`), true, theme + ' overflows');
  }
  window.setContentSize(1480, 960);
  await js(`ImagineAppearance.update({theme:'github-dark'});render();$('#edit-message-form').scrollIntoView({block:'center'});$('#edit-message-text').focus({preventScroll:true})`);
  await delay(80);
  assert.ok(await js(`$('#edit-message-text').clientHeight <= 100`), 'Editor should shrink back after widening the window');
  assert.equal(await js(`$('#edit-message-text').scrollHeight <= $('#edit-message-text').clientHeight`), true, 'A short draft should not need an inner scrollbar');
  await js(`$('#toast').classList.remove('visible')`);
  await delay(350);
  const rect = await js(`(()=>{const r=$('#chat-panel').getBoundingClientRect();return {x:Math.round(r.x),y:Math.round(r.y),width:Math.floor(r.width),height:Math.floor(r.height)}})()`);
  const out = path.resolve(process.argv[3] || path.join(workspace, 'spec/validation')); fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, 'inline-message-edit.png'), (await window.webContents.capturePage(rect)).toPNG());
  checks.push('Send failure keeps the draft and displays an inline error; editor fits four themes at narrow width with fixed typography');

  await key('Enter', { metaKey: true });
  await until(`!$('#edit-message-form')&&!state.runs.length&&book().messages.some(m=>m.role==='user'&&m.text===${q(revised)}&&m.status==='done')`);
  assert.equal(editRequests, 2); assert.equal(round, 4);
  const messages = contexts[3].messages;
  assert.deepEqual(messages.filter(m => m.role === 'user').map(m => m.content.split('\n\n<system_reminder>')[0]), ['前文设定：两人多年未见。', revised]);
  assert.doesNotMatch(JSON.stringify(messages), /海边重逢|旧分支回复|write-before-edit/);
  assert.equal(store.projects.read(novelId, '正文/重逢.md'), '已写入的旧稿应当保留。');
  assert.equal(await js(`$('#prompt').value==='下一条消息的草稿' && document.activeElement.id==='prompt'`), true);
  const meta = store.getBook(novelId).sessions.find(s => s.id === sessionId);
  assert.match(fs.readFileSync(path.join(temp, 'pi/sessions', novelId, meta.piFile), 'utf8'), /海边重逢/);
  checks.push('Cmd+Enter retries successfully through real IPC/Pi: the previous context remains, superseded input/reply/tool calls are excluded, old branch is recoverable and written files remain');

  await open(); await draft('车站重逢：另一种写法。'); holdNextEdit = true;
  await js(`$('#edit-message-form').requestSubmit();$('#edit-message-form').requestSubmit()`);
  await until(`$('#edit-message-text')?.disabled`); await delay(60);
  assert.equal(editRequests, 3); assert.equal(typeof releaseEdit, 'function');
  await js(`switchSession(${q(novelId)},${q(otherSessionId)});`);
  await js(`$('#prompt').value='另一段对话的草稿';$('#prompt').focus();globalThis.otherTop=$('#chat-scroll').scrollTop`);
  releaseEdit(); await until('messageEdits.size === 0 && !state.runs.length');
  for (let n = 0; n < 400 && service.runs.size; n++) await delay(25);
  await delay(160);
  assert.equal(await js(`activeSessionId===${q(otherSessionId)}&&$('#prompt').value==='另一段对话的草稿'&&document.activeElement.id==='prompt'&&$('#chat-scroll').scrollTop===otherTop`), true);
  assert.equal(round, 5); assert.equal(editRequests, 3);
  checks.push('Repeated clicks submit once; completing an edit after navigating away does not change the other chat, draft, focus or scroll');
  assert.equal(rendererErrors.length, 0, rendererErrors.join('\n'));
  const report = { capturedAt: new Date().toISOString(), sourceRoot: root, electron: process.versions.electron, checks, editRequests, modelCalls: round, note: 'Production Electron renderer, IPC and Pi SDK with isolated fake model. Native Chinese IME and remote model were not exercised.' };
  fs.writeFileSync(path.join(out, 'inline-message-edit-smoke.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report, null, 2));
}).catch(error => { console.error(error.stack); exitCode = 1; }).finally(() => {
  window?.destroy(); store?.close(); fs.rmSync(temp, { recursive: true, force: true }); app.exit(exitCode);
});
