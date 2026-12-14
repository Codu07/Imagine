'use strict';
// Test subprocess only. Each exit point occurs inside the real SDK/tool flow.
const { Store } = require('../src/main/store.cjs');
const { Service } = require('../src/main/service.cjs');
const [directory, point] = process.argv.slice(2);
const kill = () => {
  // Windows reports TerminateProcess as exit code 1, also used by ordinary errors.
  require('node:fs').writeSync(1, 'crash point: ' + point + '\n');
  process.kill(process.pid, 'SIGKILL');
};
(async () => {
  const store = new Store(directory), b = store.state.novels[0];
  const service = new Service(store, { available: () => true, decrypt: s => s }, () => {}, {
    generate: async () => ({ text: '', calls: [{ id: 'crash-write', name: 'write', arguments: JSON.stringify({ path: '正文/crash.md', content: '已写入' }) }], assistantMessage: { role: 'assistant', content: null, tool_calls: [{ id: 'crash-write', type: 'function', function: { name: 'write', arguments: JSON.stringify({ path: '正文/crash.md', content: '已写入' }) } }] } }),
  });
  await service.pi();
  service.emit = event => {
    if (point === 'before' && event.type === 'phase' && event.phase === '执行 write') kill();
    if (point === 'synced' && event.type === 'tool') kill();
  };
  if (point === 'disk') {
    const sync = store.syncProject.bind(store);
    store.syncProject = id => {
      if (store.projects.read(id, '正文/crash.md') !== null) kill();
      return sync(id);
    };
  }
  if (point === 'result') {
    const { SessionManager } = await import('@earendil-works/pi-coding-agent');
    const append = SessionManager.prototype.appendMessage;
    SessionManager.prototype.appendMessage = function (message) { const result = append.call(this, message); if (message.role === 'toolResult') kill(); return result; };
  }
  service.start({ novelId: b.id, sessionId: b.activeSessionId, text: '写入测试文件' });
})().catch(error => { console.error(error); process.exit(1); });
