'use strict';
const clone = require('./clone.cjs');
const uuid = () => globalThis.crypto.randomUUID();
const textOf = (content, type = 'text') => typeof content === 'string' ? content : (content || []).filter(c => c.type === type).map(c => c[type]).join('\n');
function branch(book, session) {
  const rows = (book.piEntries || []).filter(r => r.sessionId === session.id);
  const index = new Map(rows.map(r => [r.entry.id, r.entry]));
  const result = [], seen = new Set();
  let id = Object.hasOwn(session, 'piLeafId') ? session.piLeafId : rows.at(-1)?.entry.id;
  while (id) {
    if (seen.has(id) || !index.has(id)) throw new Error('Pi 会话分支损坏，原数据已保留');
    seen.add(id); const entry = index.get(id); result.push(entry); id = entry.parentId;
  }
  return result.reverse();
}
function append(book, session, data) {
  const entry = { id: uuid(), parentId: session.piLeafId || null, timestamp: new Date().toISOString(), ...clone(data) };
  book.piEntries ??= [];
  book.piEntries.push({ id: JSON.stringify([session.id, entry.id]), sessionId: session.id, entry });
  session.piLeafId = entry.id;
  return entry;
}
function initialize(session) {
  session.engine = 'pi'; session.piFormat = 1; session.piSdkVersion = '1.1.0';
  session.piId ||= uuid(); session.piFile ||= session.piId + '.jsonl';
  session.piHeader ||= { type: 'session', version: 3, id: session.piId, timestamp: new Date().toISOString(), cwd: '.' };
}
function assertWritable(session) {
  if (!session) throw new Error('找不到这段对话');
  if (session.engine !== 'pi' || session.readOnly || session.archivedAt) throw new Error('这段旧对话已封存，请新建对话继续创作');
}
function archiveLegacy(book) {
  for (const s of book.sessions) if (s.engine !== 'pi') {
    s.engine = 'legacy'; s.readOnly = true; s.archivedAt ||= new Date().toISOString(); s.archiveReason = '旧引擎会话已封存，正文和版本保留';
  }
}
function project(book, session, live = false) {
  const oldRuns = new Map((book.agentRuns || []).map(r => [r.messageId, r]));
  const messages = [], runs = [], oldReceipts = new Map((book.agentRuns || []).filter(r => r.sessionId === session.id).map(r => [r.messageId, clone(r.receipts || {})]));
  let user, run, outcome;
  const finish = () => {
    if (!user) return;
    user.status = outcome?.status || (live ? 'running' : 'interrupted');
    if (outcome?.error) user.error = outcome.error;
    if (!outcome && !live) user.error = '上次生成被中断。已完成修改保留，继续时先核对未知调用。';
    if (user.status === 'done') {
      const step = run.steps.at(-1);
      messages.push({ id: user.id + ':reply', sessionId: session.id, role: 'assistant', agentMessageId: user.id,
        text: step?.text || '任务已完成。', reasoningContent: step?.reasoning || '', timestamp: step?.timestamp || user.timestamp });
    }
  };
  for (const e of branch(book, session)) {
    if (e.type === 'custom' && e.customType === 'imagine.turn') {
      finish(); outcome = null; const d = e.data;
      user = { id: d.messageId, sessionId: session.id, role: 'user', text: d.text, context: d.context, timestamp: e.timestamp, runId: d.runId, piEntryId: e.id, status: 'running' };
      run = { id: d.messageId, engine: 'pi', sessionId: session.id, messageId: d.messageId, protocol: d.protocol, steps: [], receipts: oldReceipts.get(d.messageId) || {}, rounds: 0, transcript: [] };
      if (oldRuns.get(d.messageId)?.detailVersion !== undefined) run.detailVersion = oldRuns.get(d.messageId).detailVersion;
      messages.push(user); runs.push(run);
    } else if (e.type === 'custom' && e.customType === 'imagine.attempt' && user) { outcome = null; run.attemptId = e.data.runId; }
    else if (e.type === 'custom' && e.customType === 'imagine.outcome' && user) outcome = e.data;
    else if (e.type === 'message' && run) {
      const m = e.message;
      if (m.role === 'assistant') {
        run.steps.push({ text: textOf(m.content), reasoning: textOf(m.content, 'thinking'), timestamp: e.timestamp, piEntryId: e.id, stopReason: m.stopReason,
          calls: m.content.filter(c => c.type === 'toolCall').map(c => ({ id: c.id, name: c.name, arguments: JSON.stringify(c.arguments) })) });
        run.rounds++;
      } else if (m.role === 'toolResult') {
        const prior = run.receipts[m.toolCallId] || {};
        const receipt = { ...prior, ...(m.details || {}), success: !m.isError, result: clone(m), ...(m.isError ? {error:textOf(m.content)} : {}) };
        run.receipts[m.toolCallId] = receipt;
        if (receipt.changeId) messages.push({ id: user.id + ':' + m.toolCallId + ':change', sessionId: session.id, role: 'assistant', text: '', timestamp: e.timestamp, changeId: receipt.changeId, toolCallId: m.toolCallId });
      }
    }
  }
  finish();
  book.messages = [...book.messages.filter(m => m.sessionId !== session.id), ...messages];
  book.agentRuns = [...(book.agentRuns || []).filter(r => r.sessionId !== session.id), ...runs];
}
function repair(book, session) {
  let owner; const pending = new Map();
  for (const e of branch(book, session)) {
    if (e.type === 'custom' && e.customType === 'imagine.turn') owner = e.data.messageId;
    if (e.type !== 'message') continue;
    const m = e.message;
    if (m.role === 'assistant' && !['error', 'aborted'].includes(m.stopReason)) for (const c of m.content.filter(c => c.type === 'toolCall')) pending.set(c.id, { call: c, owner });
    if (m.role === 'toolResult') pending.delete(m.toolCallId);
  }
  for (const { call, owner: messageId } of pending.values()) {
    const receipt = book.agentRuns?.find(r => r.messageId === messageId)?.receipts?.[call.id];
    append(book, session, { type: 'message', message: receipt?.result || {
      role: 'toolResult', toolCallId: call.id, toolName: call.name, isError: true, timestamp: Date.now(),
      content: [{ type: 'text', text: '上次运行在结果保存前中断，是否执行未知。没有自动重放，请先读取当前文件确认。' }],
    } });
  }
}
function validateEntries(entries) {
  const seen = new Set();
  for (const e of entries) {
    if (!e || typeof e.id !== 'string' || !e.id || seen.has(e.id) || (e.parentId && !seen.has(e.parentId))) throw new Error('Pi 会话条目或父节点无效');
    if (!['message','custom','model_change','thinking_level_change','session_info','usage','label'].includes(e.type)) throw new Error('移动端不支持此 Pi 会话条目：' + e.type);
    if (e.type === 'message') {
      if (!e.message || !['system','user','assistant','toolResult'].includes(e.message.role)) throw new Error('移动端不支持此 Pi 消息类型');
      if (typeof e.message.content !== 'string' && !Array.isArray(e.message.content)) throw new Error('Pi 消息内容无效');
      if (['assistant','toolResult'].includes(e.message.role) && !Array.isArray(e.message.content)) throw new Error('Pi 消息块无效');
      if (Array.isArray(e.message.content) && e.message.content.some(c => !(e.message.role === 'assistant' ? ['text','thinking','toolCall'] : ['text']).includes(c.type))) throw new Error('移动端仅支持 Pi 文本会话');
    }
    if (e.type === 'custom' && e.customType === 'imagine.turn' && (!e.data || typeof e.data.messageId !== 'string' || typeof e.data.text !== 'string')) throw new Error('Pi 用户任务记录无效');
    seen.add(e.id);
  }
}
module.exports = { branch, append, initialize, assertWritable, archiveLegacy, project, repair, validateEntries, textOf };
