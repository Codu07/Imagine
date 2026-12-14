'use strict';
const { contextBridge, ipcRenderer } = require('electron');
const names = ['contextUsage', 'chooseDirectory', 'openProject', 'relocateProject', 'openProjectFolder', 'copyProjectPath', 'getState', 'getRunDetails', 'getDocument', 'createSession', 'selectSession', 'renameSession', 'deleteSession', 'deleteNovel', 'restoreNovel', 'createNovel', 'renameNovel', 'createChapter', 'editDocument', 'saveProvider', 'selectProvider', 'deleteProvider', 'testProvider', 'listProviderModels', 'send', 'cancel', 'exportNovel', 'exportProject', 'openDataFolder'];
const api = Object.fromEntries(names.map(name => [name, async input => {
  const result = await ipcRenderer.invoke('imagine:' + name, input);
  if (!result.ok) throw new Error(result.error);
  return result.value;
}]));
api.platform = process.platform;
api.onEvent = listener => { const fn = (_event, data) => listener(data); ipcRenderer.on('imagine:event', fn); return () => ipcRenderer.removeListener('imagine:event', fn); };
contextBridge.exposeInMainWorld('imagine', api);
