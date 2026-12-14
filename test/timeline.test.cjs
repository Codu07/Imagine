const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(require.resolve('../src/renderer/app.js'), 'utf8');
const functions = source.slice(source.indexOf('function activityIcon('), source.indexOf('function renderMessages('));
function render(partial = false, expanded = true) {
  const messages = [{ id: 'u', role: 'user', text: 'USER', timestamp: '2026-09-24T00:00:00Z' }, { id: 'a', role: 'assistant', text: 'FINAL', agentMessageId: 'u', timestamp: '2026-09-24T00:00:01Z' }];
  const b = { history: [], agentRuns: [{ messageId: 'u', steps: [{ reasoning: 'THOUGHT1', text: 'PLAN', calls: [{ id: 'c', name: 'List', arguments: '{}' }] }, { reasoning: 'THOUGHT2', text: 'FINAL', calls: [] }], receipts: { c: { success: true } }, interruptedThinking: partial ? [{ text: 'PARTIAL', beforeStep: 1 }] : [] }] };
  const ctx = vm.createContext({ activeId: 'b', activeSessionId: 's', messageEdits: new Map(), expandedActivity: new Set(expanded ? ['b:u:thought:0', 'b:u:tool:c', 'b:u:thought:1', 'b:u:interrupted:0'] : []), collapsedActivityGroups: new Set(), detailFailures: new Map(), messageCache: new Map(), runDetails: new Map(), activityVersions: new Map(), sessionReadOnly: () => false, sessionRunning: () => null, book: () => b, running: () => false, markdown: s => s, escapeHTML: s => s });
  vm.runInContext(functions, ctx); return ctx.conversationHTML(messages);
}
test('Conversation keeps per-round thought, reply and tool order without duplicate final answers; details start collapsed', () => {
  const html = render();
  const markers = ['USER', 'THOUGHT1', 'PLAN', 'List', 'THOUGHT2', 'FINAL'];
  const positions = markers.map(m => html.indexOf(m));
  assert.ok(positions.every((p,i) => p >= 0 && (!i || p > positions[i-1])));
  assert.equal(html.split('FINAL').length - 1, 1);
  assert.equal((html.match(/data-activity=/g) || []).length, 3);
  assert.doesNotMatch(html, /第 \d+ 轮|thinking-panel|tool-trace/);
  assert.doesNotMatch(render(false, false), /<details[^>]*data-activity=[^>]*\sopen(?:\s|>)/);
  assert.match(render(false, false), /data-activity-group=[^>]*\sopen/);
  assert.doesNotMatch(render(false, false), /THOUGHT1|THOUGHT2/);
});
test('Interrupted thinking stays before the retried round', () => {
  const html = render(true);
  assert.ok(html.indexOf('PARTIAL') > html.indexOf('List'));
  assert.ok(html.indexOf('PARTIAL') < html.indexOf('THOUGHT2'));
});
