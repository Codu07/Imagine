'use strict';
// Runs the actual mobile production bundle at phone width in isolated Electron.
// The injected test seam exists only in a temporary build, never in the APK.
const assert = require('node:assert/strict'), fs = require('node:fs'), os = require('node:os'), path = require('node:path'), http = require('node:http');
const { app, BrowserWindow } = require('electron');
const root = path.resolve(__dirname, '..'), temp = fs.mkdtempSync(path.join(os.tmpdir(),'imagine-mobile-ui-'));
app.setPath('userData',path.join(temp,'profile'));
const delay = ms=>new Promise(r=>setTimeout(r,ms));
let window,server,completed=false; const checks=[];
app.on('window-all-closed',()=>{
  if(!completed) { console.error('Mobile UI window closed before completing checks:',checks.length); app.exit(1); }
});
app.whenReady().then(async()=>{
  const { build } = await import('vite');
  await build({configFile:path.join(root,'mobile/vite.config.mjs'),logLevel:'error',build:{outDir:path.join(temp,'www')},plugins:[{
    name:'test-mobile-seam',transform(source,id){if(id===path.join(root,'src/mobile/app.js'))return source+`\nwindow.T={repo,agent,actions,navigate,render,updateConversation,onAgent,providerForm,appearance,md,loadProviders,refreshUsage,get route(){return route},get book(){return book}};`;}
  }]});
  server=http.createServer((req,res)=>{
    const file=path.join(temp,'www',new URL(req.url,'http://localhost').pathname==='/'?'index.html':new URL(req.url,'http://localhost').pathname);
    const types={'.html':'text/html','.js':'text/javascript','.css':'text/css'};
    if(!file.startsWith(path.join(temp,'www')+path.sep)||!fs.existsSync(file)){res.writeHead(404).end();return;}
    res.setHeader('Content-Type',types[path.extname(file)]||'application/octet-stream');fs.createReadStream(file).pipe(res);
  });await new Promise(r=>server.listen(0,'127.0.0.1',r));
  window=new BrowserWindow({show:false,width:390,height:844,webPreferences:{sandbox:true,contextIsolation:true,backgroundThrottling:false}});
  window.webContents.on('render-process-gone',(_event,details)=>{console.error('Mobile UI renderer exited:',details.reason);app.exit(1);});
  const errors=[];window.webContents.on('console-message',e=>{if(e.level==='error'){errors.push(e.message);console.error(e.message);}});
  const js=code=>window.webContents.executeJavaScript(code.includes("await ") ? `(async()=>{${code}})().catch(e=>{console.error(e.stack);throw e})` : code).catch(e=>{throw new Error(e.message+' in '+code.slice(0,160));});
  const until=async condition=>{for(let i=0;i<150;i++){if(await js(condition))return;await delay(20);}throw new Error('Timed out: '+condition);};
  const out=path.resolve(root,process.env.IMAGINE_MOBILE_UI_OUT || 'spec/validation/android-compact');fs.mkdirSync(out,{recursive:true});
  const screenshot=async name=>{await delay(240);fs.writeFileSync(path.join(out,name),(await window.webContents.capturePage()).toPNG());};
  await window.loadURL(`http://127.0.0.1:${server.address().port}/`);await until('!!window.T && !!document.querySelector("[data-action=new-book]")');
  await js(`window.id=await T.repo.create({title:'手机验证'});window.first=(await T.repo.get('novels',id)).activeSessionId;window.second=await T.repo.invoke(id,'createSession',{novelId:id,title:'另一个会话'});await T.navigate({page:'work',bookId:id,sessionId:first,tab:'chat'});`);
  await js(`document.querySelector('#prompt').value='第一段草稿';await T.navigate({...T.route,sessionId:second});document.querySelector('#prompt').value='第二段草稿';await T.navigate({...T.route,sessionId:first});`);
  assert.equal(await js(`document.querySelector('#prompt').value`),'第一段草稿');
  await js(`await Promise.all([T.navigate({...T.route,sessionId:second}),T.navigate({...T.route,sessionId:first})]);`);
  assert.equal(await js('T.route.sessionId===first'),true);assert.equal(await js(`document.querySelector('#prompt').value`),'第一段草稿');
  checks.push('rapid navigation and separate drafts');
  assert.equal(await js(`document.querySelector('.sessionbar')===null`),true);
  await js(`window.originalPrompt=document.querySelector('#prompt');window.queryCalls=0;window.driverQuery=T.repo.driver.query.bind(T.repo.driver);T.repo.driver.query=(...args)=>{queryCalls++;return driverQuery(...args)};T.actions['open-navigation']();window.openReads=queryCalls;`);
  assert.equal(await js('openReads'),0);assert.equal(await js(`document.querySelectorAll('.navigation-session').length`),2);
  assert.equal(await js(`document.querySelector('#app').inert && document.querySelector('#prompt')===originalPrompt`),true);
  await screenshot('android-navigation-sessions.png');
  await js(`document.querySelector('[data-action=select-session][data-id="'+second+'"]').click()`);
  await until(`T.route.sessionId===second && document.querySelector('#prompt').value==='第二段草稿'`);
  assert.equal(await js(`document.querySelector('.navigation-layer').classList.contains('is-open')`),false);
  await js(`await T.actions['select-session'](first);T.actions['open-navigation']();await T.actions.back()`);
  assert.equal(await js(`T.route.page==='work' && T.route.sessionId===first && document.querySelector('#prompt').value==='第一段草稿'`),true);
  assert.equal(await js(`document.querySelector('#app').inert`),false);
  await js(`T.repo.driver.query=driverQuery;void 0`);
  checks.push('compact header; drawer opens without reads or composer replacement; selection saves drafts and back closes before navigation');

  await js(`window.nested=await T.repo.invoke(id,'createFile',{novelId:id,path:'设定/人物/林舟.md'});window.otherDoc=await T.repo.invoke(id,'createFile',{novelId:id,path:'设定/地点/雾港.md'});await T.actions.document();T.actions['open-navigation']()`);
  assert.equal(await js(`document.querySelector('#navigation-drawer').getAttribute('aria-label')`),'文稿目录');
  assert.equal(await js(`!!document.querySelector('[data-directory="设定/人物/"] [data-id="'+nested+'"]')`),true);
  await js(`window.readerBefore=document.querySelector('#scroll');window.generatedDoc=await T.repo.invoke(id,'createFile',{novelId:id,path:'设定/人物/新人物.md'});window.reads=[];T.repo.driver.query=(q)=>{reads.push(q);return driverQuery(q)};await T.updateConversation();T.repo.driver.query=driverQuery;`);
  assert.equal(await js(`!!document.querySelector('#navigation-drawer [data-id="'+generatedDoc+'"]') && readerBefore===document.querySelector('#scroll')`),true);
  assert.equal(await js(`reads.every(q=>q.table==='documents'?q.omit.includes('content'):q.table==='sessions'&&q.omit.includes('styleGuide'))`),true);
  await screenshot('android-navigation-files.png');
  await js(`document.querySelector('[data-directory="设定/地点/"]').open=false`);
  await until(`return (await T.repo.get('ui_state','navigation:'+id))?.closedDirectories.includes('设定/地点/')`);
  await js(`T.actions['close-navigation']();T.actions['open-navigation']()`);
  assert.equal(await js(`document.querySelector('[data-directory="设定/地点/"]').open`),false);
  await js(`document.querySelector('[data-action=select-document][data-id="'+nested+'"]').click()`);
  await until(`T.route.docId===nested && document.querySelector('#work-title').textContent.includes('林舟')`);
  assert.equal(await js(`document.querySelector('.navigation-layer').classList.contains('is-open')`),false);
  await js(`await T.actions.edit();document.querySelector('#editor').value='人物设定正文';document.querySelector('#editor').dispatchEvent(new Event('input'));await T.actions['save-document']()`);
  assert.match(await js(`document.querySelector('#scroll').textContent`),/人物设定正文/);
  await js(`await T.actions.chat();await T.actions.files();await T.actions['select-document'](otherDoc)`);
  assert.equal(await js(`T.route.tab==='document' && T.route.docId===otherDoc && !T.route.selectContext`),true);
  await js(`await T.actions.document();T.actions['open-navigation']();await T.actions['select-document'](nested)`);
  assert.equal(await js(`T.route.tab`),'document');
  await js(`T.actions['work-menu']();await T.actions.settings()`);
  assert.equal(await js(`document.querySelector('#dialog').open`),false);
  await js(`await T.actions.back()`);
  assert.equal(await js(`T.route.page==='work' && T.route.tab==='document' && T.route.docId===nested`),true);
  checks.push('directory hierarchy, saved folding, nested document selection/editing; manuscript menu opens document navigation');

  window.webContents.debugger.attach('1.3');
  const drag=async(selector,dx,dy=0)=>{
    const p=await js(`(()=>{const r=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();return {x:r.x+(${JSON.stringify(selector)}==='.navigation-edge'?8:160),y:r.y+90}})()`);
    const x=Math.round(p.x),y=Math.round(p.y),send=args=>window.webContents.debugger.sendCommand('Input.dispatchMouseEvent',args);
    await send({type:'mousePressed',x,y,button:'left',buttons:1,clickCount:1});
    for(let i=1;i<=6;i++){await send({type:'mouseMoved',x:x+Math.round(dx*i/6),y:y+Math.round(dy*i/6),button:'left',buttons:1});await delay(20);}
    await send({type:'mouseReleased',x:x+dx,y:y+dy,button:'left',buttons:0,clickCount:1});await delay(240);
  };
  await drag('.navigation-edge',130);assert.equal(await js(`document.querySelector('.navigation-layer').classList.contains('is-open')`),true);
  await drag('.navigation-drawer',-120);assert.equal(await js(`document.querySelector('.navigation-layer').classList.contains('is-open')`),false);
  await drag('.navigation-edge',8,95);assert.equal(await js(`document.querySelector('.navigation-layer').classList.contains('is-open')`),false);
  await js(`T.actions['open-navigation']();document.querySelector('.navigation-scrim').click()`);
  assert.equal(await js(`document.querySelector('.navigation-layer').classList.contains('is-open')`),false);
  await js(`T.actions['open-navigation']();document.querySelector('[data-action=close-navigation]').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))`);
  assert.equal(await js(`document.activeElement.dataset.action`),'open-navigation');
  await js(`T.actions['open-navigation']();document.querySelector('#navigation-drawer [data-action=close-navigation]').focus();document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'Tab',shiftKey:true,bubbles:true,cancelable:true}))`);
  assert.equal(await js(`document.activeElement.dataset.action`),'settings');
  await js(`T.actions['close-navigation']();await T.actions.chat()`);
  checks.push('real pointer swipe open/close; vertical movement ignored; scrim/Escape dismiss and focus stays inside drawer');
  await js(`window.extra=await T.repo.invoke(id,'createSession',{novelId:id,title:'待删除的另一会话'});await T.actions['confirm-delete-session'](extra)`);
  assert.equal(await js(`T.route.sessionId===first && document.querySelector('#prompt').value==='第一段草稿'`),true);
  checks.push('background document creation refreshes only summaries; deleting another session preserves the active conversation and draft');
  await js(`window.provider={id:'p',name:'测试模型',model:'test',baseUrl:'https://example.com',protocol:'openai',maxTokens:1024,contextTokens:512000};await T.repo.set('providers','p',provider);await T.loadProviders();window.answer='测试回复 **完整**'+('\\n\\n'+'用于验证滚动位置的段落。').repeat(40);T.agent.generate=async()=>({text:answer,reasoning:'展开才读取',calls:[],assistantMessage:{role:'assistant',content:answer}});await T.agent.start({novelId:id,sessionId:first,text:'测试提问'},provider);await T.agent.active.promise;await T.updateConversation();`);
  await until(`document.querySelector('#message-list').textContent.includes('测试回复')`);
  await js(`window.original=document.querySelector('[data-message-id]');window.renders=0;window.renderMarkdown=T.md.render.bind(T.md);T.md.render=(...a)=>{renders++;return renderMarkdown(...a)};await T.updateConversation();await T.updateConversation();`);
  assert.equal(await js(`original===document.querySelector('[data-message-id]')`),true);assert.equal(await js('renders'),0);
  await js(`window.promptBefore=document.querySelector('#prompt');window.scrollBefore=document.querySelector('#scroll');scrollBefore.scrollTop=80;T.actions['open-navigation']();window.drawerBefore=document.querySelector('.navigation-session');await T.updateConversation();await T.updateConversation()`);
  assert.equal(await js(`document.querySelector('#scroll').scrollTop`),80);
  assert.equal(await js(`original===document.querySelector('[data-message-id]') && promptBefore===document.querySelector('#prompt') && scrollBefore===document.querySelector('#scroll') && drawerBefore===document.querySelector('.navigation-session')`),true);
  await js(`await T.repo.invoke(id,'renameSession',{novelId:id,sessionId:first,title:'侧栏中的新标题'});await T.updateConversation()`);
  assert.equal(await js(`document.querySelector('#work-title').textContent==='侧栏中的新标题' && document.querySelector('.navigation-session.selected').textContent.includes('侧栏中的新标题')`),true);
  await js(`T.actions['close-navigation']()`);
  checks.push('background refresh retains message/composer/drawer DOM; session title updates in header and drawer');
  await js(`window.legacy=(await T.repo.driver.query({table:'runs',owner:id}))[0];delete legacy.value.detailVersion;await T.repo.driver.commit({ops:[{...legacy,table:'runs'}]});await T.updateConversation();`);
  await js(`document.querySelector('[data-action=load-activity]').click()`);await until(`document.querySelector('#message-list').textContent.includes('展开才读取')`);
  await js(`await T.updateConversation()`);assert.match(await js(`document.querySelector('#message-list').textContent`),/展开才读取/);
  checks.push('unchanged messages preserve DOM and skip Markdown; run details remain available');
  await js(`document.querySelector('[data-action=edit-message]').click()`);await until(`document.querySelector('#prompt').value==='测试提问'`);
  assert.equal(await js(`document.querySelector('#edit-banner').hidden`),false);await js(`await T.actions['cancel-edit']()`);
  checks.push('edit resend composer and cancel');
  await js(`window.counts=0;window.usage=T.agent.contextUsage.bind(T.agent);T.agent.contextUsage=async(...args)=>{counts++;return usage(...args)};document.querySelector('#prompt').dispatchEvent(new CompositionEvent('compositionstart'));for(let i=0;i<30;i++)document.querySelector('#prompt').dispatchEvent(new Event('input'));`);
  await delay(350);assert.equal(await js('counts'),0);
  await js(`document.querySelector('#prompt').value='中文输入完成';document.querySelector('#prompt').dispatchEvent(new CompositionEvent('compositionend'))`);await delay(400);assert.equal(await js('counts'),1);
  assert.match(await js(`document.querySelector('#context-usage').getAttribute('aria-label')`),/上下文/);
  checks.push('composition pauses statistics; input burst coalesces to one request');
  await js(`window.beforeStream=renders;T.agent.active={novelId:id,sessionId:first,id:'stream',phase:'模型生成',text:'',reasoning:''};for(let i=0;i<280;i++){T.agent.active.text+='字';T.onAgent({type:'delta',novelId:id})}`);
  await delay(100);assert.equal(await js('renders-beforeStream'),1);assert.equal(await js(`document.querySelector('#live .bubble').textContent.trim().length`),280);
  await js(`T.agent.active=null;await T.updateConversation()`);checks.push('280 streaming events coalesce into one Markdown render with complete output');
  await js(`T.actions['open-navigation']();document.querySelector('#navigation-drawer [data-action=new-session]').click()`);await until(`T.route.sessionId!==first && document.activeElement===document.querySelector('#prompt')`);assert.match(await js(`document.querySelector('#work-title').textContent`),/新会话/);
  await js(`window.toDelete=T.route.sessionId;await T.actions['confirm-delete-session'](toDelete)`);assert.equal(await js(`T.book.sessions.some(s=>s.id===toDelete)`),false);
  checks.push('immediate new session, focus, and session deletion');
  await js(`await T.actions['style-guide']()`);assert.equal(await js(`document.querySelector('#editor')!==null`),true);
  await js(`document.querySelector('#editor').value='短句叙述';document.querySelector('#editor').dispatchEvent(new Event('input'));await T.actions['save-document']()`);
  assert.match(await js(`document.querySelector('#scroll').textContent`),/短句叙述/);checks.push('style.md creation, editing, explicit save and preview');
  await js(`await T.navigate({page:'settings'});document.querySelector('#theme').value='light';document.querySelector('#theme').dispatchEvent(new Event('change'));`);
  assert.equal(await js('document.documentElement.dataset.theme'),'light');assert.equal(await js(`document.querySelector('[data-size]')`),null);assert.equal(await js('getComputedStyle(document.documentElement).fontSize'),'14px');
  await js(`T.providerForm();document.querySelector('[data-preset=Kimi]').click();document.querySelector('[name=model]').value='kimi-k3';document.querySelector('[name=model]').dispatchEvent(new Event('input'));`);
  assert.equal(await js(`document.querySelector('#effort-field').hidden`),false);assert.equal(await js(`document.querySelector('[name=thinkingEnabled]').checked`),true);
  assert.equal(await js(`document.querySelector('[data-preset=Kimi]').getAttribute('aria-pressed')`),'true');
  await js(`document.querySelector('[name=limitMode]').value='auto';document.querySelector('[name=limitMode]').dispatchEvent(new Event('input'))`);
  assert.equal(await js(`document.querySelector('[name=maxTokens]').value`),'1048576');
  assert.equal(await js(`document.documentElement.scrollWidth<=window.innerWidth`),true);
  checks.push('theme persistence without font controls; provider presets, budgets and reasoning capabilities fit phone width');
  await js(`document.querySelector('#dialog').close()`);
  await delay(250);
  await screenshot('android-navigation-settings.png');
  await js(`await T.navigate({page:'work',bookId:id,sessionId:first,tab:'document',docId:nested});T.actions['open-navigation']()`);
  window.setSize(320,720);
  await js(`T.appearance.update({theme:'light'})`);await delay(250);
  assert.equal(await js(`document.documentElement.scrollWidth<=window.innerWidth && document.querySelector('.navigation-list').scrollWidth<=document.querySelector('.navigation-list').clientWidth`),true);
  assert.equal(await js(`document.querySelector('.navigation-drawer').getBoundingClientRect().width<window.innerWidth`),true);
  await screenshot('android-navigation-narrow.png');
  await js(`T.actions['close-navigation']()`);
  assert.equal(await js(`document.querySelector('.topbar').scrollWidth<=window.innerWidth`),true);
  await screenshot('android-navigation-document.png');
  await new Promise(resolve=>{window.webContents.once('did-finish-load',resolve);window.reload()});await until('!!window.T && !!document.querySelector("#work-title")');
  await js(`T.actions['open-navigation']()`);
  assert.equal(await js(`document.querySelector('[data-directory="设定/地点/"]').open`),false);
  checks.push('320px, light theme and fixed typography fit; route and directory folding restore after reload');
  await js(`window.id=T.route.bookId;window.first=T.book.sessions.find(s=>s.title==='侧栏中的新标题').id;window.provider=await T.repo.get('providers','p');T.actions['close-navigation']();await T.navigate({page:'work',bookId:id,sessionId:first,tab:'chat'});window.piRound=0;T.agent.generate=async()=>{const calls=++piRound===1?[{id:'pi-ui-write',name:'write',arguments:JSON.stringify({path:'正文/手机测试.md',content:'林舟来到海边。\\n\\n手机预览正文。'})}]:[];return {text:calls.length?'正在写入文稿':'文稿已经保存',reasoning:'核对人物动机与场景',calls,usage:{prompt_tokens:500,completion_tokens:60},assistantMessage:{role:'assistant',content:'',...(calls.length?{tool_calls:calls.map(c=>({id:c.id,type:'function',function:{name:c.name,arguments:c.arguments}}))}:{})}}};await T.agent.start({novelId:id,sessionId:first,text:'请保存一段正文'},provider);await T.agent.active.promise;await T.updateConversation();window.piRun=(await T.repo.driver.query({table:'runs',owner:id,sessionId:first})).at(-1).value;await T.actions['load-activity'](piRun.id);`);
  await until(`!!document.querySelector('[data-action=preview-document]')`);
  assert.match(await js(`document.querySelector('#message-list').textContent`),/write.*正文\/手机测试.md.*已完成/s);
  await js(`window.previewPrompt=document.querySelector('#prompt');window.previewScroll=document.querySelector('#scroll');previewPrompt.value='预览时仍保留的草稿';document.querySelector('[data-action=preview-document]').click()`);
  await until(`document.querySelector('#dialog').open && document.querySelector('.document-preview')`);
  assert.match(await js(`document.querySelector('.document-preview').textContent`),/林舟来到海边/);
  assert.equal(await js(`document.querySelector('#prompt')===previewPrompt && previewPrompt.value==='预览时仍保留的草稿' && document.querySelector('#scroll')===previewScroll`),true);
  assert.equal(await js(`document.querySelector('#dialog').scrollWidth<=window.innerWidth`),true);
  await screenshot('android-pi-tool-preview.png');
  await js(`document.querySelector('#dialog').close();document.querySelector('[data-message-id="'+piRun.messageId+'"]').scrollIntoView({block:'start'});await T.refreshUsage();`);
  await js(`T.actions.usage()`);
  assert.match(await js(`document.querySelector('.usage-details').textContent`),/累计 tokens1,120/);
  await js(`T.actions.close()`);
  assert.equal(await js(`document.querySelector('.topbar').getBoundingClientRect().top`),0);
  assert.equal(await js(`document.querySelector('.compose').getBoundingClientRect().bottom`),await js('innerHeight'));
  await screenshot('android-pi-chat.png');
  checks.push('actual bundled Pi Agent executes write; ordered reasoning/tools and manuscript preview retain composer/scroll; usage totals render');
  await js(`window.archived=await T.repo.invoke(id,'createSession',{novelId:id,title:'旧对话'});await T.repo.mutate(id,s=>{const meta=s.state.novels[0].sessions.find(s=>s.id===archived);meta.engine='legacy';meta.readOnly=true;meta.archivedAt='2026-10-12';},undefined,{fields:['sessions']});await T.navigate({page:'work',bookId:id,sessionId:archived,tab:'chat'});`);
  assert.equal(await js(`document.querySelector('.compose').hidden && !!document.querySelector('.archived-notice') && !document.querySelector('[data-action=edit-message]')`),true);
  await js(`T.actions['session-menu'](archived)`);
  assert.equal(await js(`!!document.querySelector('#dialog [data-action=rename-session]')`),false);
  await js(`document.querySelector('#dialog').close();document.querySelector('.archived-notice [data-action=new-session]').click()`);
  await until(`T.route.sessionId!==archived && document.querySelector('.compose') && !document.querySelector('.compose').hidden`);
  checks.push('legacy chat read-only UI, hidden retry/rename/edit actions and one-tap new Pi conversation');

  // Reviewable, realistic fixtures exercise the layout through real app actions.
  window.setSize(390,844);
  await js(`window.designBook=await T.repo.create({title:'雾港来信',idea:'一封迟到十年的信，带她回到海边的旧城。'});window.designSession=(await T.repo.get('novels',designBook)).activeSessionId;await T.repo.invoke(designBook,'renameSession',{novelId:designBook,sessionId:designSession,title:'第二章 · 灯塔里的访客'});await T.repo.set('providers','p',{...provider,name:'DeepSeek V4.1 Flash'});await T.loadProviders();await T.navigate({page:'work',bookId:designBook,sessionId:designSession,tab:'chat'});T.agent.generate=async()=>({text:'可以从一个具体的动作开始，让悬念藏在细节里。\\n\\n### 第二章 · 灯塔里的访客\\n\\n林舟推开灯塔的门，海风先一步挤了进去。楼梯上有一串湿脚印，停在第二层，再往上却干干净净。\\n\\n她收起伞，听见楼上传来翻纸的声音。\\n\\n“信是你寄的？”她问。\\n\\n没人回答。桌上放着两杯茶，其中一杯还冒着热气。\\n\\n这一段可以接着展开：\\n\\n- **人物动机**：她想确认父亲是否还活着。\\n- **悬念线索**：第二杯茶是谁准备的？\\n- **场景节奏**：先写她看到的，再让陌生人开口。',reasoning:'从海边旧城和来信出发，保持克制的叙述。',calls:[],usage:{prompt_tokens:1200,completion_tokens:280},assistantMessage:{role:'assistant',content:''}});await T.agent.start({novelId:designBook,sessionId:designSession,text:'帮我写第二章的开场。林舟来到灯塔，发现有人在等她。'},provider);await T.agent.active.promise;await T.updateConversation();document.querySelector('#prompt').value='让陌生人的身份再晚一点揭晓';document.querySelector('#prompt').dispatchEvent(new Event('input'));await T.refreshUsage();document.querySelector('#scroll').scrollTop=0;document.querySelector('#toast').classList.remove('visible');`);
  const metrics = [];
  for (const width of [390,320]) {
    window.setSize(width,844); await delay(100);
    const metric = await js(`(()=>{const rect=s=>document.querySelector(s).getBoundingClientRect(),send=document.querySelector('#send'),style=getComputedStyle(send);return {width:innerWidth,height:innerHeight,header:rect('.topbar').height,composer:rect('.compose').height,conversation:rect('#scroll').height,composerBottomGap:rect('.compose').bottom-rect('.composer-box').bottom,sendCircle:rect('#send').width-parseFloat(style.borderLeftWidth)-parseFloat(style.borderRightWidth),sendIcon:rect('#send .icon').width,overflow:document.documentElement.scrollWidth>innerWidth,controls:[...document.querySelectorAll('.topbar button,.compose-tools button')].filter(b=>!b.hidden).map(b=>({action:b.dataset.action,width:b.getBoundingClientRect().width,height:b.getBoundingClientRect().height}))}})()`);
    metrics.push(metric);
    assert.ok(!metric.overflow);assert.ok(metric.header<=64);assert.ok(metric.composer<=124);assert.ok(metric.conversation/metric.height>.7);
    assert.ok(metric.controls.every(c=>c.width>=44&&c.height>=44),JSON.stringify(metric));
    assert.equal(metric.composerBottomGap,16);assert.equal(metric.sendCircle,36);assert.equal(metric.sendIcon,18);
    assert.ok(await js(`document.querySelector('[data-action=load-activity]').getBoundingClientRect().height<=44`));
    const controls=await js(`(()=>{const box=document.querySelector('.composer-box').getBoundingClientRect(),text=document.querySelector('#model-label .compose-choice-label'),range=document.createRange();range.selectNodeContents(text);return {bottomGap:box.bottom-range.getBoundingClientRect().bottom,chevrons:[...document.querySelectorAll('.compose-choice')].map(row=>{const icon=row.lastElementChild,r=row.getBoundingClientRect(),c=icon.getBoundingClientRect();return {tag:icon.tagName.toLowerCase(),offset:Math.abs((r.top+r.bottom-c.top-c.bottom)/2)}})}})()`);
    assert.ok(controls.bottomGap<=12,JSON.stringify(controls));
    assert.equal(controls.chevrons.length,1);assert.ok(controls.chevrons.every(c=>c.tag==='svg'&&c.offset<.5));
    assert.equal(await js(`document.querySelector('.compose [data-action=context]')`),null);
    metric.composerControls=controls;
    await screenshot(`compact-chat-${width}.png`);
  }
  window.setSize(390,844);
  await js(`T.actions.usage()`);assert.match(await js(`document.querySelector('#dialog').textContent`),/输入估算.*输出预算.*累计 tokens/s);
  await screenshot('compact-usage.png');await js(`T.actions.close();T.actions['choose-provider']()`);
  assert.equal(await js(`!document.querySelector('#dialog').open && !document.querySelector('#model-menu').hidden`),true);await js(`T.actions.close()`);
  await js(`T.appearance.update({theme:'dark'})`);await screenshot('compact-chat-dark.png');await js(`T.appearance.update({theme:'light'});window.draftNode=document.querySelector('#prompt');draftNode.value='第一行\\n第二行\\n第三行\\n第四行\\n第五行\\n第六行';draftNode.dispatchEvent(new Event('input'));`);
  assert.ok(await js(`document.querySelector('#prompt').getBoundingClientRect().height<=120`));
  await js(`document.querySelector('#scroll').scrollTop=0;T.agent.active={novelId:designBook,sessionId:designSession,id:'layout-stream',phase:'正在生成',text:'她没有去碰那杯茶。',reasoning:'检查场景衔接'};await T.updateConversation();`);
  assert.equal(await js(`document.querySelector('#send').hidden && !document.querySelector('#stop').hidden`),true);
  assert.equal(await js(`document.querySelector('#prompt')===draftNode`),true);
  assert.equal(await js(`(()=>{const jump=document.querySelector('.new-content'),compose=document.querySelector('.compose');return !jump || jump.getBoundingClientRect().bottom<=compose.getBoundingClientRect().top})()`),true);
  await screenshot('compact-generating.png');
  window.setSize(390,480);await delay(100);
  assert.equal(await js(`document.querySelector('.compose').getBoundingClientRect().bottom<=innerHeight && document.querySelector('#scroll').clientHeight>=180`),true);
  await screenshot('compact-short-viewport.png');
  await js(`T.agent.active=null;await T.updateConversation();document.querySelector('#prompt').value='';document.querySelector('#prompt').dispatchEvent(new Event('input'));`);
  window.setSize(390,844);
  await js(`await T.actions['new-session']();document.activeElement.blur();`);await screenshot('compact-empty-chat.png');
  // Text inputs match :focus-visible after touch too. Keep the composer neutral
  // while typing, without changing its size or removing button outlines.
  await window.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled',{enabled:true});
  const focusMetrics=[];
  for(const theme of ['light','dark']) {
    for(const width of [390,320]) {
      window.setSize(width,480);await delay(100);
      await js(`T.appearance.update({theme:'${theme}'});document.activeElement.blur();`);
      const before=await js(`(()=>{const box=document.querySelector('.composer-box');return {height:box.getBoundingClientRect().height,border:getComputedStyle(box).borderColor}})()`);
      await js(`document.querySelector('#prompt').focus({preventScroll:true})`);
      const focused=await js(`(()=>{const prompt=document.querySelector('#prompt'),box=document.querySelector('.composer-box');return {visible:prompt.matches(':focus-visible'),outline:getComputedStyle(prompt).outlineStyle,shadow:getComputedStyle(box).boxShadow,height:box.getBoundingClientRect().height,border:getComputedStyle(box).borderColor,bottom:box.getBoundingClientRect().bottom,viewport:innerHeight}})()`);
      assert.equal(focused.visible,true);
      assert.equal(focused.outline,'none');
      assert.equal(focused.border,before.border);
      assert.equal(focused.shadow,'none');
      assert.equal(focused.height,before.height);
      assert.ok(focused.viewport-focused.bottom>=16);
      await screenshot(`composer-focus-${theme}-${width}.png`);
      const clip=await js(`(()=>{const r=document.querySelector('.compose').getBoundingClientRect(),y=Math.floor(r.top)-8;return {x:0,y,width:innerWidth,height:innerHeight-y}})()`);
      fs.writeFileSync(path.join(out,`composer-focus-${theme}-${width}-detail.png`),(await window.webContents.capturePage(clip)).toPNG());
      await js(`document.querySelector('#prompt').blur()`);
      assert.equal(await js(`getComputedStyle(document.querySelector('.composer-box')).borderColor`),before.border);
      await js(`document.querySelector('#model-label').focus({preventScroll:true})`);
      assert.equal(await js(`getComputedStyle(document.querySelector('#model-label')).outlineStyle`),'solid');
      await js(`document.activeElement.blur()`);
      focusMetrics.push({theme,width,before,focused});
    }
  }
  fs.writeFileSync(path.join(out,'composer-focus-metrics.json'),JSON.stringify(focusMetrics,null,2)+'\n');
  checks.push('focused composer in light/dark themes at 320/390px: no inner outline or outer highlight/shadow, stable border and size, button focus remains visible');
  await window.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled',{enabled:false});
  window.setSize(390,844);await js(`T.appearance.update({theme:'light'})`);
  const headerMetrics=[];
  const tabBounds=()=>js(`(()=>{const tabs=document.querySelector('.tabs'),r=tabs.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height,radius:getComputedStyle(tabs).borderRadius}})()`);
  await window.webContents.debugger.sendCommand('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:1});
  const touchButton=async(selector,name,region='.topbar')=>{
    const before=await js(`(()=>{const node=document.querySelector('${selector}'),r=node.getBoundingClientRect();window.tabTouchStarted=false;node.addEventListener('touchstart',()=>{window.tabTouchStarted=true},{once:true,passive:true});return {x:r.x+r.width/2,y:r.y+r.height/2,background:getComputedStyle(node).backgroundColor}})()`);
    let pressed;
    await window.webContents.debugger.sendCommand('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:before.x,y:before.y,radiusX:5,radiusY:5,force:1}]});
    try {
      await delay(80);
      pressed=await js(`(()=>{const node=document.querySelector('${selector}'),style=getComputedStyle(node);return {touchStarted:window.tabTouchStarted,background:style.backgroundColor,tapHighlight:style.webkitTapHighlightColor}})()`);
      const clip=await js(`(()=>{const r=document.querySelector('${region}').getBoundingClientRect(),y=Math.max(0,Math.floor(r.top));return {x:0,y,width:innerWidth,height:Math.min(innerHeight-y,Math.ceil(r.bottom)-y)}})()`);
      fs.writeFileSync(path.join(out,name),(await window.webContents.capturePage(clip)).toPNG());
    } finally {
      await window.webContents.debugger.sendCommand('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
    }
    assert.equal(pressed.touchStarted,true);
    assert.equal(pressed.background,before.background);
    assert.equal(pressed.tapHighlight,'rgba(0, 0, 0, 0)',JSON.stringify(pressed));
    return pressed;
  };
  for(const theme of ['light','dark']) {
    await js(`T.appearance.update({theme:'${theme}'})`);
    for(const width of [390,320]) {
      window.setSize(width,844);await delay(100);
      await js(`await T.actions.chat();document.activeElement.blur();`);
      const chat=await tabBounds();
      assert.equal(chat.radius,await js(`getComputedStyle(document.querySelector('.composer-box')).borderRadius`));
      assert.equal(chat.radius,'22px');
      await screenshot(`header-chat-${theme}-${width}.png`);
      const documentPress=await touchButton('.tabs [data-action=document]',`header-document-pressed-${theme}-${width}.png`);
      await until(`T.route.tab==='document' && !!document.querySelector('.document')`);
      const manuscript=await tabBounds();
      assert.deepEqual(manuscript,chat);
      assert.equal(await js(`(()=>{const edit=document.querySelector('.topbar [data-action=edit]'),tabs=document.querySelector('.tabs'),more=document.querySelector('.topbar [data-action=work-menu]'),r=edit.getBoundingClientRect();return r.right<=tabs.getBoundingClientRect().left && tabs.getBoundingClientRect().right<=more.getBoundingClientRect().left && r.width>=44 && r.height>=44 && document.querySelector('.topbar').scrollWidth<=innerWidth})()`),true);
      await screenshot(`header-document-${theme}-${width}.png`);
      await js(`document.querySelector('.topbar [data-action=edit]').click()`);
      await until(`T.route.page==='edit' && !!document.querySelector('#editor')`);
      await js(`await T.actions.back()`);
      assert.deepEqual(await tabBounds(),chat);
      const chatPress=await touchButton('.tabs [data-action=chat]',`header-chat-pressed-${theme}-${width}.png`);
      await until(`T.route.tab==='chat' && !!document.querySelector('#prompt')`);
      assert.deepEqual(await tabBounds(),chat);
      headerMetrics.push({theme,width,chat,manuscript,documentPress,chatPress});
    }
  }
  fs.writeFileSync(path.join(out,'header-metrics.json'),JSON.stringify(headerMetrics,null,2)+'\n');
  const composerTouchMetrics=[];
  for(const theme of ['light','dark']) {
    await js(`T.appearance.update({theme:'${theme}'})`);
    for(const width of [390,320]) {
      window.setSize(width,844);await delay(100);
      await js(`document.querySelector('#prompt').value='输入区触摸检查';document.querySelector('#prompt').dispatchEvent(new Event('input'));document.activeElement.blur();window.modelDraftNode=document.querySelector('#prompt');modelDraftNode.setSelectionRange(2,5);window.modelScrollNode=document.querySelector('#scroll');`);
      console.log('Checking composer touch:',theme,width);
      const modelPress=await touchButton('#model-label',`composer-model-pressed-${theme}-${width}.png`,'.compose');
      await until(`!document.querySelector('#model-menu').hidden && !!document.querySelector('#model-menu [data-action=select-provider]')`);
      assert.equal(await js(`document.querySelector('#dialog').open`),false);
      const optionPress=await touchButton('#model-menu [data-action=select-provider]',`model-option-pressed-${theme}-${width}.png`,'#model-menu');
      await until(`document.querySelector('#model-menu').hidden`);
      assert.equal(await js(`document.querySelector('#prompt').value`),'输入区触摸检查');
      assert.equal(await js(`document.querySelector('#prompt')===modelDraftNode && document.querySelector('#scroll')===modelScrollNode && modelDraftNode.selectionStart===2 && modelDraftNode.selectionEnd===5`),true);
      const sendPress=await touchButton('#send',`composer-send-pressed-${theme}-${width}.png`,'.compose');
      // Browser preview exercises the real send handler up to its native guard;
      // this test never calls a provider or uses the connected phone's data.
      await until(`document.querySelector('#toast').textContent.includes('请在原生 App 中调用模型')`);
      assert.equal(await js(`document.querySelector('#prompt').value`),'输入区触摸检查');
      await js(`document.querySelector('#toast').textContent='';document.querySelector('#toast').classList.remove('visible');`);
      composerTouchMetrics.push({theme,width,modelPress,optionPress,sendPress});
    }
  }
  fs.writeFileSync(path.join(out,'composer-touch-metrics.json'),JSON.stringify(composerTouchMetrics,null,2)+'\n');
  checks.push('composer has no reference picker; model button/menu choice and send receive touch without highlight in light/dark at 320/390px; model selection and browser send guard preserve draft');
  await window.webContents.debugger.sendCommand('Emulation.setTouchEmulationEnabled',{enabled:false});
  checks.push('rounded workspace tabs match composer; chat/document bounds unchanged at 320/390px in light/dark; touch press has no temporary highlight; edit is left of tabs, opens editor, and returns without tab movement');
  await js(`window.originalProviders=(await T.repo.driver.query({table:'providers'})).map(r=>r.value);window.originalProviderChoice=await T.repo.get('ui_state','selectedProvider');for(let i=1;i<=12;i++)await T.repo.set('providers','menu-'+i,{...provider,id:'menu-'+i,name:'备用写作模型 '+i+' · 这是一个很长的模型名称',model:'example-long-model-name-'+i});await T.loadProviders();`);
  const menuMetrics=[];
  for(const theme of ['light','dark']) {
    await js(`T.appearance.update({theme:'${theme}'})`);
    for(const width of [390,320]) {
      window.setSize(width,844);await delay(100);
      await js(`T.actions['choose-provider']()`);
      assert.equal(await js(`document.querySelectorAll('#model-menu [aria-checked=true]').length`),1);
      assert.equal(await js(`(()=>{const selected=document.querySelector('#model-menu [aria-checked=true]').getBoundingClientRect(),list=document.querySelector('.model-menu-options').getBoundingClientRect();return selected.top>=list.top && selected.bottom<=list.bottom})()`),true);
      for(const height of [844,480]) {
        window.setSize(width,height);await delay(100);
        const metric=await js(`(()=>{const menu=document.querySelector('#model-menu'),r=menu.getBoundingClientRect(),frame=document.querySelector('.composer-box').getBoundingClientRect(),list=document.querySelector('.model-menu-options');return {theme:'${theme}',width:innerWidth,height:innerHeight,top:r.top,bottom:r.bottom,left:r.left,right:r.right,headerBottom:document.querySelector('.topbar').getBoundingClientRect().bottom,composerTop:frame.top,scrollable:list.scrollHeight>list.clientHeight,modal:document.querySelector('#dialog').open,expanded:document.querySelector('#model-label').getAttribute('aria-expanded')}})()`);
        assert.ok(metric.top>=metric.headerBottom-1 && metric.bottom<=metric.composerTop-7 && metric.left>=0 && metric.right<=width,JSON.stringify(metric));
        assert.equal(metric.scrollable,true);assert.equal(metric.modal,false);assert.equal(metric.expanded,'true');
        menuMetrics.push(metric);await screenshot(`inline-model-menu-${theme}-${width}-${height}.png`);
      }
      await js(`document.querySelector('#scroll').click()`);
      assert.equal(await js(`document.querySelector('#model-menu').hidden && document.querySelector('#model-label').getAttribute('aria-expanded')==='false'`),true);
    }
  }
  await js(`T.actions['choose-provider']();await T.actions.back()`);
  assert.equal(await js(`T.route.page==='work' && T.route.tab==='chat' && document.querySelector('#model-menu').hidden`),true);
  await window.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled',{enabled:true});
  await js(`document.querySelector('#model-label').focus();document.querySelector('#model-label').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true}));`);
  assert.equal(await js(`document.querySelector('#model-menu').contains(document.activeElement)`),true);
  await js(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'End',bubbles:true}))`);
  assert.equal(await js(`document.activeElement.dataset.action`),'settings');
  await js(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))`);
  assert.equal(await js(`document.querySelector('#model-menu').hidden && document.activeElement.id==='model-label'`),true);
  await window.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled',{enabled:false});
  await js(`T.actions['choose-provider']();document.querySelector('#model-menu [data-id="menu-2"]').click()`);
  await until(`document.querySelector('#model-menu').hidden && document.querySelector('#model-label').textContent.includes('备用写作模型 2')`);
  await js(`T.actions['choose-provider']()`);
  assert.equal(await js(`document.querySelector('#model-menu [aria-checked=true]').dataset.id`),'menu-2');
  await js(`document.querySelector('#model-menu [data-action=settings]').click()`);
  await until(`T.route.page==='settings' && !!document.querySelector('#theme')`);
  await js(`await T.actions.back();for(const p of (await T.repo.driver.query({table:'providers'})))await T.repo.remove('providers',p.id);await T.loadProviders();await T.render();T.actions['choose-provider']();`);
  assert.match(await js(`document.querySelector('#model-menu').textContent`),/还没有配置模型.*添加模型/s);
  await screenshot('inline-model-menu-empty.png');
  await js(`T.actions.close();for(const p of originalProviders)await T.repo.set('providers',p.id,p);if(originalProviderChoice)await T.repo.set('ui_state','selectedProvider',originalProviderChoice);else await T.repo.remove('ui_state','selectedProvider');await T.loadProviders();await T.render();T.agent.active={novelId:T.route.bookId,sessionId:T.route.sessionId};T.actions['choose-provider']();`);
  assert.equal(await js(`document.querySelector('#model-menu').hidden`),true);
  await js(`T.agent.active=null;document.querySelector('#toast').textContent='';document.querySelector('#toast').classList.remove('visible');`);
  fs.writeFileSync(path.join(out,'model-menu-metrics.json'),JSON.stringify(menuMetrics,null,2)+'\n');
  checks.push('inline model menu: selected marker, long scrollable list, viewport resize, outside/back/Escape dismiss, keyboard navigation, actual selection, settings and empty states; generation blocks switching');
  window.setSize(390,844);await js(`T.appearance.update({theme:'light'})`);
  for(const [title,idea] of [['长夜微光','都市悬疑 · 一个失踪者留下的录音'],['山海之间','旅行、重逢，和未说完的话'],['一百种告别','短篇故事集'],['夏日回声','关于成长与友谊的故事'],['这是一部名称很长很长用于验证手机作品列表换行与溢出的小说','副标题也应该安静地省略，不把列表撑高']]) await js(`await T.repo.create(${JSON.stringify({title,idea})})`);
  await js(`await T.actions.library()`);
  assert.ok(await js(`document.querySelectorAll('.book').length>=6 && [...document.querySelectorAll('.book')].every(b=>b.getBoundingClientRect().height<=80)`));
  await screenshot('compact-library.png');
  await js(`T.actions['book-menu'](designBook)`);assert.match(await js(`document.querySelector('#dialog').textContent`),/重命名.*移入回收站/s);await js(`T.actions.close();await T.actions['open-book'](designBook);await T.actions.document();T.actions['open-navigation']()`);
  await screenshot('compact-files.png');await js(`T.actions['close-navigation']();await T.actions.settings();document.querySelector('#toast').classList.remove('visible');`);await screenshot('compact-settings.png');
  fs.writeFileSync(path.join(out,'layout-metrics.json'),JSON.stringify(metrics,null,2)+'\n');
  checks.push('compact 320/390px chat: header <=64px, composer <=124px, >70% reading area; 44px targets, usage/model, dark theme, long names, growing draft, stop state and short viewport');

  assert.deepEqual(errors,[]);
  fs.writeFileSync(path.join(out,'android-navigation-ui.json'),JSON.stringify({date:'2026-10-12',runtime:process.versions.electron,viewports:[{width:390,height:844},{width:320,height:720}],checks,streamEvents:280,streamRenders:1,nativeDevice:false},null,2)+'\n');
  console.log(JSON.stringify({checks,passed:true},null,2));
  completed=true;
}).catch(e=>{console.error(e);process.exitCode=1;}).finally(async()=>{window?.destroy();server?.close();app.exit(process.exitCode||0);});
