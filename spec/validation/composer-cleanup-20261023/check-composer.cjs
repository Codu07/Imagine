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

  const metrics = async label => {
    const m=await js(`(() => {const rect=s=>{const r=$(s).getBoundingClientRect();return {left:r.left,right:r.right,top:r.top,bottom:r.bottom,width:r.width,height:r.height}};return {header:rect('.topbar'),actions:rect('.top-actions'),chat:rect('#chat-scroll'),preview:rect('#preview-panel'),document:rect('#document-scroll'),picker:rect('#document-picker'),overflow:document.documentElement.scrollWidth>innerWidth,toolbarCount:$$('.document-toolbar').length,dragRegion:getComputedStyle($('#document-picker')).webkitAppRegion,buttons:$$('.topbar button').filter(b=>b.checkVisibility()).map(b=>{const r=b.getBoundingClientRect();return {id:b.id,left:r.left,right:r.right,top:r.top,bottom:r.bottom,width:r.width}})}})()`);
    checks.push({label,...m});return m;
  };
  if(before){fs.writeFileSync(path.join(out,'before-metrics.json'),JSON.stringify(await metrics('before'),null,2));return;}
  const near=(a,b,label)=>assert.ok(Math.abs(a-b)<1,`${label}: ${a} vs ${b}`);
  const check = async (label,split=true) => {

    const typography=await js(`(() => {const size=s=>getComputedStyle($(s)).fontSize;return {title:size('#current-title'),session:size('#session-name'),file:size('#document-path'),marker:!!$('#chat-form .transcript-prompt'),hint:!!$('#chat-form .composer-hint'),inputInset:getComputedStyle($('#chat-form')).paddingLeft}})()`);
    assert.equal(typography.marker,false);assert.equal(typography.hint,false);
    assert.equal(typography.title,'13px');assert.equal(typography.session,typography.title);assert.equal(typography.file,typography.title);assert.equal(typography.inputInset,'12px');
    const m=await metrics(label);checks.at(-1).typography=typography;

    assert.equal(m.header.height,42);assert.equal(m.overflow,false);assert.equal(m.toolbarCount,0);assert.equal(m.dragRegion,'no-drag');
    if(split){near(m.chat.top,m.document.top,'scroll areas aligned');near(m.actions.left,m.preview.left,'title aligned with pane');}
    if(m.picker.width){assert.ok(m.picker.top>=m.header.top && m.picker.bottom<=m.header.bottom);assert.ok(m.picker.width>24);}
    for(const b of m.buttons) assert.ok(b.left>=m.header.left && b.right<=m.header.right+1 && b.width>0 && b.top>=0 && b.bottom<=m.header.bottom,JSON.stringify({label,b,header:m.header}));
    const actions=m.buttons.filter(b=>b.id!=='menu');for(let n=1;n<actions.length;n++)assert.ok(actions[n-1].right<=actions[n].left+1,'buttons overlap: '+label);
    return m;
  };
  for(const theme of ['dark','light','github-dark','github-light']){
    await js(`ImagineAppearance.update({theme:${JSON.stringify(theme)}})`);await delay(80);await check(theme);
    fs.writeFileSync(path.join(out,'workspace-'+theme+'.png'),(await window.webContents.capturePage()).toPNG());
  }
  await js(`$('#document-picker').focus();$('#document-picker').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true,cancelable:true}))`);
  await until(`$('#document-menu').matches(':popover-open')`);
  const menu=await js(`(()=>{const r=$('#document-menu').getBoundingClientRect(),p=$('#document-picker').getBoundingClientRect();return {top:r.top,bottom:r.bottom,left:r.left,right:r.right,triggerBottom:p.bottom,width:innerWidth,height:innerHeight}})()`);
  assert.ok(menu.top>=menu.triggerBottom && menu.left>=0 && menu.right<=menu.width && menu.bottom<=menu.height);
  fs.writeFileSync(path.join(out,'picker-open.png'),(await window.webContents.capturePage()).toPNG());
  await js(`$('#document-menu').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}))`);
  assert.equal(await js(`!$('#document-menu').matches(':popover-open') && document.activeElement.id==='document-picker'`),true);
  await js(`$('#document-picker').click();globalThis.nextFile=$('#document-menu [data-document-id]:not([aria-current])').dataset.documentId;$('#document-menu [data-document-id]:not([aria-current])').click()`);
  await until(`documentId===nextFile && !$('#document-menu').matches(':popover-open')`);
  assert.equal(await js(`document.activeElement.id==='document-picker' && $('#document-picker').title===doc().path && $('.document-footer #version-label').textContent==='v.'+String(doc().revision).padStart(2,'0')`),true);
  checks.push({label:'keyboard open/Escape, menu bounds, file selection and version update',passed:true});
  await js(`globalThis.savedTitle=$('#current-title').textContent;globalThis.savedSession=$('#session-name').textContent;globalThis.savedPath=$('#document-path').textContent;$('#current-title').textContent='很长的作品名称'.repeat(20);$('#session-name').textContent='很长的对话名称'.repeat(20);$('#document-path').textContent='多层目录/'.repeat(20)+'长文件名.md'`);
  for(const direction of ['Home','End']){await js(`$('[data-resize="chat"]').dispatchEvent(new KeyboardEvent('keydown',{key:${JSON.stringify(direction)},bubbles:true,cancelable:true}))`);await delay(60);await check('long titles, split '+direction);}
  await js(`$('[data-resize="chat"]').dispatchEvent(new MouseEvent('dblclick',{bubbles:true}));$('#current-title').textContent=savedTitle;$('#session-name').textContent=savedSession;$('#document-path').textContent=savedPath;$('#focus').click()`);await delay(80);
  await check('focus mode',false);assert.equal(await js(`getComputedStyle($('#preview-panel')).borderTopLeftRadius`),'14px');
  await js(`$('#close-preview').click()`);await delay(80);await check('preview closed',false);assert.equal(await js(`$('#document-picker').checkVisibility() || $('#close-preview').checkVisibility()`),false);
  await js(`$('#open-preview').click()`);
  for(const width of [920,901]){window.setContentSize(width,780);await delay(100);await check(width+'px split');}
  for(const width of [900,600,390]){
    window.setContentSize(width,780);await delay(100);await js(`setPreviewOpen(true,false)`);await check(width+'px preview',false);
    await js(`$('#document-picker').click()`);await until(`$('#document-menu').matches(':popover-open')`);
    assert.equal(await js(`(()=>{const r=$('#document-menu').getBoundingClientRect();return r.left>=0&&r.right<=innerWidth&&r.bottom<=innerHeight})()`),true);
    await js(`closeFileMenu();$('[data-pane="chat"]').click()`);await check(width+'px chat',false);
    assert.equal(await js(`$('#document-picker').checkVisibility()`),false);
  }
  assert.deepEqual(errors,[]);
  fs.writeFileSync(path.join(out,'visual-checks.json'),JSON.stringify({checks,rendererErrors:errors,note:'Composer cleanup and shared title typography in isolated source Electron renderer; no installed-app or live-model acceptance.'},null,2)+'\n');
  console.log(JSON.stringify({scenarios:checks.length,rendererErrors:errors}));
}).catch(error=>{console.error(error.stack);exitCode=1}).finally(()=>{window?.destroy();store?.close();fs.rmSync(temp,{recursive:true,force:true});app.exit(exitCode)});
