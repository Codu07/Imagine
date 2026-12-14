'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { app, BrowserWindow, ipcMain, protocol, net } = require('electron');
const root = path.resolve(__dirname, '../../..');
const out = __dirname;
const before = false, baseline = process.argv.includes('--baseline');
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
    if (baseline && name === 'style.css') file = path.join(out, 'before-style.css');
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

  const inspect = () => js(`(() => {
    const form=$('#chat-form'),prompt=$('#prompt'),panel=$('#chat-panel'),model=$('#model-button')||form.querySelector('.model-select');
    const cs=getComputedStyle(form),ps=getComputedStyle(prompt),r=form.getBoundingClientRect();
    const rgb=color=>{const canvas=document.createElement('canvas');canvas.width=canvas.height=1;const c=canvas.getContext('2d');c.fillStyle=color;c.fillRect(0,0,1,1);return [...c.getImageData(0,0,1,1).data].slice(0,3)};
    return {background:rgb(cs.backgroundColor),listBackground:rgb(getComputedStyle(panel).backgroundColor),placeholder:rgb(getComputedStyle(prompt,'::placeholder').color),model:rgb(getComputedStyle(model).color),text:rgb(ps.color),shadow:cs.boxShadow,outline:cs.outlineStyle,textareaOutline:ps.outlineStyle,borders:[cs.borderTopWidth,cs.borderRightWidth,cs.borderBottomWidth,cs.borderLeftWidth],radius:cs.borderRadius,focused:document.activeElement===prompt,geometry:[r.x,r.y,r.width,r.height],overflow:$('#chat-scroll').scrollWidth>$('#chat-scroll').clientWidth+1||r.left<panel.getBoundingClientRect().left||r.right>panel.getBoundingClientRect().right+1};
  })()`);
  const lum=rgb=>rgb.map(c=>c/255).map(c=>c<=.04045?c/12.92:((c+.055)/1.055)**2.4).reduce((sum,c,i)=>sum+c*[.2126,.7152,.0722][i],0);
  const contrast=(a,b)=>{const [lo,hi]=[lum(a),lum(b)].sort((a,b)=>a-b);return (hi+.05)/(lo+.05)};
  const difference=(a,b)=>Math.hypot(...a.map((v,i)=>v-b[i]));
  const previous=baseline?null:JSON.parse(fs.readFileSync(path.join(out,'baseline.json')));
  for(const width of [1480,600]) for(const theme of ['dark','light','github-dark','github-light']) {
    window.setContentSize(width,900);
    if(width<=900)await js(`$('[data-pane="chat"]').click()`);
    await js(`ImagineAppearance.update({theme:${JSON.stringify(theme)}});document.activeElement.blur();$('#prompt').value='';$('#prompt').dispatchEvent(new Event('input',{bubbles:true}))`);await delay(100);
    const idle=await inspect();
    await js(`$('#prompt').focus()`);await delay(180);const focused=await inspect();
    assert.equal(focused.focused,true);assert.deepEqual(focused.geometry,idle.geometry);assert.equal(focused.overflow,false,JSON.stringify({width,theme,idle,focused}));
    if(!baseline){
      const old=previous.checks.find(c=>c.width===width&&c.theme===theme);
      for(const m of [idle,focused]){assert.equal(m.shadow,'none');assert.equal(m.outline,'none');assert.equal(m.textareaOutline,'none');assert.ok(m.borders.every(v=>v==='0px'));assert.equal(m.radius,'16px');}
      assert.deepEqual(focused.background,idle.background);
      assert.ok(difference(idle.background,idle.listBackground)>difference(old.idle.background,old.idle.listBackground)*1.8,theme+' stronger fill');
      for(const key of ['text','placeholder','model'])assert.ok(contrast(focused[key],focused.background)>=4.5,theme+' '+key+' contrast');
    }
    checks.push({width,theme,idle,focused});
    if(width===1480){
      const r=await js(`(()=>{const r=$('#chat-panel').getBoundingClientRect();return {x:Math.round(r.x),y:Math.round(r.bottom-260),width:Math.floor(r.width),height:260}})()`);
      fs.writeFileSync(path.join(out,`${baseline?'before':'after'}-${theme}.png`),(await window.webContents.capturePage(r)).toPNG());
    }
    await js(`$('#prompt').value='雨夜的车站';$('#prompt').dispatchEvent(new Event('input',{bubbles:true}));$('#prompt').setSelectionRange(2,4)`);
    assert.equal(await js(`$('#prompt').value==='雨夜的车站'&&$('#prompt').selectionStart===2&&$('#prompt').selectionEnd===4`),true);
  }
  assert.deepEqual(errors,[]);
  fs.writeFileSync(path.join(out,baseline?'baseline.json':'visual-checks.json'),JSON.stringify({checks,rendererErrors:errors,note:'Isolated source Electron UI: four themes and two widths, focused and idle composer, color contrast and text selection; no installed-app acceptance.'},null,2)+'\n');
  console.log(JSON.stringify({scenarios:checks.length,rendererErrors:errors}));
}).catch(error=>{console.error(error.stack);exitCode=1}).finally(()=>{window?.destroy();store?.close();fs.rmSync(temp,{recursive:true,force:true});app.exit(exitCode)});

