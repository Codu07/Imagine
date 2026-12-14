'use strict';
// Run with electron scripts/smoke-book-deletion.cjs. Only the temporary library is modified.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { app, BrowserWindow, ipcMain, protocol, net } = require('electron');
const { Store } = require('../src/main/store.cjs');
const { Service } = require('../src/main/service.cjs');
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'imagine-book-deletion-'));
app.setPath('userData', path.join(temp, 'electron'));
protocol.registerSchemesAsPrivileged([{ scheme: 'imagine', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);
let window, store;
app.whenReady().then(async () => {
  store = new Store(temp);
  const first = store.state.novels[0].id;
  const current = store.createNovel({ title: '当前作品', idea: '保留这段预览' });
  const otherTitle = '另一部作品' + 'W'.repeat(70);
  const other = store.createNovel({ title: otherTitle });
  const service = new Service(store, { available: () => true });
  const handlers = {
    getState: i => service.state(i), contextUsage: () => null, selectSession: i => store.selectSession(i),
    deleteNovel: id => service.deleteNovel(id), restoreNovel: id => store.restoreNovel(id)
  };
  for (const [name, handler] of Object.entries(handlers)) ipcMain.handle('imagine:' + name, (_event, input) => {
    try { return { ok: true, value: handler(input) }; } catch (error) { return { ok: false, error: error.message }; }
  });
  protocol.handle('imagine', request => {
    const file = new URL(request.url).pathname.slice(1) || 'index.html';
    const base = file === 'provider-config.js' ? 'shared' : 'renderer';
    return net.fetch(pathToFileURL(path.join(__dirname, '../src', base, file)).href);
  });
  window = new BrowserWindow({ show: false, width: 920, height: 700, webPreferences: {
    preload: path.join(__dirname, '../src/preload/index.cjs'), sandbox: true, contextIsolation: true, backgroundThrottling: false
  } });
  const web = window.webContents, js = code => web.executeJavaScript(code);
  const until = async condition => {
    for (let i = 0; i < 120; i++) { if (await js(condition)) return; await new Promise(resolve => setTimeout(resolve, 25)); }
    throw new Error('Timed out: ' + condition);
  };
  const pointAt = async selector => {
    const point = await js(`(() => { const r = $('${selector}').getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }; })()`);
    web.sendInputEvent({ type: 'mouseMove', ...point });
    return point;
  };
  await window.loadURL('imagine://app/');
  await until('!!state');
  await js(`$('[data-book="${current}"]').click()`);
  await until(`$('#document').textContent.includes('保留这段预览')`);
  await js(`$('#prompt').value = '未发送的草稿'; $('[data-collapse="${other}"]').click()`);
  const selection = () => js(`[activeId, activeSessionId, documentId, $('#document').textContent, $('#prompt').value]`);
  const before = await selection(), remove = `[data-delete-book="${other}"]`;
  for (const theme of ['dark', 'light', 'github-dark', 'github-light']) {
    await js(`ImagineAppearance.update({ theme: '${theme}' }); void 0`);
    await pointAt('#prompt');
    await until(`$$('.book-delete').every(b => !b.offsetWidth)`);
    await pointAt(`[data-book="${other}"]`);
    await until(`$('${remove}').offsetWidth > 0`);
    assert.equal(await js(`$$('.book-delete').filter(b => b.offsetWidth).length`), 1);
    assert.equal(await js(`$('#books').scrollWidth <= $('#books').clientWidth`), true);
  }
  service.runs.set(other, { novelId: other, sessionId: store.activeSession(other) });
  await js('refresh()');
  assert.equal(await js(`$('${remove}').disabled && !$('#delete-book').disabled`), true);
  service.runs.clear(); await js('refresh()');
  await until(`$('${remove}').offsetWidth > 0`);
  const point = await pointAt(remove);
  for (const type of ['mouseDown', 'mouseUp']) web.sendInputEvent({ type, ...point, button: 'left', clickCount: 1 });
  await until(`$('#dialog').open`);
  assert.ok((await js(`$('#dialog').textContent`)).includes('《' + otherTitle + '》'));
  assert.equal(await js(`$('#dialog').scrollWidth <= $('#dialog').clientWidth`), true);
  assert.equal(await js('document.activeElement.id'), 'cancel-delete');
  await js(`$('#cancel-delete').click()`);
  assert.equal(store.publicView().trash.length, 0);
  await js(`$('${remove}').click(); $('#confirm-delete').click()`);
  await until(`!$('#dialog').open && !$('${remove}') && !$('#sidebar-trash').hidden`);
  assert.deepEqual(await selection(), before);
  await js(`$('#sidebar-trash').click()`);
  assert.equal(await js(`$('#dialog').scrollWidth <= $('#dialog').clientWidth`), true);
  await js(`$('[data-restore-book="${other}"]').click()`);
  await until(`!$('#dialog').open && activeId === '${other}' && $('#sidebar-trash').hidden`);
  for (const id of [other, first, current]) {
    assert.equal(await js('activeId'), id);
    if (id === current) assert.deepEqual(await selection(), before);
    if (id === first) await js(`$('#project-menu-trigger').click(); $('#delete-book').click()`);
    else await js(`$('.selected .book-delete').click()`);
    await js(`$('#confirm-delete').click()`);
    await until(`!$('#dialog').open && activeId !== '${id}'`);
  }
  assert.equal(await js(`!$('#empty-library').hidden && $('#book-count').textContent === '00'`), true);
  await js(`$('#empty-restore').click(); $('[data-restore-book="${current}"]').click()`);
  await until(`!$('#dialog').open && activeId === '${current}'`);
  assert.deepEqual(await selection(), before);
  await pointAt('#prompt');
  await js(`$('[data-collapse]').focus()`);
  web.debugger.attach('1.3');
  for (let i = 0; i < 2; i++) {
    for (const type of ['keyDown', 'keyUp']) await web.debugger.sendCommand('Input.dispatchKeyEvent', { type, key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
  }
  assert.equal(await js(`document.activeElement === $('.book-delete') && $('.book-delete').offsetWidth > 0`), true);
  console.log('Sidebar hover, keyboard focus, busy state, cancellation, deletion, draft preservation, empty library and restore passed.');
}).catch(error => { console.error(error); process.exitCode = 1; }).finally(() => {
  window?.destroy(); store?.close(); fs.rmSync(temp, { recursive: true, force: true }); app.exit(process.exitCode || 0);
});
