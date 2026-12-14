'use strict';
const { app, BrowserWindow, ipcMain, dialog, safeStorage, Menu, shell, protocol, net, clipboard } = require('electron');
const path = require('node:path');
const fs = require('node:fs/promises');
const { pathToFileURL } = require('node:url');
const { Store } = require('./store.cjs');
const { ProjectWatch } = require('./project-watch.cjs');
const { Service } = require('./service.cjs');
const { projectBackup } = require('./project-backup.cjs');
protocol.registerSchemesAsPrivileged([{ scheme: 'imagine', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);
if (process.env.IMAGINE_DATA_DIR && !app.isPackaged) app.setPath('userData', path.resolve(process.env.IMAGINE_DATA_DIR));
app.setName('Imagine');
let window, service, projectWatch;
if (!app.requestSingleInstanceLock()) { app.quit(); } else {
  app.on('second-instance', () => { if (window) { if (window.isMinimized()) window.restore(); window.show(); window.focus(); } });
  app.whenReady().then(async () => {
    app.setAccessibilitySupportEnabled(true);
    const rendererRoot = path.join(__dirname, '../renderer');
    const icon = path.join(rendererRoot, 'icon.png');
    if (process.platform === 'darwin' && !app.isPackaged) app.dock.setIcon(icon);
    protocol.handle('imagine', request => {
      const url = new URL(request.url); const file = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
      if (url.host !== 'app' || !['index.html', 'provider-config.js', 'app.js', 'layout.js', 'appearance.js', 'dropdown.js', 'markdown.js', 'vendor/markdown-it.min.js', 'style.css', 'icon.png'].includes(file)) return new Response('Not found', { status: 404 });
      return net.fetch(pathToFileURL(file === 'provider-config.js' ? path.join(__dirname, '../shared/provider-config.js') : path.join(rendererRoot, file)).href);
    });
    const store = new Store(app.getPath('userData'));
    process.env.PI_CODING_AGENT_DIR = path.join(app.getPath('userData'), 'pi', 'runtime');
    process.env.PI_OFFLINE = '1';
    app.on('will-quit', () => store.close());
    service = new Service(store, {
      available: () => safeStorage.isEncryptionAvailable() && (process.platform !== 'linux' || safeStorage.getSelectedStorageBackend() !== 'basic_text'),
      encrypt: key => safeStorage.encryptString(key).toString('base64'), decrypt: cipher => safeStorage.decryptString(Buffer.from(cipher, 'base64'))
    }, event => { if (window && !window.isDestroyed()) window.webContents.send('imagine:event', event); });
    await service.initialize();
    const chooseDirectory = async () => {
      const result = await dialog.showOpenDialog(window, { title: '选择作品目录', properties: ['openDirectory', 'createDirectory'] });
      return result.canceled ? null : result.filePaths[0];
    };
    const handlers = {
      chooseDirectory,
      openProject: async () => { const directory = await chooseDirectory(); if (!directory) return null; const id = store.openProject(directory); await service.initialize(); return id; },
      relocateProject: async id => {
        if (service.runs.has(id)) throw new Error('请先停止生成，再迁移作品');
        const directory = await chooseDirectory(); if (!directory) return null;
        if (service.runs.has(id)) throw new Error('请先停止生成，再迁移作品');
        return store.relocateProject(id, directory);
      },
      openProjectFolder: id => { store.getBookRevision(id); return shell.openPath(store.projects.root(id)); },
      copyProjectPath: id => { store.getBookRevision(id); clipboard.writeText(store.projects.root(id)); },
      getState: input => service.state(input),
      getRunDetails: input => store.getRunDetails(input), getDocument: input => store.getDocument(input),
      contextUsage: input => service.contextUsage(input),
      createSession: input => service.createSession(input), selectSession: input => store.selectSession(input), renameSession: input => store.renameSession(input),
      deleteSession: input => service.deleteSession(input),
      deleteNovel: id => service.deleteNovel(id), restoreNovel: id => store.restoreNovel(id),
      createNovel: input => { if (!input.directory) throw new Error('请选择作品保存位置'); return store.createNovel(input); }, renameNovel: input => store.renameNovel(input), createChapter: input => store.createChapter(input),
      editDocument: input => store.editDocument(input),
      saveProvider: input => service.saveProvider(input), selectProvider: id => store.selectProvider(id), deleteProvider: id => store.deleteProvider(id),
      testProvider: id => service.testProvider(id), listProviderModels: input => service.listProviderModels(input), send: input => service.start(input), cancel: id => service.cancel(id),
      openDataFolder: () => shell.openPath(app.getPath('userData')),
      exportProject: async id => {
        if (service.runs.has(id)) throw new Error('请先停止生成或等待完成，再备份作品');
        const book = store.getBook(id);
        const { canceled, filePath } = await dialog.showSaveDialog(window, { title: '备份完整作品', defaultPath: book.title.replace(/[\\/:*?"<>|]/g, '_') + '.imagine.zip', filters: [{ name: 'Imagine 作品包', extensions: ['zip'] }] });
        if (canceled || !filePath) return null;
        const bytes = projectBackup(service, id);
        await fs.writeFile(filePath, bytes, { mode: 0o600 });
        return filePath;
      },
      exportNovel: async id => {
        store.syncProject(id); const book = store.getBook(id);
        const { canceled, filePath } = await dialog.showSaveDialog(window, { title: '导出小说', defaultPath: book.title.replace(/[\\/:*?"<>|]/g, '_') + '.md', filters: [{ name: 'Markdown', extensions: ['md'] }] });
        if (canceled || !filePath) return null;
        await fs.writeFile(filePath, '# ' + book.title + '\n\n' + book.documents.map(d => '## ' + d.title + '\n\n' + d.content).join('\n\n'), { mode: 0o600 });
        return filePath;
      }
    };
    for (const [name, fn] of Object.entries(handlers)) ipcMain.handle('imagine:' + name, async (event, input) => {
      if (!window || event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame || !event.senderFrame.url.startsWith('imagine://app/')) return { ok: false, error: '拒绝非应用页面请求' };
      try { return { ok: true, value: await fn(input) }; } catch (e) { return { ok: false, error: e.message || '操作失败' }; }
    });
    function createWindow() {
      window = new BrowserWindow({ width: 1480, height: 960, minWidth: 920, minHeight: 680, title: 'Imagine', icon, backgroundColor: '#171a1a', titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 18, y: 17 },
        webPreferences: { preload: path.join(__dirname, '../preload/index.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true } });
      window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      window.webContents.on('will-navigate', event => event.preventDefault());
      window.webContents.session.setPermissionRequestHandler((_w, _p, callback) => callback(false));
      window.webContents.session.setPermissionCheckHandler(() => false);
      window.on('closed', () => { service.cancelAll(); window = null; });
      window.loadURL('imagine://app/');
    }
    Menu.setApplicationMenu(process.platform === 'win32' ? null : Menu.buildFromTemplate([
      { label: 'Imagine', submenu: [{ role: 'about' }, { type: 'separator' }, { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' }, { type: 'separator' }, { role: 'quit' }] },
      { label: '编辑', submenu: [{ role: 'undo' }, { role: 'redo' }, { type: 'separator' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }] },
      { label: '视图', submenu: [{ role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { role: 'togglefullscreen' }, ...(!app.isPackaged ? [{ role: 'toggleDevTools' }] : [])] },
      { label: '窗口', submenu: [{ role: 'minimize' }, { role: 'zoom' }, { role: 'front' }] }
    ]));
    createWindow();
    projectWatch = new ProjectWatch(store, event => { if (window && !window.isDestroyed()) window.webContents.send('imagine:event', event); });
    app.on('activate', () => { if (!window) createWindow(); });
  }).catch(error => { dialog.showErrorBox('Imagine 无法启动', error.message); app.quit(); });
  app.on('before-quit', () => { projectWatch?.close(); service?.cancelAll(); });
  app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
}
