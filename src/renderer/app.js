'use strict';
const api = window.imagine;
const $ = selector => document.querySelector(selector), $$ = selector => [...document.querySelectorAll(selector)];
if (api) {
  document.documentElement.dataset.platform = api.platform;
  $('#new-book kbd').textContent = api.platform === 'darwin' ? '⌘ N' : 'Ctrl+N';
}
const escapeHTML = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const labels = { background: '背景设定', outline: '剧情大纲', manuscript: '正文内容', notes: '项目文件' };
let state, activeId, activeSessionId, documentId, toastTimer, refreshing = null, refreshRequested = false, refreshVersion = 0, navigationVersion = 0;
let sessionMenuTrigger = null;
const drafts = new Map(), expandedActivity = new Set(), collapsedBooks = new Set(), sessionScroll = new Map();
const collapsedActivityGroups = new Set();
const messageEdits = new Map();
let chatScrollSession = '', followLatest = false, expectedChatScroll = 0;
const messageCache = new Map(), activityVersions = new Map(), runDetails = new Map(), detailRequests = new Map(), detailFailures = new Map(), markdownCache = new Map();
let markdownCacheSize = 0, booksRenderKey = '', documentRenderKey = '';
function book() { return state.novels.find(b => b.id === activeId) || state.novels[0]; }
function doc() { return book().documents.find(d => d.id === documentId) || book().documents[0]; }
function running(novelId = activeId) { return state.runs.find(r => r.novelId === novelId); }
function sessionReadOnly() { return !!book()?.sessions.find(s => s.id === activeSessionId)?.readOnly; }
function sessionRunning() { const run = running(); return run?.sessionId === activeSessionId ? run : null; }
function toast(text) { $('#toast').textContent = text; $('#toast').classList.add('visible'); clearTimeout(toastTimer); toastTimer = setTimeout(() => $('#toast').classList.remove('visible'), 4000); }
function errorText(error) { return error?.message || String(error); }
function action(fn) { return async (...args) => { try { await fn(...args); } catch (error) { toast(errorText(error)); } }; }
function markdown(text) {
  text = String(text ?? '');
  if (markdownCache.has(text)) return markdownCache.get(text);
  const html = ImagineMarkdown.render(text), size = text.length + html.length;
  if (size < 500000) {
    while (markdownCacheSize + size > 2000000 && markdownCache.size) { const [key, value] = markdownCache.entries().next().value; markdownCacheSize -= key.length + value.length; markdownCache.delete(key); }
    markdownCache.set(text, html); markdownCacheSize += size;
  }
  return html;
}

function modal(title, subtitle, html, wide = false) {
  closeSessionMenu();
  ImagineDropdown.close();
  $('#dialog').classList.toggle('wide-dialog', wide);
  $('#dialog-content').innerHTML = `<div class="modal-head"><h2>${escapeHTML(title)}</h2><button class="icon" id="close-dialog" aria-label="关闭">×</button></div><p class="modal-sub">${escapeHTML(subtitle)}</p>${html}`;
  $('#close-dialog').onclick = () => $('#dialog').close();
  ImagineDropdown.enhance($('#dialog-content'));
  if (!$('#dialog').open) $('#dialog').showModal();
}
async function refresh() {
  const version = ++refreshVersion, navigation = navigationVersion;
  const next = await api.getState({ novelId: activeId, sessionId: activeSessionId, documentId });
  if (version !== refreshVersion || navigation !== navigationVersion) return;
  for (const run of next.runs) {
    const live = state?.runs.find(r => r.id === run.id && r.round === run.round);
    if (live?.text?.startsWith(run.text || '')) run.text = live.text;
    if (live?.reasoning?.startsWith(run.reasoning || '')) run.reasoning = live.reasoning;
  }
  state = next;
  if (next.selection) {
    if (activeSessionId !== next.selection.sessionId) $('#prompt').value = drafts.get(next.selection.sessionId) || '';
    activeId = next.selection.novelId; activeSessionId = next.selection.sessionId; documentId = next.selection.documentId;
  }
  if (!state.novels.some(b => b.id === activeId)) activeId = state.novels[0]?.id;
  if (!book()) { closeFileMenu(); documentId = null; render(); return; }
  if (!book().sessions.some(s => s.id === activeSessionId)) { activeSessionId = book().activeSessionId || book().sessions[0].id; $('#prompt').value = drafts.get(activeSessionId) || ''; }
  if (!book().documents.some(d => d.id === documentId)) documentId = book().documents.find(d => d.kind === 'background')?.id || book().documents[0]?.id;
  render();
}
function refreshQueued() {
  refreshRequested = true;
  if (!refreshing) refreshing = (async () => {
    do { await new Promise(resolve => setTimeout(resolve, 24)); refreshRequested = false; await refresh(); } while (refreshRequested);
  })().finally(() => { refreshing = null; });
  return refreshing;
}
async function switchSession(novelId, sessionId, { selected = false } = {}) {
  if (activeId === novelId && activeSessionId === sessionId && !selected) return;
  drafts.set(activeSessionId, $('#prompt').value); sessionScroll.set(activeSessionId, $('#chat-scroll').scrollTop);
  const navigation = ++navigationVersion;
  if (activeId !== novelId) { documentId = null; }
  activeId = novelId; activeSessionId = sessionId; collapsedBooks.delete(novelId);
  $('#prompt').value = drafts.get(sessionId) || ''; renderBooks();
  invalidateContextUsage();
  try { if (!selected) await api.selectSession({ novelId, sessionId }); }
  catch (error) {
    if (navigation === navigationVersion) { activeSessionId = null; await refresh(); }
    throw error;
  }
  if (navigation !== navigationVersion) return;
  await refresh();
  if (navigation === navigationVersion) $('#chat-scroll').scrollTop = sessionScroll.get(sessionId) || 0;
}
function sessionForm(novelId, sessionId) {
  const b = state.novels.find(b => b.id === novelId), session = b.sessions.find(s => s.id === sessionId);
  if (session?.readOnly) return;
  modal(session ? '重命名对话' : '新建对话', '每段对话有独立的聊天记录，共享这部作品的背景、大纲和正文。', `<form id="session-form"><label class="field">对话名称<input id="session-title" required maxlength="80" value="${escapeHTML(session?.title || '')}" placeholder="例如：大纲构思、第一章写作"></label><p class="form-error" id="session-error"></p><div class="modal-actions"><button class="primary-btn">${session ? '保存' : '创建对话'}</button></div></form>`);
  $('#session-form').onsubmit = async e => { e.preventDefault(); const button = e.target.querySelector('button'); button.disabled = true; try { const input = { novelId, sessionId, title: $('#session-title').value }; if (session) { await api.renameSession(input); await refresh(); } else { const id = await api.createSession(input); await switchSession(novelId, id, { selected: true }); } $('#dialog').close(); } catch (error) { $('#session-error').textContent = errorText(error); button.disabled = false; } };
}
function bookRowHTML(b) {
  const title = escapeHTML(b.title), collapsed = collapsedBooks.has(b.id), busy = running(b.id);
  return `<div class="book-row">
    <button class="tree-toggle ${collapsed ? 'collapsed' : ''}" data-collapse="${b.id}" aria-label="${collapsed ? '展开' : '收起'}${title}" aria-expanded="${!collapsed}">${ImagineDropdown.chevron}</button>
    <button class="book-link" data-book="${b.id}" title="${title}"><svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M3 2.5h8.5A1.5 1.5 0 0 1 13 4v9.5H4A1.5 1.5 0 0 1 2.5 12V4A1.5 1.5 0 0 1 4 2.5m0 0v11M6.5 6H10" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"/></svg><span>${title}</span></button>
    <button type="button" class="book-delete" data-delete-book="${b.id}" aria-label="删除作品《${title}》" title="${busy ? '请先停止生成，再删除这部作品' : '删除作品'}" ${busy ? 'disabled' : ''}>
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18M9 6V3h6v3M5 6l1 13a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2l1-13M10 10v7m4-7v7"/></svg>
    </button>
    <button class="tree-add" data-new-session="${b.id}" aria-label="为${title}新建对话" title="新建对话"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><path d="M8 2.5v11M2.5 8h11"/></svg></button>
  </div>`;
}
function renderBooks() {
  $('#sidebar-trash').hidden = !state.trash?.length;
  const key = JSON.stringify([state.novels.map(b => [b.id, b.title, b.sessions]), activeId, activeSessionId, [...collapsedBooks], state.runs.map(r => [r.novelId, r.sessionId])]);
  if (key === booksRenderKey) return;
  booksRenderKey = key;
  closeSessionMenu();
  $('#book-count').textContent = String(state.novels.length).padStart(2, '0');
  $('#books').innerHTML = state.novels.map(b => `<div class="book-branch">${bookRowHTML(b)}<div class="session-tree" ${collapsedBooks.has(b.id) ? 'hidden' : ''}>${b.sessions.map(session => `<div class="session-row ${b.id === activeId && session.id === activeSessionId ? 'active' : ''}"><button class="session-link" data-session="${session.id}" data-novel="${b.id}" title="${escapeHTML(session.title)}" ${session.id === activeSessionId && b.id === activeId ? 'aria-current="page"' : ''}><svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M3 3h10v7H7l-4 3V3Z" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/></svg><span>${escapeHTML(session.title)}</span>${session.readOnly ? '<small class="session-archived">已封存</small>' : ''}${state.runs.some(r => r.sessionId === session.id) ? '<i class="session-busy" aria-label="正在生成"></i>' : ''}</button><button type="button" class="session-more" data-session-more="${session.id}" data-novel="${b.id}" aria-label="${escapeHTML(session.title)}的更多操作" title="对话操作" aria-haspopup="menu" aria-controls="session-menu" aria-expanded="false"><svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><circle cx="3" cy="8" r="1.25"/><circle cx="8" cy="8" r="1.25"/><circle cx="13" cy="8" r="1.25"/></svg></button></div>`).join('')}</div></div>`).join('');
  $$('[data-book]').forEach(button => button.onclick = action(() => { const b = state.novels.find(b => b.id === button.dataset.book); return switchSession(b.id, b.activeSessionId || b.sessions[0].id); }));
  $$('[data-delete-book]').forEach(button => button.onclick = () => deleteBookForm(button.dataset.deleteBook));
  $$('[data-collapse]').forEach(button => button.onclick = () => { const id = button.dataset.collapse; collapsedBooks.has(id) ? collapsedBooks.delete(id) : collapsedBooks.add(id); renderBooks(); });
  $$('[data-session]').forEach(button => button.onclick = action(() => switchSession(button.dataset.novel, button.dataset.session)));
  $$('[data-new-session]').forEach(button => button.onclick = action(async () => {
    button.disabled = true;
    try { const novelId = button.dataset.newSession; const id = await api.createSession({ novelId }); await switchSession(novelId, id, { selected: true }); $('#prompt').focus(); }
    finally { if (button.isConnected) button.disabled = false; }
  }));
  $$('[data-session-more]').forEach(button => {
    let wasOpen = false;
    button.onpointerdown = () => { wasOpen = sessionMenuTrigger === button && $('#session-menu').matches(':popover-open'); };
    button.onclick = event => {
      const toggleClosed = event.detail > 0 && wasOpen; wasOpen = false;
      if (toggleClosed) closeSessionMenu(); else openSessionMenu(button);
    };
    button.onkeydown = event => {
      if (['ArrowDown', 'ArrowUp'].includes(event.key)) { event.preventDefault(); openSessionMenu(button, event.key === 'ArrowUp'); }
    };
  });
}

function closeSessionMenu(restoreFocus = false) {
  const trigger = sessionMenuTrigger;
  $('#session-menu').hidePopover();
  trigger?.setAttribute('aria-expanded', 'false'); sessionMenuTrigger = null;
  if (restoreFocus && trigger?.isConnected) trigger.focus({ preventScroll: true });
}
function openSessionMenu(trigger, last = false) {
  const menu = $('#session-menu');
  if (sessionMenuTrigger === trigger && menu.matches(':popover-open')) { closeSessionMenu(true); return; }
  closeSessionMenu(); ImagineDropdown.close(); closeFileMenu(); closeModelMenu();
  const novelId = trigger.dataset.novel, sessionId = trigger.dataset.sessionMore;
  const b = state.novels.find(b => b.id === novelId);
  if (!b?.sessions.some(s => s.id === sessionId)) return;
  sessionMenuTrigger = trigger;
  $('#session-menu-rename').disabled = !!b.sessions.find(s => s.id === sessionId).readOnly;
  $('#session-menu-rename').onclick = () => { closeSessionMenu(true); sessionForm(novelId, sessionId); };
  const remove = $('#session-menu-delete');
  remove.disabled = state.runs.some(r => r.novelId === novelId && r.sessionId === sessionId);
  remove.title = remove.disabled ? '请先停止生成，再删除这段对话' : '';
  remove.onclick = () => { closeSessionMenu(true); deleteSessionForm(novelId, sessionId); };
  const rect = trigger.getBoundingClientRect();
  menu.style.width = Math.min(160, innerWidth - 24) + 'px';
  menu.showPopover();
  menu.style.left = Math.max(12, Math.min(rect.left, innerWidth - menu.offsetWidth - 12)) + 'px';
  menu.style.top = Math.max(12, Math.min(rect.bottom + 4, innerHeight - menu.offsetHeight - 12)) + 'px';
  trigger.setAttribute('aria-expanded', 'true');
  const buttons = [...menu.querySelectorAll('button:not(:disabled)')];
  (last ? buttons.at(-1) : buttons[0]).focus({ preventScroll: true });
}
function deleteSessionForm(novelId, sessionId) {
  const b = state.novels.find(b => b.id === novelId), session = b?.sessions.find(s => s.id === sessionId);
  if (!session) return;
  modal('删除对话', `确定删除「${session.title}」？聊天和执行记录会被删除，无法在应用内恢复。作品文件会保留。${b.sessions.length === 1 ? '删除后会自动创建一个空白新会话。' : ''}`, '<div class="modal-actions"><button type="button" class="secondary-btn" id="cancel-session-delete">取消</button><button type="button" class="secondary-btn danger-btn" id="confirm-session-delete">删除对话</button></div><p class="form-error" id="session-delete-error"></p>');
  $('#cancel-session-delete').onclick = () => $('#dialog').close();
  $('#cancel-session-delete').focus();
  $('#confirm-session-delete').onclick = async () => {
    const button = $('#confirm-session-delete'); button.disabled = true;
    const wasCurrent = activeId === novelId && activeSessionId === sessionId;
    try {
      await api.deleteSession({ novelId, sessionId });
      drafts.delete(sessionId); sessionScroll.delete(sessionId);
      await refreshQueued(); $('#dialog').close();
      if (wasCurrent) { $('#chat-scroll').scrollTop = sessionScroll.get(activeSessionId) || 0; $('#prompt').focus(); }
      toast('对话已删除，作品文件已保留');
    } catch (error) { $('#session-delete-error').textContent = errorText(error); button.disabled = false; }
  };
}
$('#session-menu').addEventListener('beforetoggle', event => {
  if (event.newState === 'closed') { sessionMenuTrigger?.setAttribute('aria-expanded', 'false'); sessionMenuTrigger = null; }
});
$('#session-menu').addEventListener('keydown', event => {
  if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closeSessionMenu(true); return; }
  const buttons = [...$('#session-menu').querySelectorAll('button:not(:disabled)')], index = buttons.indexOf(document.activeElement);
  if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
    event.preventDefault();
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : (index + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length;
    buttons[next]?.focus();
  }
});
$('#session-menu').addEventListener('focusout', event => {
  if (event.relatedTarget && !$('#session-menu').contains(event.relatedTarget) && event.relatedTarget !== sessionMenuTrigger) closeSessionMenu();
});
document.addEventListener('scroll', event => { if (sessionMenuTrigger && !$('#session-menu').contains(event.target)) closeSessionMenu(); }, true);
window.addEventListener('resize', () => closeSessionMenu());

function activityIcon(kind) {
  const paths = {
    thought: '<path d="m8 2 1.5 4.5L14 8l-4.5 1.5L8 14l-1.5-4.5L2 8l4.5-1.5Z"/>',
    folder: '<path d="M2 4h5l2 2h5v7H2Z"/>',
    file: '<path d="M4 2h5l3 3v9H4Z M9 2v4h3 M6 9h4 M6 11h4"/>',
    search: '<circle cx="7" cy="7" r="4"/><path d="m10 10 4 4"/>',
    command: '<rect x="2" y="2" width="12" height="12" rx="3"/><path d="m5 5 2 3-2 3 M9 11h2"/>',
  };
  return `<svg class="activity-icon" viewBox="0 0 16 16" aria-hidden="true">${paths[kind] || paths.command}</svg>`;
}
function activityChevron() {
  return '<svg class="activity-chevron" viewBox="0 0 16 16" aria-hidden="true"><path d="m6 4 4 4-4 4"/></svg>';
}
function toolPresentation(call, showParameters = false) {
  let input = {}, invalid = false;
  try { input = JSON.parse(call.arguments || '{}'); if (!input || typeof input !== 'object') invalid = true; } catch { invalid = true; }
  const name = call.name.toLowerCase();
  const names = { ls: '列出目录', list: '列出目录', read: '读取文件', write: '写入文件', edit: '编辑文件', grep: '搜索内容', search: '搜索内容', find: '查找文件', bash: '运行命令', powershell: '运行命令', shell: '运行命令' };
  const kind = ['ls', 'list'].includes(name) ? 'folder' : ['read', 'write', 'edit'].includes(name) ? 'file' : ['grep', 'search', 'find'].includes(name) ? 'search' : 'command';
  const path = invalid ? '' : input.file_path || input.path || '', query = invalid ? '' : input.query || input.pattern || '';
  const target = invalid ? '参数格式错误' : input.command || [path, query].filter(Boolean).join(' · ') || (['ls', 'list', 'find', 'grep', 'search'].includes(name) ? '整个项目' : '');
  return { label: names[name] || call.name, kind, target: String(target).replace(/\s+/g, ' '), parameters: showParameters ? invalid ? String(call.arguments || '') : JSON.stringify(input, null, 2) : '' };
}
function activityHTML(events, key, live) {
  if (!events.length && !live) return '';
  const toolCount = events.filter(e => e.call).length;
  const failed = events.some(e => e.result && !e.result.success);
  const unresolved = events.some(e => e.call && !e.result);
  const label = live ? (live.text ? '正在回复' : live.activeToolCallId ? '正在执行工具' : live.reasoning ? '正在思考' : live.phase || '正在处理') : failed || unresolved ? '执行记录 · 有工具未完成' : toolCount ? `已完成 · ${toolCount} 次工具调用` : '已完成思考';
  return `<details class="agent-activity" data-activity-group="${escapeHTML(key)}" ${collapsedActivityGroups.has(key) ? '' : 'open'}><summary><span ${live ? 'id="activity-status"' : ''}>${escapeHTML(label)}</span>${activityChevron()}</summary><div class="activity-events">${events.map(e => {
    const open = expandedActivity.has(e.key), visible = open && !collapsedActivityGroups.has(key);
    const failedLoad = detailFailures.has(e.key.split(':').slice(0, 2).join(':'));
    const loading = e.loaded ? '' : failedLoad ? '详情加载失败，收起后可重试。' : '正在加载…';
    const loadingAttribute = visible && !e.loaded && !failedLoad ? ' data-loading' : '';
    if (!e.call) return `<details class="activity-entry activity-thought" data-activity="${escapeHTML(e.key)}" ${e.live ? 'id="live-thinking"' : ''} ${open ? 'open' : ''}><summary>${activityIcon('thought')}<span class="activity-label">深度思考</span>${e.interrupted ? '<span class="activity-state">已中断</span>' : e.live && !live?.text ? '<span class="activity-state">思考中</span>' : ''}${activityChevron()}</summary><div class="activity-detail"${loadingAttribute}>${visible ? `<div class="prose" ${e.live ? 'id="live-thinking-text"' : ''}>${e.loaded ? markdown(e.text || '') : escapeHTML(loading)}</div>` : ''}</div></details>`;
    const { call, result } = e, tool = toolPresentation(call, visible && e.loaded);
    const status = result ? result.success ? '已完成' : '失败' : live?.activeToolCallId === call.id ? '执行中' : live ? '待执行' : '结果未知';
    return `<details class="activity-entry activity-tool" data-activity="${escapeHTML(e.key)}" ${open ? 'open' : ''}><summary title="${escapeHTML(tool.label + (tool.target ? ' · ' + tool.target : ''))}">${activityIcon(tool.kind)}<span class="activity-label">${escapeHTML(tool.label)}</span><span class="activity-target">${escapeHTML(tool.target)}</span>${status === '已完成' ? '' : `<span class="activity-state ${result && !result.success ? 'failed' : ''}">${status}</span>`}${activityChevron()}</summary><div class="activity-detail"${loadingAttribute}>${visible ? `<div class="activity-caption">${escapeHTML(call.name)} · ${status}</div>${e.loaded ? `<pre class="activity-parameters">${escapeHTML(tool.parameters)}</pre>` : `<div>${escapeHTML(loading)}</div>`}` : ''}</div></details>`;
  }).join('')}</div></details>`;
}
function stepReasoning(step) {
  return step.reasoning || step.assistantMessage?.reasoning_content || (Array.isArray(step.assistantMessage?.content) ? step.assistantMessage.content.filter(b => b.type === 'thinking').map(b => b.thinking).join('\n') : '');
}
function executionHTML(saved, live) {
  let html = '', pending = [], segment = 0;
  const prefix = `${activeId}:${saved.messageId}`, loaded = saved.detailsLoaded !== false;
  const flush = (active = null) => { html += activityHTML(pending, `${activeId}:${saved.messageId}:${segment++}`, active); pending = []; };
  const reply = (text, index) => { if (text) html += `<div class="agent-reply prose" data-reply="${escapeHTML(prefix + ':reply:' + index)}">${markdown(text)}</div>`; };
  for (let i = 0; i <= saved.steps.length; i++) {
    for (const [index, partial] of (saved.interruptedThinking || []).entries()) if ((typeof partial === 'string' ? saved.steps.length : partial.beforeStep) === i) pending.push({ key: `${prefix}:interrupted:${index}`, loaded, text: typeof partial === 'string' ? partial : partial.text, interrupted: true });
    const step = saved.steps[i]; if (!step) continue;
    const text = stepReasoning(step); if (text || step.hasReasoning) pending.push({ key: `${prefix}:thought:${i}`, loaded, text });
    if (step.text) { flush(); reply(step.text, i); }
    for (const call of step.calls) pending.push({ key: `${prefix}:tool:${call.id}`, loaded, call, result: saved.receipts[call.id] });
  }
  if (live) {
    const generating = live.round === 0 || live.round > saved.steps.length;
    if (generating && live.reasoning) pending.push({ key: `${prefix}:thought:${saved.steps.length}`, loaded: true, text: live.reasoning, live: true });
    flush(live);
    if (generating) html += `<div class="agent-reply prose stream-text" data-reply="${escapeHTML(prefix + ':reply:' + saved.steps.length)}" id="stream-text" ${live.text ? '' : 'hidden'}>${markdown(live.text || '')}</div>`;
  } else flush();
  return html ? `<div class="agent-turn" role="group" aria-label="Imagine 的回复">${html}</div>` : '';
}
function messageEditFor(messageId) {
  const edit = messageEdits.get(activeId + ':' + messageId);
  return edit?.sessionId === activeSessionId ? edit : null;
}
function currentMessageEdit() {
  return [...messageEdits.values()].find(edit => edit.novelId === activeId && edit.sessionId === activeSessionId);
}
function messageHTML(m, editable = false) {
  if (!m.text?.trim()) return '';
  if (m.role === 'user') {
    const edit = editable && messageEditFor(m.id), disabled = edit && (edit.submitting || running());
    const body = edit ? `<form class="inline-message-edit" id="edit-message-form" data-editing-message="${escapeHTML(m.id)}"><textarea id="edit-message-text" aria-label="编辑消息" aria-describedby="edit-message-hint" maxlength="20000" rows="3" required ${disabled ? 'disabled' : ''}>${escapeHTML(edit.text)}</textarea><p id="edit-message-hint" class="inline-edit-hint">重新发送会替换此消息及后续回复，已写入的文件保留。</p><p id="edit-message-error" class="inline-edit-error" role="alert" ${edit.error ? '' : 'hidden'}>${escapeHTML(edit.error)}</p><div class="inline-edit-actions"><span class="inline-edit-shortcut">⌘ / Ctrl + Enter 重新发送</span><button type="button" class="secondary-btn" id="cancel-edit-message" ${edit.submitting ? 'disabled' : ''}>取消</button><button type="submit" class="primary-btn" ${disabled || !edit.text.trim() ? 'disabled' : ''}>${edit.submitting ? '正在提交…' : '重新发送'}</button></div></form>` : `<div class="prose">${markdown(m.text)}</div>`;
    return `<div class="message user${edit ? ' is-editing' : ''}" role="group" aria-label="你的消息"><div class="message-body">${body}</div>${editable && !edit ? `<div class="user-message-actions"><button class="quiet-btn" data-edit-message="${escapeHTML(m.id)}" ${running() ? 'disabled' : ''}>编辑</button></div>` : ''}</div>`;
  }
  return `<div class="agent-turn" role="group" aria-label="Imagine 的回复"><div class="agent-reply prose">${markdown(m.text)}</div></div>`;
}
function conversationParts(messages) {
  const live = sessionRunning(), readOnly = sessionReadOnly();
  const latestUserId = messages.filter(m => m.role === 'user').at(-1)?.id;
  const runs = new Map((book().agentRuns || []).map(r => [r.messageId, r]));
  return messages.map(m => {
    let saved = runs.get(m.role === 'user' ? m.id : m.agentMessageId);
    if (m.role === 'assistant' && saved?.steps.length && !saved.steps.at(-1).calls.length) return null;
    const key = activeId + ':' + m.id;
    const detail = saved && runDetails.get(activeId + ':' + saved.messageId);
    if (detail && detail.viewVersion === saved?.viewVersion) saved = detail;
    const liveMessage = live?.messageId === m.id ? live : null;
    const edit = messageEditFor(m.id);
    const token = JSON.stringify([readOnly, m.viewVersion ?? m, saved?.viewVersion ?? saved, m.id === latestUserId, (m.id === latestUserId || m.error) && !!running(), activityVersions.get(key) || 0, liveMessage, edit && [edit.text, edit.error, edit.submitting]]);
    const cached = messageCache.get(key);
    if (cached?.token === token) return cached;
    let html = messageHTML(m, !readOnly && m.id === latestUserId);
    if (m.role === 'user' && saved) html += executionHTML(saved, liveMessage);
    if (m.error) html += `<div class="error-box message-error">${escapeHTML(m.error)}${readOnly ? '' : `<button class="secondary-btn" data-retry="${m.id}" ${running() ? 'disabled' : ''}>继续执行</button>`}</div>`;
    if (!html) return null;
    const item = { id: m.id, token, html: `<div class="message-group" data-message-id="${escapeHTML(m.id)}">${html}</div>` };
    messageCache.delete(key); messageCache.set(key, item);
    if (messageCache.size > 500) messageCache.delete(messageCache.keys().next().value);
    return item;
  }).filter(Boolean);
}
function conversationHTML(messages) { return conversationParts(messages).map(item => item.html).join(''); }
function messageNodeKey(node) {
  if (node.nodeType !== 1) return '';
  for (const name of ['data-message-id', 'data-activity-group', 'data-activity', 'data-reply', 'id']) {
    if (node.hasAttribute(name)) return name + ':' + node.getAttribute(name);
  }
  return '';
}
function patchMessageNode(current, desired) {
  if (current.nodeType !== 1) { if (current.nodeValue !== desired.nodeValue) current.nodeValue = desired.nodeValue; return; }
  // Keep already loaded details readable while refreshing their run version.
  if (desired.classList.contains('activity-detail') && desired.hasAttribute('data-loading') && current.hasChildNodes() && !current.hasAttribute('data-loading')) return;
  for (const attr of [...current.attributes]) if (!desired.hasAttribute(attr.name)) current.removeAttribute(attr.name);
  for (const attr of desired.attributes) if (current.getAttribute(attr.name) !== attr.value) current.setAttribute(attr.name, attr.value);
  // The inline draft is owned by input events. Patching textarea children can
  // disturb its selection or an in-progress IME composition during refreshes.
  if (current.id === 'edit-message-text') return;
  const scrollTop = current.scrollTop;
  patchMessageChildren(current, desired);
  if (current.classList.contains('activity-detail')) current.scrollTop = scrollTop;
}
function patchMessageChildren(current, desired) {
  const keyed = new Map([...current.childNodes].map(node => [messageNodeKey(node), node]).filter(([key]) => key));
  let cursor = current.firstChild;
  for (const next of [...desired.childNodes]) {
    const key = messageNodeKey(next);
    const previous = key ? keyed.get(key) : cursor && !messageNodeKey(cursor) ? cursor : null;
    const compatible = previous && previous.nodeType === next.nodeType && previous.nodeName === next.nodeName;
    const node = compatible ? previous : next.cloneNode(true);
    if (compatible) patchMessageNode(node, next);
    if (node !== cursor) current.insertBefore(node, cursor);
    cursor = node.nextSibling;
  }
  while (cursor) { const next = cursor.nextSibling; cursor.remove(); cursor = next; }
}
function patchMessageHTML(node, html) {
  const template = document.createElement('template'); template.innerHTML = html;
  patchMessageChildren(node, template.content);
}
// Keep unchanged messages mounted so tool/phase updates cannot restart their
// animations, reset selections or collapse expanded history.
function reconcileMessages(container, parts) {
  const template = document.createElement('template');
  const existing = new Map([...container.children].filter(node => node.dataset.messageId).map(node => [node.dataset.messageId, node]));
  const desiredNodes = parts.map(item => {
    const previous = existing.get(item.id);
    if (previous?._messageToken === item.token) return previous;
    template.innerHTML = item.html;
    const node = template.content.firstElementChild;
    if (previous) { patchMessageNode(previous, node); previous._messageToken = item.token; return previous; }
    node._messageToken = item.token; return node;
  });
  let cursor = container.firstElementChild;
  for (const desired of desiredNodes) {
    const previous = existing.get(desired.dataset.messageId);
    const node = desired === previous ? previous : desired;
    if (node !== cursor) container.insertBefore(node, cursor);
    else cursor = cursor.nextElementSibling;
    if (node !== previous && previous) { if (cursor === previous) cursor = previous.nextElementSibling; previous.remove(); }
  }
  while (cursor) { const next = cursor.nextElementSibling; cursor.remove(); cursor = next; }
}
function ensureRunDetails(activity) {
  const [novelId, messageId] = activity.split(':'), key = novelId + ':' + messageId, sessionId = activeSessionId;
  const saved = book()?.agentRuns.find(r => r.messageId === messageId);
  if (!saved || runDetails.get(key)?.viewVersion === saved.viewVersion || detailFailures.get(key) === saved.viewVersion || detailRequests.has(key)) return;
  const request = api.getRunDetails({ novelId, sessionId, messageId }).then(detail => {
    if (activeId !== novelId || activeSessionId !== sessionId || book()?.agentRuns.find(r => r.messageId === messageId)?.viewVersion !== detail.viewVersion) return;
    runDetails.set(key, detail);
    const visible = new Set($$('[data-activity][open]').filter(el => el.closest('[data-activity-group]')?.open).map(el => el.dataset.activity.split(':').slice(0, 2).join(':')));
    for (const cached of runDetails.keys()) { if (runDetails.size <= 24) break; if (!visible.has(cached)) runDetails.delete(cached); }
    activityVersions.set(key, (activityVersions.get(key) || 0) + 1);
  }).catch(error => { detailFailures.set(key, saved.viewVersion); activityVersions.set(key, (activityVersions.get(key) || 0) + 1); toast(errorText(error)); }).finally(() => {
    detailRequests.delete(key);
    if (activeId === novelId && activeSessionId === sessionId) renderMessages();
  });
  detailRequests.set(key, request);
}
function chatAtBottom() {
  const scroll = $('#chat-scroll');
  return scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop <= 4;
}
function updateChatScrollButton() {
  const button = $('#jump-to-latest'); if (!button) return;
  button.hidden = chatAtBottom();
  button.style.bottom = Math.max(12, $('#chat-panel').getBoundingClientRect().bottom - $('#chat-scroll').getBoundingClientRect().bottom + 12) + 'px';
}
function setChatScroll(top) {
  const scroll = $('#chat-scroll'); scroll.scrollTop = top; expectedChatScroll = scroll.scrollTop;
  updateChatScrollButton();
}
function captureChatViewport(anchor = null) {
  const scroll = $('#chat-scroll');
  if (followLatest && !anchor) return { top: scroll.scrollTop, following: true };
  const bounds = scroll.getBoundingClientRect();
  if (!anchor) {
    const visible = node => { const rect = node.getBoundingClientRect(); return node.getClientRects().length && rect.bottom > bounds.top && rect.top < bounds.bottom; };
    const group = [...$('#messages').children].find(visible);
    anchor = group && [...group.querySelectorAll('summary, .agent-reply, .message-body')].find(visible);
  }
  return { top: scroll.scrollTop, anchor, anchorTop: anchor?.getBoundingClientRect().top, following: followLatest };
}
function restoreChatViewport(viewport) {
  const scroll = $('#chat-scroll');
  if (viewport.following) setChatScroll(scroll.scrollHeight);
  else setChatScroll(viewport.anchor?.isConnected ? scroll.scrollTop + viewport.anchor.getBoundingClientRect().top - viewport.anchorTop : viewport.top);
}
function toggleActivity(el, open, anchor = null) {
  followLatest = false;
  const group = el.dataset.activityGroup, activity = group || el.dataset.activity;
  const [novelId, messageId] = activity.split(':'), key = novelId + ':' + messageId;
  if (group) open ? collapsedActivityGroups.delete(group) : collapsedActivityGroups.add(group);
  else {
    if (open) detailFailures.delete(key);
    open ? expandedActivity.add(activity) : expandedActivity.delete(activity);
  }
  activityVersions.set(key, (activityVersions.get(key) || 0) + 1);
  renderMessages(false, anchor);
}
function renderMessages(scroll = false, anchor = null) {
  const sessionKey = activeId + ':' + activeSessionId;
  const sameSession = chatScrollSession === sessionKey;
  if (!sameSession) { chatScrollSession = sessionKey; followLatest = false; }
  if (scroll) followLatest = true;
  const viewport = sameSession ? captureChatViewport(anchor) : { top: 0, following: followLatest };
  const b = book(), messages = b.messages.filter(m => m.sessionId === activeSessionId);
  const latestUser = messages.filter(m => m.role === 'user').at(-1);
  for (const [key, edit] of messageEdits) {
    if (edit.novelId === activeId && edit.sessionId === activeSessionId && !edit.submitting &&
      (sessionReadOnly() || edit.messageId !== latestUser?.id || edit.originalText !== latestUser.text)) messageEdits.delete(key);
  }
  reconcileMessages($('#messages'), conversationParts(messages));
  $$('[data-activity], [data-activity-group]').forEach(el => {
    if (el.dataset.activity && el.open && el.closest('[data-activity-group]').open && el.id !== 'live-thinking') ensureRunDetails(el.dataset.activity);
    el.ontoggle = () => {
      const expected = el.dataset.activityGroup ? !collapsedActivityGroups.has(el.dataset.activityGroup) : expandedActivity.has(el.dataset.activity);
      if (!el.isConnected || el.open === expected) return;
      toggleActivity(el, el.open, el.querySelector('summary'));
    };
  });
  $$('[data-edit-message]').forEach(el => el.onclick = () => editSentMessage(el.dataset.editMessage));
  $$('[data-retry]').forEach(el => el.onclick = () => send(el.dataset.retry));
  bindInlineMessageEditor();
  restoreChatViewport(viewport);
}
function renderDocument() {
  closeFileMenu();
  updateContextUsage();
  if (!$('#dialog').open && $('#settings-page').hidden) ImagineDropdown.close();
  const d = doc(), b = book();
  const key = JSON.stringify([activeId, d?.id, d?.revision, d?.content === undefined, b.title, b.genre]);
  if (key === documentRenderKey) return;
  documentRenderKey = key;
  $('#edit').disabled = !d;
  if (!d) {
    $('#document').innerHTML = '<p class="empty-doc">目录中还没有文档。可以让 AI 创建背景、大纲或正文，也可以用其他编辑器添加 Markdown 文件。</p><button class="secondary-btn" id="first-chapter">＋ 新建章节</button>';
    $('#first-chapter').onclick = addChapter;
    $('#document-path').textContent = '选择文件'; $('#document-picker').title = '暂无文档'; $('#word-count').textContent = '0 字';
    return;
  }
  $('#document-path').textContent = d.path || labels[d.kind] + ' / ' + d.title;
  $('#document-picker').title = $('#document-path').textContent;
  $('#document').innerHTML = `<div class="eyebrow">${{ background: 'STORY BIBLE / 世界观', outline: 'STORY MAP / 情节脉络', manuscript: 'MANUSCRIPT / 正文', notes: 'PROJECT / 项目文件' }[d.kind]}</div><h1>${escapeHTML(d.kind === 'background' ? b.title : d.title)}</h1><div class="doc-meta">${escapeHTML(d.kind === 'background' ? b.genre : b.title)}</div><div class="prose">${d.content ? markdown(d.content) : '<p class="empty-doc">这里还没有内容。可以与 AI 讨论，或点击右上角编辑。</p>'}</div>`;
  $('#word-count').textContent = d.content.replace(/\s/g, '').length.toLocaleString() + ' 字';
}
// The preview picker follows real document paths, independent of document categories.
function closeFileMenu() {
  $('#document-menu').hidePopover();
  $('#document-picker').setAttribute('aria-expanded', 'false');
}
function openFileMenu() {
  const menu = $('#document-menu'), trigger = $('#document-picker');
  if (menu.matches(':popover-open')) { closeFileMenu(); return; }
  const b = book(); if (!b) return;
  if (!$('#preview-panel').getClientRects().length) setPreviewOpen(true, false);
  ImagineDropdown.close(); closeModelMenu();
  const root = { directories: new Map(), files: [] };
  for (const file of b.documents) {
    const parts = (file.path || file.title).split('/'); let node = root;
    for (const name of parts.slice(0, -1)) {
      if (!node.directories.has(name)) node.directories.set(name, { directories: new Map(), files: [] });
      node = node.directories.get(name);
    }
    node.files.push({ ...file, filename: parts.at(-1) });
  }
  const folderIcon = '<svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M2 4h5l1-1h5a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V4Z" stroke="currentColor" stroke-width="1.2"/></svg>';
  const fileIcon = '<svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M4 2h5l3 3v9H4V2Zm5 0v4h3M6 9h4M6 11h4" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/></svg>';
  const compare = (a, b) => a.localeCompare(b, 'zh-CN', { numeric: true });
  const treeHTML = node => `<ul>${[...node.directories].sort(([a],[b]) => compare(a,b)).map(([name,child]) => `<li><details open><summary>${ImagineDropdown.chevron}${folderIcon}<span>${escapeHTML(name)}</span></summary>${treeHTML(child)}</details></li>`).join('')}${node.files.sort((a,b) => compare(a.filename,b.filename)).map(file => `<li><button type="button" class="file-tree-item" data-document-id="${escapeHTML(file.id)}" title="${escapeHTML(file.path || file.title)}" ${file.id === doc()?.id ? 'aria-current="true"' : ''}>${fileIcon}<span>${escapeHTML(file.filename)}</span>${file.id === doc()?.id ? '<span class="file-tree-check" aria-hidden="true">✓</span>' : ''}</button></li>`).join('')}</ul>`;
  menu.innerHTML = `<div class="file-tree-heading">作品文件 <span>${b.documents.length}</span></div><nav class="file-tree" aria-label="按目录选择文件">${b.documents.length ? treeHTML(root) : '<p class="file-tree-empty">暂无可预览文档</p>'}</nav><button type="button" class="file-tree-add" id="picker-add-chapter">＋ 新建章节</button>`;
  menu.querySelectorAll('[data-document-id]').forEach(button => button.onclick = action(async () => {
    if (!book()?.documents.some(d => d.id === button.dataset.documentId)) { closeFileMenu(); return; }
    const novelId = activeId, selectedId = button.dataset.documentId, navigation = ++navigationVersion;
    invalidateContextUsage();
    closeFileMenu();
    const selected = await api.getDocument({ novelId, documentId: selectedId });
    if (activeId !== novelId || navigation !== navigationVersion) return;
    Object.assign(book().documents.find(d => d.id === selectedId), selected); documentId = selectedId;
    renderDocument(); $('#document-scroll').scrollTop = 0; trigger.focus();
  }));
  $('#picker-add-chapter').onclick = () => { closeFileMenu(); trigger.focus(); addChapter(); };
  const rect = trigger.getBoundingClientRect();
  menu.style.width = Math.min(420, $('.preview-panel').clientWidth - 24, innerWidth - 24) + 'px';
  menu.style.maxHeight = Math.min(440, Math.max(80, innerHeight - rect.bottom - 20)) + 'px';
  menu.showPopover();
  menu.style.left = Math.max(12, Math.min(rect.left, innerWidth - menu.offsetWidth - 12)) + 'px';
  menu.style.top = rect.bottom + 6 + 'px';
  trigger.setAttribute('aria-expanded', 'true');
  const selected = menu.querySelector('[aria-current="true"]');
  (selected || menu.querySelector('summary,button')).focus({ preventScroll: true });
  selected?.scrollIntoView({ block: 'nearest' });
}
let fileMenuOpenOnPointerDown = false;
$('#document-picker').addEventListener('pointerdown', () => { fileMenuOpenOnPointerDown = $('#document-menu').matches(':popover-open'); });
$('#document-picker').onclick = event => {
  const wasOpen = event.detail > 0 && fileMenuOpenOnPointerDown; fileMenuOpenOnPointerDown = false;
  if (wasOpen) closeFileMenu(); else openFileMenu();
};
$('#document-picker').addEventListener('keydown', event => {
  if (['ArrowDown','ArrowUp'].includes(event.key)) { event.preventDefault(); openFileMenu(); }
});
$('#document-menu').addEventListener('toggle', event => $('#document-picker').setAttribute('aria-expanded', String(event.newState === 'open')));
$('#document-menu').addEventListener('keydown', event => {
  if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closeFileMenu(); $('#document-picker').focus(); return; }
  const focused = document.activeElement;
  if (['ArrowLeft', 'ArrowRight'].includes(event.key)) {
    event.preventDefault();
    if (focused.tagName === 'SUMMARY' && (event.key === 'ArrowRight' || focused.parentElement.open)) focused.parentElement.open = event.key === 'ArrowRight';
    else if (event.key === 'ArrowLeft') focused.closest('li')?.parentElement.closest('details')?.querySelector('summary')?.focus();
    return;
  }
  if (['ArrowDown','ArrowUp','Home','End'].includes(event.key)) {
    event.preventDefault();
    const items = [...$('#document-menu').querySelectorAll('summary,button')].filter(el => el.checkVisibility());
    const index = items.indexOf(focused);
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
    items[next]?.focus();
  }
});
$('#document-menu').addEventListener('focusout', event => {
  if (event.relatedTarget && !$('#document-menu').contains(event.relatedTarget) && event.relatedTarget !== $('#document-picker')) closeFileMenu();
});
window.addEventListener('resize', closeFileMenu);
let contextUsageTimer, contextUsageVersion = 0, contextInFlight = false, contextDirty = false, composing = false;
function invalidateContextUsage() {
  ++contextUsageVersion;
  contextDirty = true;
  clearTimeout(contextUsageTimer); contextUsageTimer = null;
}
function showContextUsage(text, details, percent = 0, nearLimit = false) {
  const container = $('#context-usage');
  $('#context-usage-text').textContent = text;
  $('#context-meter-fill').style.width = Math.min(percent, 100) + '%';
  container.classList.toggle('near-limit', nearLimit);
  container.title = details;
  container.setAttribute('aria-label', details);
  container.hidden = false;
}
function updateContextUsage(event) {
  invalidateContextUsage();
  if (sessionReadOnly() || (!state.selectedProviderId && !sessionRunning())) {
    contextDirty = false;
    $('#context-usage').hidden = true;
    return;
  }
  if (composing || contextInFlight) return;
  contextUsageTimer = setTimeout(async () => {
    contextUsageTimer = null;
    const version = contextUsageVersion;
    if (!book() || composing) return;
    contextDirty = false; contextInFlight = true;
    try {
      const usage = await api.contextUsage({ novelId: activeId, sessionId: activeSessionId, documentId, draft: $('#prompt').value });
      if (version !== contextUsageVersion) return;
      if (!usage) { $('#context-usage').hidden = true; return; }
      const { inputTokens, outputTokens, windowTokens } = usage;
      const known = Number.isFinite(inputTokens), percent = known ? inputTokens / windowTokens * 100 : 0;
      const fmt = n => n.toLocaleString('en-US');
      const label = known ? `上下文 ${percent.toFixed(1)}%` : '上下文 —';
      let details = known ? `${label} · ${fmt(inputTokens)} / ${fmt(windowTokens)} Token（SDK 估算）` : '上下文用量待下次模型响应确认';
      const automatic = usage.automatic ?? state.providers.find(p => p.id === state.selectedProviderId)?.limitMode === 'auto';
      const nearLimit = known && (automatic ? inputTokens : inputTokens + outputTokens) >= windowTokens * 0.9;
      details += `\n包含系统提示、对话、工具及待发送草稿。使用模型已报告用量与 SDK 增量估算。本次输出预算最多 ${fmt(outputTokens)} Token。实际用量以模型服务端为准。`;
      if (usage.totals) {
        const total = usage.totals;
        details += `\n写作会话累计已报告消耗 ${fmt(total.total)} Token（未缓存输入 ${fmt(total.input)}，输出 ${fmt(total.output)}，缓存读取 ${fmt(total.cacheRead)}，缓存写入 ${fmt(total.cacheWrite)}）。包含历史分支，不含自动命名和连接测试，与当前上下文占用分别统计。`;
        if (usage.incompleteResponses) details += `\n有 ${usage.incompleteResponses} 次响应未记录完整用量，累计值可能不完整。`;
      }
      showContextUsage(label, details, percent, nearLimit);
    } catch {
      if (version === contextUsageVersion) showContextUsage('上下文 —', '上下文用量暂不可用');
    } finally {
      contextInFlight = false;
      if (contextDirty && !composing) updateContextUsage();
    }
  }, event?.type === 'input' ? 250 : 120);
}
$('#prompt').addEventListener('input', updateContextUsage);
$('#prompt').addEventListener('compositionstart', () => { composing = true; ++contextUsageVersion; clearTimeout(contextUsageTimer); contextUsageTimer = null; });
$('#prompt').addEventListener('compositionend', () => { composing = false; updateContextUsage({ type: 'input' }); });
function render() {
  renderBooks();
  $('.main').hidden = !book(); $('#empty-library').hidden = !!book();
  if (!book()) { $('#prompt').value = ''; return; }
  renderMessages(); renderDocument(); $('#current-title').textContent = book().title; $('#current-title').title = book().title;
  const provider = state.providers.find(p => p.id === state.selectedProviderId);
  $('#model-select').innerHTML = '<span class="model-select-label">' + escapeHTML(provider ? provider.name : '连接 AI 模型') + '</span>' + ImagineDropdown.chevron;
  $('#session-name').textContent = book().sessions.find(s => s.id === activeSessionId)?.title || '创作对话';
  $('#session-name').title = $('#session-name').textContent; $('#model-select').title = provider ? provider.name : '连接 AI 模型';
  const run = sessionRunning(); $('#send').classList.toggle('running', !!run); $('#send').setAttribute('aria-label', run ? '停止生成' : '发送消息');
  $('#delete-book').disabled = !!running();
  const readOnly = sessionReadOnly();
  $('#chat-form').hidden = readOnly;
  const editing = !!currentMessageEdit();
  $('#archived-session').hidden = !readOnly; $('#prompt').disabled = readOnly || editing;
  $('#send').disabled = readOnly || editing || (!!running() && !run);
  $('#send').title = editing ? '请先完成或取消上方消息的编辑' : running() && !run ? '本作品的另一段对话正在生成，请等待完成或切回该对话停止' : '';
  $('#session-busy-note').hidden = !running() || !!run;
  $('#save-state').textContent = book().storageError ? '作品记录同步异常' : run ? '正在生成' : '本地已保存'; $('#save-state').title = book().storageError || book().projectPath;
  updateContextUsage();
}
function editSentMessage(messageId) {
  const message = book().messages.filter(m => m.role === 'user' && m.sessionId === activeSessionId).at(-1);
  if (!message || message.id !== messageId || running() || sessionReadOnly()) return;
  const key = activeId + ':' + messageId;
  if (!messageEdits.has(key)) messageEdits.set(key, { novelId: activeId, sessionId: activeSessionId, documentId, messageId,
    originalText: message.text, text: message.text, error: '', submitting: false, composing: false });
  followLatest = false;
  render();
  const input = $('#edit-message-text');
  input.focus({ preventScroll: true }); input.setSelectionRange(input.value.length, input.value.length);
}
function resizeMessageEditor(input) {
  const scrollTop = input.scrollTop;
  input.style.height = '0px'; input.style.height = Math.min(320, Math.max(72, input.scrollHeight + 1)) + 'px';
  input.scrollTop = scrollTop;
}
function resizeVisibleMessageEditor() {
  const input = $('#edit-message-text'); if (!input?.getClientRects().length) return;
  const viewport = captureChatViewport();
  resizeMessageEditor(input); restoreChatViewport(viewport);
}
window.addEventListener('resize', resizeVisibleMessageEditor);
document.addEventListener('imagine:layout-change', resizeVisibleMessageEditor);
function cancelMessageEdit(edit) {
  if (edit.submitting) return;
  messageEdits.delete(edit.novelId + ':' + edit.messageId);
  render();
  $$('[data-edit-message]').find(el => el.dataset.editMessage === edit.messageId)?.focus({ preventScroll: true });
}
function bindInlineMessageEditor() {
  const form = $('#edit-message-form'), edit = form && messageEditFor(form.dataset.editingMessage);
  if (!edit) return;
  const input = $('#edit-message-text'); resizeMessageEditor(input);
  if (form._inlineEditBound) return;
  form._inlineEditBound = true;
  input.oninput = () => {
    edit.text = input.value; edit.error = '';
    $('#edit-message-error').textContent = ''; $('#edit-message-error').hidden = true;
    form.querySelector('[type="submit"]').disabled = edit.submitting || !!running() || !edit.text.trim();
    const viewport = captureChatViewport(input.closest('.message-body'));
    resizeMessageEditor(input); restoreChatViewport(viewport);
  };
  input.addEventListener('compositionstart', () => { edit.composing = true; });
  input.addEventListener('compositionend', () => { edit.composing = false; edit.text = input.value; });
  input.onkeydown = event => {
    if (event.isComposing || edit.composing || event.keyCode === 229) return;
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); cancelMessageEdit(edit); }
    else if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) { event.preventDefault(); event.stopPropagation(); form.requestSubmit(); }
  };
  $('#cancel-edit-message').onclick = () => cancelMessageEdit(edit);
  form.onsubmit = event => { event.preventDefault(); submitMessageEdit(edit); };
}
async function submitMessageEdit(edit) {
  if (edit.submitting || edit.composing || running() || sessionReadOnly() || messageEditFor(edit.messageId) !== edit) return;
  edit.text = $('#edit-message-text').value;
  if (!edit.text.trim()) return;
  edit.submitting = true; edit.error = '';
  const navigation = navigationVersion, key = edit.novelId + ':' + edit.messageId;
  render();
  try {
    await api.send({ novelId: edit.novelId, sessionId: edit.sessionId, documentId: edit.documentId, editMessageId: edit.messageId, text: edit.text });
  } catch (error) {
    edit.submitting = false; edit.error = errorText(error);
    if (activeId === edit.novelId && activeSessionId === edit.sessionId) { render(); $('#edit-message-text')?.focus({ preventScroll: true }); }
    return;
  }
  messageEdits.delete(key);
  try {
    await refresh();
    if (navigation === navigationVersion && activeId === edit.novelId && activeSessionId === edit.sessionId) { renderMessages(true); $('#prompt').focus({ preventScroll: true }); }
  } catch (error) { render(); toast('消息已提交，界面刷新失败：' + errorText(error)); }
}
async function send(retryMessageId) {
  try {
    if (sessionReadOnly()) { toast('此对话已封存，请新建对话继续创作'); return; }
    if (currentMessageEdit()) { $('#edit-message-text')?.focus({ preventScroll: true }); return; }
    if (sessionRunning()) { await api.cancel(activeId); return; }
    if (running()) { toast('本作品的另一段对话正在生成，请等待完成或切回该对话停止'); return; }
    if (!state.selectedProviderId) { settings(); return; }
    const text = $('#prompt').value.trim(); if (!text && !retryMessageId) return;
    const targetNovel = activeId, targetSession = activeSessionId;
    await api.send({ novelId: activeId, sessionId: activeSessionId, documentId: doc()?.id, text, retryMessageId });
    if (!retryMessageId && activeId === targetNovel && activeSessionId === targetSession) { $('#prompt').value = ''; drafts.delete(targetSession); }
    await refresh(); renderMessages(true);
  } catch (error) { toast(errorText(error)); }
}
$('#archive-new-session').onclick = action(async () => {
  const button = $('#archive-new-session'), novelId = activeId; button.disabled = true;
  try { const id = await api.createSession({ novelId }); await switchSession(novelId, id, { selected: true }); $('#prompt').focus(); }
  finally { button.disabled = false; }
});
$('#chat-form').onsubmit = e => { e.preventDefault(); send(); };
$('#prompt').onkeydown = e => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); if (!running()) send(); } };
async function openBook(id) {
  if (!id) return;
  if (activeSessionId) drafts.set(activeSessionId, $('#prompt').value);
  activeId = id; activeSessionId = null; documentId = null;
  await refresh();
}
$('#new-book').onclick = action(async () => openBook(await api.openProject()));
$('#project-files').onclick = () => {
  const b = book();
  modal('作品文件', '其他编辑器保存后，工作稿会自动同步。', `<label class="field">当前保存位置<input readonly value="${escapeHTML(b.projectPath)}" aria-label="当前保存位置"></label><div class="modal-actions"><button class="secondary-btn" id="copy-project-path">复制路径</button><button class="secondary-btn" id="open-project-folder">在 Finder 中打开</button></div><p class="modal-sub">迁移会在所选位置新建同名目录，包含作品文件和对话。原目录作为备份保留。</p><p class="form-error" id="location-error">${escapeHTML(b.storageError || '')}</p><div class="modal-actions"><button class="primary-btn" id="relocate-project" ${running() ? 'disabled' : ''}>迁移保存位置</button></div>`);
  $('#copy-project-path').onclick = action(async () => { await api.copyProjectPath(b.id); toast('路径已复制'); });
  $('#open-project-folder').onclick = action(async () => { const error = await api.openProjectFolder(b.id); if (error) throw new Error(error); });
  $('#relocate-project').onclick = async () => {
    const button = $('#relocate-project'); button.disabled = true;
    try { const dest = await api.relocateProject(b.id); if (dest) { await refresh(); $('#dialog').close(); toast('保存位置已更新，原目录保留为备份'); } }
    catch (e) { $('#location-error').textContent = errorText(e); }
    finally { button.disabled = false; }
  };
};

function showTrash() {
  modal('回收站', '移入回收站的作品会保留正文和对话，可以随时恢复。', state.trash?.length ? state.trash.map(b => `<div class="history-row"><div><b>${escapeHTML(b.title)}</b><small>删除于 ${new Date(b.deletedAt).toLocaleString('zh-CN')}</small></div><button class="secondary-btn" data-restore-book="${b.id}">恢复作品</button></div>`).join('') : '<div class="document-note">回收站是空的。</div>');
  $$('[data-restore-book]').forEach(button => button.onclick = action(async () => {
    button.disabled = true;
    try {
      await api.restoreNovel(button.dataset.restoreBook);
      await openBook(button.dataset.restoreBook);
      $('#dialog').close(); toast('作品已恢复');
    } finally { button.disabled = false; }
  }));
}
$('#sidebar-trash').onclick = showTrash;
$('#empty-restore').onclick = showTrash; $('#empty-create').onclick = () => $('#new-book').click();
$('#delete-book').onclick = () => deleteBookForm(activeId);
function deleteBookForm(novelId) {
  const b = state.novels.find(b => b.id === novelId);
  if (!b || running(novelId)) return;
  modal('删除作品', `将《${b.title}》移入回收站？磁盘文件和对话都会保留，可随时恢复。`, '<div class="modal-actions"><button class="secondary-btn" id="cancel-delete">取消</button><button class="secondary-btn danger-btn" id="confirm-delete">移入回收站</button></div><p class="form-error" id="delete-error"></p>');
  $('#cancel-delete').onclick = () => $('#dialog').close();
  $('#cancel-delete').focus();
  $('#confirm-delete').onclick = async () => {
    const button = $('#confirm-delete'); button.disabled = true;
    try {
      if (novelId === activeId) drafts.set(activeSessionId, $('#prompt').value);
      await api.deleteNovel(novelId);
      collapsedBooks.delete(novelId);
      await refreshQueued();
      $('#dialog').close(); toast('已移入回收站，可随时恢复');
    } catch (error) { $('#delete-error').textContent = errorText(error); button.disabled = false; }
  };
}
$('#rename').onclick = () => {
  modal('重命名小说', '', `<form id="rename-form"><label class="field">小说名称<input id="rename-title" required maxlength="80" value="${escapeHTML(book().title)}"></label><p class="form-error" id="form-error"></p><div class="modal-actions"><button class="primary-btn">保存</button></div></form>`);
  $('#rename-form').onsubmit = async e => { e.preventDefault(); try { await api.renameNovel({ novelId: activeId, title: $('#rename-title').value }); await refresh(); $('#dialog').close(); } catch (error) { $('#form-error').textContent = errorText(error); } };
};
function addChapter() {
  modal('新建章节', '新章节会出现在正文目录中。', '<form id="chapter-form"><label class="field">章节标题<input id="chapter-title" required maxlength="100" placeholder="第二章 · 灯塔守夜人"></label><p class="form-error" id="form-error"></p><div class="modal-actions"><button class="primary-btn">创建章节</button></div></form>');
  $('#chapter-form').onsubmit = async e => { e.preventDefault(); try { documentId = await api.createChapter({ novelId: activeId, title: $('#chapter-title').value }); await refresh(); $('#dialog').close(); } catch (error) { $('#form-error').textContent = errorText(error); } };
}
$('#edit').onclick = () => {
  const d = doc(), novelId = activeId;
  modal('编辑' + labels[d.kind], '保存后立即更新工作稿。', `<input class="editor-title" id="editor-title" aria-label="文档标题" value="${escapeHTML(d.title)}" maxlength="100"><textarea class="edit-textarea" id="editor" aria-label="文档内容" maxlength="200000">${escapeHTML(d.content)}</textarea><p class="form-error" id="edit-error"></p><div class="modal-actions"><button class="primary-btn" id="save-edit">保存修改</button></div>`, true);
  $('#save-edit').onclick = async () => { try { await api.editDocument({ novelId, documentId: d.id, title: $('#editor-title').value, content: $('#editor').value, expectedRevision: d.revision }); await refresh(); $('#dialog').close(); toast('工作稿已保存'); } catch (error) { $('#edit-error').textContent = errorText(error); } };
};
$('#backup').onclick = action(async () => { const file = await api.exportProject(activeId); if (file) toast('完整作品已备份；解压后可用“打开已有作品”恢复'); });
$('#export').onclick = action(async () => { const file = await api.exportNovel(activeId); if (file) toast('小说已导出为 Markdown'); });
ImagineProviders.enableDesktopProviders();
const presets = ImagineProviders.presets;
const reasoningEffortLabels = { low: '低', medium: '中', high: '高', xhigh: '很高', max: '最高' };
let settingsBusy = false, settingsReturnFocus;
function leaveSettings() {
  if (settingsBusy) return;
  ImagineDropdown.close(); $('#settings-page').hidden = true; $('.workspace').hidden = false;
  (settingsReturnFocus?.isConnected ? settingsReturnFocus : $('#settings')).focus();
}
function supportsThinking(provider) {
  return ImagineProviders.capabilities(provider).thinking !== 'unsupported';
}
function renderModelList() {
  const list = $('#provider-library');
  if (!list) return;
  list.innerHTML = state.providers.length ? `<div class="model-list" role="table" aria-label="已接入模型"><div class="model-list-row model-list-head" role="row"><span role="columnheader">模型</span><span role="columnheader">思考模式</span><span role="columnheader">思考强度</span><span role="columnheader">上下文</span><span role="columnheader">操作</span></div>${state.providers.map(p => `<div class="model-list-row" role="row"><div class="model-list-name" role="cell"><strong>${escapeHTML(p.name)}${p.id === state.selectedProviderId ? '<span class="model-current">当前使用</span>' : ''}</strong><small>${escapeHTML(p.model)}</small><small>${p.protocol === 'anthropic' ? 'Anthropic' : 'OpenAI 兼容'}</small></div><div role="cell"><span class="model-feature ${supportsThinking(p) ? 'supported' : ''}">${ImagineProviders.capabilities(p).thinking === 'always' ? '始终开启' : supportsThinking(p) ? '可开关' : '未接入'}</span>${supportsThinking(p) ? `<small>${ImagineProviders.thinkingEnabled(p) ? '已开启' : '已关闭'}</small>` : ''}</div><div role="cell"><span class="model-feature">${ImagineProviders.capabilities(p).reasoningEfforts?.length ? reasoningEffortLabels[ImagineProviders.reasoningEffort(p)] : '暂不可调'}</span></div><div role="cell">${Math.round((p.contextTokens || 512000) / 1000)}K<small>输出 ${Number(p.maxTokens).toLocaleString()}</small></div><div class="model-list-actions" role="cell"><button type="button" class="quiet-btn" data-use-provider="${escapeHTML(p.id)}" ${p.id === state.selectedProviderId ? 'disabled' : ''}>使用</button><button type="button" class="quiet-btn" data-config="${escapeHTML(p.id)}" aria-label="编辑 ${escapeHTML(p.name)}">编辑</button></div></div>`).join('')}</div>` : '<div class="model-list-empty"><h2>还没有接入模型</h2><p>添加一个模型连接，即可开始创作。</p><button class="primary-btn" id="empty-add-model">＋ 添加模型</button></div>';
  list.querySelectorAll('[data-config]').forEach(button => button.onclick = () => modelEditor(button.dataset.config));
  list.querySelectorAll('[data-use-provider]').forEach(button => button.onclick = action(async () => {
    button.disabled = true;
    try { await api.selectProvider(button.dataset.useProvider); await refresh(); renderModelList(); }
    finally { if (button.isConnected) button.disabled = false; }
  }));
  if ($('#empty-add-model')) $('#empty-add-model').onclick = () => modelEditor();
}
function appearanceHTML() {
  const appearance = ImagineAppearance.get();
  const themes = [['dark', '深色', '沉静的墨绿工作台'], ['light', '浅色', '柔和的纸张与浅绿'], ['github-light', 'GitHub Light', '清爽白底、灰色层次与蓝色点缀'], ['github-dark', 'GitHub Dark', '深灰工作台、柔和文字与蓝色点缀'], ['system', '跟随系统', '随设备切换原有深浅主题']];
  return `<section id="appearance-section" hidden><div class="preferences-title"><div><div class="preferences-eyebrow">APPEARANCE</div><h1>外观</h1><p>选择喜欢的界面配色，让阅读更舒适。</p></div></div>
    <fieldset class="appearance-themes"><legend>主题</legend><div class="theme-options">${themes.map(([value, title, detail]) => `<label class="theme-option"><input type="radio" name="appearance-theme" value="${value}" ${appearance.theme === value ? 'checked' : ''}><span class="theme-swatch theme-swatch-${value}" aria-hidden="true"><i></i><i></i><i></i></span><strong>${title}</strong><small>${detail}</small></label>`).join('')}</div></fieldset>
    <div class="appearance-preview"><div class="appearance-preview-label">实时预览</div><div class="appearance-preview-chat prose"><p>窗外的风停了。她合上笔记本，决定从这封未寄出的信开始，讲述那个故事。</p></div><div class="appearance-preview-document"><h2>第一章 · 风的来信</h2><p>文字有自己的呼吸。留一点空白，让故事慢慢展开。</p></div></div>
    <div class="appearance-footer"><p id="appearance-save-status" role="status">修改即时生效，自动保存在这台设备上。</p><button type="button" class="secondary-btn" id="reset-appearance">恢复默认主题</button></div></section>`;
}
function bindAppearance() {
  const reflect = ({ saved, value }) => {
    $$('[name="appearance-theme"]').forEach(input => { input.checked = input.value === value.theme; });
    $('#appearance-save-status').textContent = saved ? '已自动保存，返回创作即可继续使用。' : '当前外观已生效，但无法保存到本机；重启后可能恢复默认。';
    $('#appearance-save-status').classList.toggle('form-error', !saved);
  };
  $$('[name="appearance-theme"]').forEach(input => { input.onchange = () => { if (input.checked) reflect(ImagineAppearance.update({ theme: input.value })); }; });
  $('#reset-appearance').onclick = () => reflect(ImagineAppearance.reset());
}
function settings() {
  if (settingsBusy) return;
  ImagineDropdown.close();
  if ($('#settings-page').hidden) settingsReturnFocus = document.activeElement;
  if ($('#dialog').open) $('#dialog').close();
  $('.workspace').hidden = true; $('#settings-page').hidden = false;
  $('#settings-page').innerHTML = `<aside class="preferences-sidebar" id="preferences-sidebar"><div class="pane-resizer sidebar-resizer" data-resize="sidebar" role="separator" aria-orientation="vertical" aria-label="调整配置侧栏宽度" aria-controls="preferences-sidebar" tabindex="0" title="拖动调整侧栏宽度，双击恢复默认"></div><div class="preferences-brand">imagine<span class="beta">BETA</span></div><button class="preferences-back" id="back-workspace"><span aria-hidden="true">←</span>返回创作</button><div class="preferences-nav-label">配置</div><nav aria-label="配置分类"><button class="preferences-nav active" id="nav-models" aria-current="page"><span>✧</span> 模型与 API</button><button class="preferences-nav" id="nav-appearance"><span>◐</span> 外观</button><button class="preferences-nav" id="nav-storage"><span>▧</span> 本地数据</button></nav><div class="preferences-footnote">配置保存在这台设备上。</div></aside><main class="preferences-main"><header class="preferences-header"><span>配置 <span class="muted">/</span> <span id="preferences-section-name">模型与 API</span></span><span class="preferences-local">本地配置</span></header><div class="preferences-scroll"><section id="models-section"><div class="preferences-title"><div><div class="preferences-eyebrow">MODELS & CONNECTIONS</div><h1>模型与 API</h1><p>管理已接入的模型，选择适合故事的创作伙伴。</p></div><button class="secondary-btn" id="new-config">＋ 添加模型</button></div><div id="provider-library"></div><p class="model-list-note">列表展示当前接入可用的参数；未接入不代表模型本身不支持。密钥加密保存在本机。</p></section>${appearanceHTML()}<section id="storage-section" hidden><div class="preferences-title"><div><div class="preferences-eyebrow">LOCAL DATA</div><h1>本地数据</h1><p>故事与修改记录，保存在你的设备上。</p></div></div><div class="storage-card"><h2>创作数据</h2><p>新作品保存在你选择的位置，Markdown 可用其他编辑器打开。对话记录保存在作品目录的 .imagine 中，并在本机保留恢复副本。旧作品可通过“作品文件”迁移；模型配置保存在应用数据目录。</p><button class="secondary-btn" id="open-folder">打开本地数据文件夹 ↗</button></div><div class="storage-card"><h2>工作稿与备份</h2><p>AI 和手动编辑都会直接保存到作品文件。需要保留副本时，可在作品菜单中选择“备份完整作品”。</p></div></section></div></main>`;
  ImagineLayout.refresh();
  renderModelList();
  bindAppearance();
  $('#back-workspace').onclick = leaveSettings;
  const sections = { models: '模型与 API', appearance: '外观', storage: '本地数据' };
  const showSection = selected => {
    ImagineDropdown.close();
    for (const key of Object.keys(sections)) {
      $('#' + key + '-section').hidden = key !== selected;
      $('#nav-' + key).classList.toggle('active', key === selected);
      $('#nav-' + key).setAttribute('aria-current', key === selected ? 'page' : 'false');
    }
    $('#preferences-section-name').textContent = sections[selected];
    $('.preferences-scroll').scrollTop = 0;
  };
  for (const key of Object.keys(sections)) $('#nav-' + key).onclick = () => showSection(key);
  $('#new-config').onclick = () => modelEditor();
  $('#open-folder').onclick = action(() => api.openDataFolder());
}
function modelEditor(selectedId, preset) {
  if (settingsBusy) return;
  const existing = state.providers.find(p => p.id === selectedId);
  const p = { ...(existing || presets.DeepSeek), ...(preset ? presets[preset] : {}) };
  const returnFocus = document.activeElement;
  modal(existing ? '编辑模型' : '添加模型', '配置连接信息和生成参数，保存后即可用于创作。', `<div class="model-config-form"><div class="settings-section-label">快速填写服务商</div><div class="provider-grid">${Object.keys(presets).map(name => `<button type="button" class="provider" data-preset="${name}" aria-pressed="false">${name}</button>`).join('')}</div><form id="provider-form"><div class="settings-section-label">连接信息</div><div class="field-row"><label class="field">配置名称<input id="provider-name" required maxlength="80" value="${escapeHTML(p.name)}" placeholder="我的写作模型"></label><label class="field">API 协议<select id="provider-protocol"><option value="openai" ${p.protocol === 'openai' ? 'selected' : ''}>OpenAI 兼容</option><option value="anthropic" ${p.protocol === 'anthropic' ? 'selected' : ''}>Anthropic</option></select></label></div><label class="field">API Base URL<input id="provider-url" required type="url" value="${escapeHTML(p.baseUrl)}"><small id="provider-url-help"></small></label><label class="field">API Key<input id="provider-key" type="password" autocomplete="off"><small id="minimax-key-help" hidden>使用 M Plan 请填写套餐管理页的订阅 Key。普通 API Key 会按量计费。</small><small>${state.encryptionAvailable ? '使用系统安全存储加密；密钥仅在请求所选 API 时使用。' : '系统加密不可用，暂不能保存密钥。'}</small></label><div class="token-auto-setting"><label><input type="checkbox" id="provider-auto-limits" checked> 按模型自动匹配 Token 参数</label><p id="provider-limit-help"></p></div><div class="field-row"><label class="field">模型 ID<input id="provider-model" list="model-options" required maxlength="150" value="${escapeHTML(p.model)}" placeholder="服务商提供的完整模型 ID"><datalist id="model-options">${ImagineProviders.modelOptionsFor(p).map(model => `<option value="${escapeHTML(model)}"></option>`).join('')}</datalist></label><label class="field">最大输出 Token<input id="provider-tokens" type="number" min="256" max="1048576" required value="${p.maxTokens}"></label></div><div class="model-discovery"><button type="button" class="secondary-btn" id="fetch-models">获取模型列表</button><p id="model-options-status" role="status"></p></div><label class="field">上下文窗口 Token<input id="provider-context" type="number" min="4096" max="2097152" required value="${p.contextTokens ?? 512000}"><small>自动模式随具体模型匹配，按剩余上下文调整单次输出预算。携带当前对话全部有效历史，按 Token 估算并预留输出空间；超出时提示，不自动截断。请勿超过模型实际支持的窗口。</small></label><div class="thinking-setting"><div><label for="provider-thinking">思考模式</label><p id="thinking-help">开启后，模型先思考再回答，思考过程可在对话中展开查看。</p></div><input type="checkbox" role="switch" id="provider-thinking" aria-label="思考模式" ${p.thinkingEnabled ? 'checked' : ''}></div><label class="field" id="provider-effort-field" hidden>思考强度<select id="provider-effort"></select><small>降低强度可缩短思考时间，减少思考消耗。</small></label><p class="form-error" id="provider-error"></p><p class="form-success" id="provider-success"></p><div class="settings-bottom"><button type="button" id="delete-config" class="quiet-btn danger-btn" ${p.id ? '' : 'disabled'}>删除配置及密钥</button><div class="modal-actions"><button type="button" class="secondary-btn" id="test-provider">保存并测试</button><button type="submit" class="primary-btn" id="save-provider">保存并使用</button></div></div></form></div>`, true);
  $('#dialog').classList.add('model-config-dialog');
  $('#close-dialog').onclick = () => { if (!settingsBusy) $('#dialog').close(); };
  $('#dialog').oncancel = event => { if (settingsBusy) event.preventDefault(); };
  $('#dialog').onclose = () => {
    if ($('#dialog').open) return;
    $('#dialog').classList.remove('model-config-dialog'); $('#dialog-content').replaceChildren(); $('#dialog').oncancel = null; $('#dialog').onclose = null;
    const replacement = [...document.querySelectorAll('[data-config]')].find(button => button.dataset.config === p.id);
    (returnFocus?.isConnected ? returnFocus : replacement || $('#new-config'))?.focus();
  };
  $$('[data-preset]').forEach(button => button.onclick = () => modelEditor(p.id, button.dataset.preset));
  const updatePresetSelection = () => {
    const baseUrl = $('#provider-url').value.trim(), protocol = $('#provider-protocol').value;
    const vendor = ImagineProviders.vendorFor({ protocol, baseUrl }, false);
    const miniMax = vendor === 'MiniMax';
    $('#provider-url-help').textContent = miniMax
      ? '国内站使用 api.minimax.cn，海外站使用 api.minimax.io。请保留 /anthropic/v1。'
      : '填写服务商给出的基础地址，如 https://api.openai.com/v1。本机服务可使用 http://localhost。';
    $('#minimax-key-help').hidden = !miniMax;
    const saved = state.providers.find(item => item.id === p.id);
    const keepKey = saved?.hasKey && saved.protocol === protocol && URL.canParse(baseUrl) && new URL(saved.baseUrl).origin === new URL(baseUrl).origin;
    $('#provider-key').placeholder = keepKey ? '已加密保存，留空保留原密钥' : miniMax ? '填写 M Plan 订阅 Key' : '填写服务商提供的 API Key';
    $$('[data-preset]').forEach(button => {
      const selected = button.dataset.preset === vendor;
      button.classList.toggle('active', selected);
      button.setAttribute('aria-pressed', String(selected));
    });
  };
  $('#provider-url').addEventListener('input', updatePresetSelection);
  updatePresetSelection();
  $('#provider-protocol').onchange = e => { if (['https://api.openai.com/v1', 'https://api.anthropic.com/v1'].includes($('#provider-url').value)) $('#provider-url').value = e.target.value === 'anthropic' ? 'https://api.anthropic.com/v1' : 'https://api.openai.com/v1'; updatePresetSelection(); };
  const form = $('#provider-form'), fetchButton = $('#fetch-models'), modelList = $('#model-options'), modelStatus = $('#model-options-status');
  let modelRequest = 0, fetchingModels = false;
  const connection = () => ({ id: p.id, protocol: $('#provider-protocol').value, baseUrl: $('#provider-url').value.trim(), apiKey: $('#provider-key').value });
  const discoveryButton = () => { fetchButton.disabled = settingsBusy || fetchingModels; fetchButton.textContent = fetchingModels ? '正在获取…' : '获取模型列表'; };
  const setOptions = models => { ImagineDropdown.close(); modelList.replaceChildren(...models.map(model => new Option(model, model))); };
  const resetModelOptions = () => {
    modelRequest++; fetchingModels = false; discoveryButton();
    const current = connection(), vendor = ImagineProviders.vendorFor(current);
    setOptions(ImagineProviders.modelOptionsFor(current));
    modelStatus.classList.remove('form-error');
    modelStatus.textContent = vendor ? `当前显示 ${vendor} 的预置模型。填写密钥后可获取最新列表，也可手动输入。` : '可从当前 API 获取模型列表，也可手动输入模型 ID。';
  };
  for (const id of ['#provider-url', '#provider-key']) $(id).addEventListener('input', resetModelOptions);
  $('#provider-protocol').addEventListener('change', resetModelOptions);
  resetModelOptions();
  fetchButton.onclick = async () => {
    if (settingsBusy || fetchingModels) return;
    const request = ++modelRequest, input = connection(), identity = JSON.stringify(input);
    const current = () => form.isConnected && $('#dialog').open && request === modelRequest && identity === JSON.stringify(connection());
    fetchingModels = true; discoveryButton(); modelStatus.classList.remove('form-error'); modelStatus.textContent = '正在从当前 API 获取模型列表…';
    try {
      const result = await api.listProviderModels(input);
      if (!current()) return;
      setOptions(result.models);
      modelStatus.textContent = result.models.length ? `已从当前 API 获取 ${result.models.length} 个模型。打开模型 ID 下拉框选择，当前输入保持不变。` : '当前 API 返回了空列表，可手动填写模型 ID。';
    } catch (error) {
      if (!current()) return;
      modelStatus.classList.add('form-error'); modelStatus.textContent = errorText(error) + '。保留原有选项，可继续手动输入。';
    } finally {
      if (form.isConnected && request === modelRequest) { fetchingModels = false; discoveryButton(); }
    }
  };
  let manualLimits = p.limitMode === 'manual';
  let lastLimitIdentity;
  const updateModelLimits = () => {
    const current = { protocol: $('#provider-protocol').value, baseUrl: $('#provider-url').value, model: $('#provider-model').value };
    const limits = ImagineProviders.limitsFor(current);
    const identity = JSON.stringify(current);
    const toggle = $('#provider-auto-limits');
    toggle.disabled = !limits;
    toggle.checked = !!limits && !manualLimits;
    for (const id of ['#provider-tokens', '#provider-context']) $(id).readOnly = toggle.checked;
    if (toggle.checked) {
      $('#provider-tokens').value = limits.maxTokens;
      $('#provider-context').value = limits.contextTokens;
    } else if (!limits && lastLimitIdentity !== undefined && identity !== lastLimitIdentity && !manualLimits) {
      $('#provider-tokens').value = ''; $('#provider-context').value = '';
    }
    const detail = limits?.outputLimit ? `推荐输出 ${limits.maxTokens.toLocaleString()} Token，手动上限 ${limits.outputLimit.toLocaleString()}，含思考消耗。` : limits?.note;
    $('#provider-limit-help').textContent = limits
      ? (toggle.checked ? '已自动匹配 ' + limits.model + '。' : '已切换为手动预算。') + (detail || '参数依据官方文档。')
      : '未收录此服务地址与型号，请填写该模型的 Token 预算。';
    lastLimitIdentity = identity;
  };
  $('#provider-auto-limits').onchange = () => { manualLimits = !$('#provider-auto-limits').checked; updateModelLimits(); };
  for (const id of ['#provider-model', '#provider-url']) $(id).addEventListener('input', updateModelLimits);
  $('#provider-protocol').addEventListener('change', updateModelLimits);
  updateModelLimits();
  const effort = $('#provider-effort');
  const initialVendor = ImagineProviders.capabilities(existing || p).vendor;
  const updateThinkingSupport = () => {
    const features = ImagineProviders.capabilities({ protocol: $('#provider-protocol').value, baseUrl: $('#provider-url').value, model: $('#provider-model').value });
    const mode = features.thinking, adjustable = !!features.reasoningEfforts?.length;
    $('#provider-effort-field').hidden = !adjustable;
    effort.disabled = !adjustable;
    if (adjustable && effort.dataset.vendor !== features.vendor) {
      const options = features.reasoningEfforts;
      effort.replaceChildren(...options.map(value => new Option(reasoningEffortLabels[value], value)));
      const saved = initialVendor === features.vendor ? p.reasoningEffort : undefined;
      effort.value = options.includes(saved) ? saved : features.defaultEffort ?? 'max';
      effort.dataset.vendor = features.vendor;
    }
    effort.dispatchEvent(new Event('change'));
    $('#provider-thinking').disabled = mode !== 'toggle';
    if (mode === 'always') $('#provider-thinking').checked = true;
    if (mode === 'unsupported') $('#provider-thinking').checked = false;
    $('#thinking-help').textContent = mode === 'always' ? (adjustable ? '此型号始终开启思考，可在下方调整思考强度。' : '此型号始终开启思考，使用服务商默认思考强度。') : mode === 'toggle' ? '可开关思考模式；当前接入暂不提供思考强度调节。' : '当前接入尚未提供此模型的思考参数控制。';
  };
  $('#provider-model').addEventListener('input', updateThinkingSupport); $('#provider-url').addEventListener('input', updateThinkingSupport); $('#provider-protocol').addEventListener('change', updateThinkingSupport); updateThinkingSupport();
  const save = async test => {
    if (settingsBusy || !$('#provider-form').reportValidity()) return;
    const input = { id: p.id, name: $('#provider-name').value, protocol: $('#provider-protocol').value, baseUrl: $('#provider-url').value, apiKey: $('#provider-key').value, model: $('#provider-model').value, limitMode: $('#provider-auto-limits').checked ? 'auto' : 'manual', maxTokens: Number($('#provider-tokens').value), contextTokens: Number($('#provider-context').value), thinkingEnabled: $('#provider-thinking').checked, reasoningEffort: $('#provider-effort').disabled ? undefined : $('#provider-effort').value };
    $('#provider-error').textContent = ''; $('#provider-success').textContent = test ? '正在保存并测试连接…' : '正在保存…'; settingsBusy = true;
    const controls = [...$('#dialog').querySelectorAll('button,input,select')]; const disabled = controls.map(el => el.disabled); controls.forEach(el => el.disabled = true);
    let savedId;
    try {
      savedId = await api.saveProvider(input); p.id = savedId; $('#provider-key').value = ''; resetModelOptions(); await refresh(); updatePresetSelection(); renderModelList();
      if (test) {
        await api.testProvider(savedId); $('#provider-success').textContent = '连接成功，配置已保存并设为当前模型。';
      } else { $('#dialog').close(); toast('模型已保存并设为当前模型'); }
    } catch (error) {
      $('#provider-error').textContent = (savedId ? '配置已保存，连接测试失败：' : '') + errorText(error); $('#provider-success').textContent = '';
    } finally {
      settingsBusy = false; controls.forEach((el, i) => { if (el.isConnected) el.disabled = disabled[i]; });
      if (form.isConnected) discoveryButton();
      if (p.id && $('#delete-config')) $('#delete-config').disabled = false;
      if ($('#provider-thinking')) updateThinkingSupport();
    }
  };
  $('#provider-form').onsubmit = e => { e.preventDefault(); save(false); }; $('#test-provider').onclick = () => save(true);
  $('#delete-config').onclick = action(async () => {
    if (settingsBusy) return;
    await api.deleteProvider(p.id); await refresh(); renderModelList(); $('#dialog').close(); toast('模型配置及密钥已移除');
  });
  $('#provider-name').focus();
}

$('#dialog').addEventListener('close', () => ImagineDropdown.close());
$('#settings').onclick = () => settings();
let modelSwitchPending = false;
function closeModelMenu() {
  $('#model-menu').hidePopover();
  $('#model-select').setAttribute('aria-expanded', 'false');
}
function openModelMenu() {
  const menu = $('#model-menu'), trigger = $('#model-select');
  if (menu.matches(':popover-open')) { closeModelMenu(); return; }
  if (modelSwitchPending || !state) return;
  ImagineDropdown.close();
  menu.innerHTML = `<div class="model-menu-heading" role="presentation">选择模型</div><div class="model-menu-options" role="group" aria-label="已配置的模型">${state.providers.length ? state.providers.map(p => `<button type="button" role="menuitemradio" aria-checked="${p.id === state.selectedProviderId}" data-provider-id="${escapeHTML(p.id)}"><span class="model-menu-copy"><strong>${escapeHTML(p.name)}</strong><small>${escapeHTML(p.model)}</small></span><span class="model-menu-check" aria-hidden="true">${p.id === state.selectedProviderId ? '✓' : ''}</span></button>`).join('') : '<p class="model-menu-empty" role="presentation">暂无已配置的模型</p>'}</div><button type="button" role="menuitem" id="manage-models">＋ 管理模型</button>`;
  menu.querySelectorAll('[data-provider-id]').forEach(button => button.onclick = action(async () => {
    if (modelSwitchPending) return;
    const id = button.dataset.providerId;
    closeModelMenu(); trigger.focus();
    if (id === state.selectedProviderId) return;
    modelSwitchPending = true; trigger.disabled = true;
    try { await api.selectProvider(id); await refresh(); }
    finally { modelSwitchPending = false; trigger.disabled = false; }
  }));
  $('#manage-models').onclick = () => { closeModelMenu(); trigger.focus(); settings(); };
  const rect = trigger.getBoundingClientRect();
  menu.style.width = Math.min(300, innerWidth - 24) + 'px';
  menu.style.maxHeight = Math.max(60, rect.top - 20) + 'px';
  menu.showPopover();
  menu.style.left = Math.max(12, Math.min(rect.right - menu.offsetWidth, innerWidth - menu.offsetWidth - 12)) + 'px';
  menu.style.top = Math.max(12, rect.top - menu.offsetHeight - 8) + 'px';
  trigger.setAttribute('aria-expanded', 'true');
  (menu.querySelector('[aria-checked="true"]') || menu.querySelector('button')).focus({ preventScroll: true });
}
// Native light-dismiss runs before click; retain the pointer-down state to toggle closed.
let modelMenuOpenOnPointerDown = false;
$('#model-select').addEventListener('pointerdown', () => { modelMenuOpenOnPointerDown = $('#model-menu').matches(':popover-open'); });
$('#model-select').onclick = event => {
  const wasOpen = event.detail > 0 && modelMenuOpenOnPointerDown;
  modelMenuOpenOnPointerDown = false;
  if (wasOpen) closeModelMenu(); else openModelMenu();
};
$('#model-select').addEventListener('keydown', event => {
  if (['ArrowUp', 'ArrowDown'].includes(event.key)) { event.preventDefault(); openModelMenu(); }
});
$('#model-menu').addEventListener('toggle', event => $('#model-select').setAttribute('aria-expanded', String(event.newState === 'open')));
$('#model-menu').addEventListener('keydown', event => {
  if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closeModelMenu(); $('#model-select').focus(); return; }
  const buttons = [...$('#model-menu').querySelectorAll('button')], index = buttons.indexOf(document.activeElement);
  if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
    event.preventDefault();
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : (index + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length;
    buttons[next].focus();
  }
});
$('#model-menu').addEventListener('focusout', event => {
  if (event.relatedTarget && !$('#model-menu').contains(event.relatedTarget) && event.relatedTarget !== $('#model-select')) closeModelMenu();
});
window.addEventListener('resize', closeModelMenu);
document.addEventListener('imagine:layout-change', () => { ImagineDropdown.close(); closeSessionMenu(); closeFileMenu(); closeModelMenu(); });
$('#project-menu').addEventListener('click', event => { if (event.target.closest('button')) $('#project-menu').hidePopover(); });
let panelChatViewport = null, panelDocumentViewport = null;
function changePanelLayout(change) {
  const chat = $('#chat-panel'), preview = $('#preview-panel'), documentScroll = $('#document-scroll');
  if (chat.getClientRects().length) panelChatViewport = { sessionId: activeSessionId, viewport: captureChatViewport() };
  if (preview.getClientRects().length) panelDocumentViewport = { key: documentRenderKey, top: documentScroll.scrollTop };
  change();
  document.dispatchEvent(new Event('imagine:layout-change'));
  if (chat.getClientRects().length && panelChatViewport?.sessionId === activeSessionId) {
    followLatest = panelChatViewport.viewport.following;
    restoreChatViewport(panelChatViewport.viewport);
  }
  if (preview.getClientRects().length && panelDocumentViewport?.key === documentRenderKey) {
    documentScroll.scrollTo({ top: panelDocumentViewport.top, behavior: 'instant' });
  }
  const focused = $('.workspace').classList.contains('focus-mode');
  $('#focus').setAttribute('aria-pressed', String(focused));
  $('#focus').setAttribute('aria-label', focused ? '退出专注阅读' : '专注阅读');
  $('#focus').title = focused ? '退出专注阅读' : '专注阅读';
}
function selectMobilePane(preview) {
  $('.workspace').classList.toggle('show-preview', preview);
  $$('[data-pane]').forEach(button => {
    const selected = (button.dataset.pane === 'preview') === preview;
    button.classList.toggle('active', selected);
    button.setAttribute('aria-pressed', String(selected));
  });
}
function setPreviewOpen(open, focus = true) {
  changePanelLayout(() => {
    if (!open) $('.workspace').classList.remove('focus-mode');
    selectMobilePane(open);
    ImagineLayout.setPreviewOpen(open);
  });
  if (focus) $(open ? '#document-picker' : '#open-preview').focus({ preventScroll: true });
}
function setFocusMode(focused) {
  changePanelLayout(() => {
    if (focused) { ImagineLayout.setPreviewOpen(true); selectMobilePane(true); }
    $('.workspace').classList.toggle('focus-mode', focused);
  });
}
$('#close-preview').onclick = () => setPreviewOpen(false);
$('#open-preview').onclick = () => setPreviewOpen(true);
$('#focus').onclick = () => setFocusMode(!$('.workspace').classList.contains('focus-mode'));
$('#menu').onclick = () => $('#sidebar').classList.toggle('open');
$$('[data-pane]').forEach(button => button.onclick = () => {
  if (button.dataset.pane === 'preview') setPreviewOpen(true, false);
  else changePanelLayout(() => { $('.workspace').classList.remove('focus-mode'); selectMobilePane(false); });
});
document.addEventListener('keydown', e => { if (e.key === 'Escape') { if ($('.workspace').classList.contains('focus-mode')) setFocusMode(false); $('#sidebar').classList.remove('open'); } if ($('#settings-page').hidden && (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'n') { e.preventDefault(); $('#new-book').click(); } });
// Disclosure clicks are local reading actions. Preserve the clicked heading,
// including while an asynchronous detail load or a model event updates it.
$('#messages').addEventListener('click', event => {
  const summary = event.target.closest('summary');
  const details = summary?.parentElement;
  if (!details?.matches('[data-activity], [data-activity-group]')) return;
  event.preventDefault();
  toggleActivity(details, !details.open, summary);
});
const jumpToLatest = document.createElement('button');
jumpToLatest.id = 'jump-to-latest'; jumpToLatest.type = 'button'; jumpToLatest.textContent = '回到底部 ↓'; jumpToLatest.hidden = true;
$('#chat-panel').append(jumpToLatest);
jumpToLatest.onclick = () => { followLatest = true; setChatScroll($('#chat-scroll').scrollHeight); };
$('#chat-scroll').addEventListener('scroll', () => {
  const top = $('#chat-scroll').scrollTop;
  if (Math.abs(top - expectedChatScroll) > .5) followLatest = chatAtBottom();
  expectedChatScroll = top; updateChatScrollButton();
}, { passive: true });
$('#chat-scroll').addEventListener('wheel', event => { if (event.deltaY < 0) { followLatest = false; updateChatScrollButton(); } }, { passive: true });
// Resizing a panel or loading details can change the bottom after rendering.
// Keep following only for readers who have chosen to stay at the latest reply.
const chatResizeObserver = new ResizeObserver(() => {
  const scroll = $('#chat-scroll');
  if (followLatest && scroll.getClientRects().length) setChatScroll(scroll.scrollHeight);
  else updateChatScrollButton();
});
chatResizeObserver.observe($('#chat-scroll'));
chatResizeObserver.observe($('#messages'));
let streamPaintTimer, streamContextTimer;
function queueStreamPaint() {
  if (!streamContextTimer) streamContextTimer = setTimeout(() => { streamContextTimer = null; updateContextUsage(); }, 1000);
  if (streamPaintTimer) return;
  streamPaintTimer = setTimeout(() => {
    streamPaintTimer = null;
    const live = sessionRunning(); if (!live) return;
    const viewport = captureChatViewport();
    if (!$('#activity-status') || (live.text && !$('#stream-text')) || (live.reasoning && !$('#live-thinking'))) renderMessages();
    const text = $('#stream-text'), thought = $('#live-thinking-text');
    if (text && live.text) { text.hidden = false; patchMessageHTML(text, ImagineMarkdown.render(live.text)); }
    if (thought?.closest('details')?.open) patchMessageHTML(thought, ImagineMarkdown.render(live.reasoning || ''));
    if (live.text) $('#live-thinking > summary .activity-state')?.remove();
    if ($('#activity-status')) $('#activity-status').textContent = live.text ? '正在回复' : '正在思考';
    restoreChatViewport(viewport);
  }, 50);
}
if (!api) { document.body.innerHTML = '<div class="loading-screen">请通过 Imagine 桌面应用打开。</div>'; }
else {
  api.onEvent(event => {
    if (!['delta', 'reasoning', 'phase'].includes(event.type)) updateContextUsage();
    if (event.type === 'session-renamed') {
      const session = state?.novels.find(b => b.id === event.novelId)?.sessions.find(s => s.id === event.sessionId);
      if (session) { session.title = event.title; renderBooks(); if (event.novelId === activeId && event.sessionId === activeSessionId) { $('#session-name').textContent = event.title; $('#session-name').title = event.title; } }
    } else if (event.type === 'files-changed') { refreshQueued().catch(error => toast(errorText(error)));
    } else if (event.type === 'files-error') { refreshQueued().catch(() => {}); toast(event.message);
    } else if (event.type === 'round' || event.type === 'phase') {
      const run = state?.runs.find(r => r.id === event.runId); if (run) { run.round = event.round; run.phase = event.phase; if (event.type === 'round') { run.text = ''; run.reasoning = ''; } }
      if (event.novelId === activeId && event.sessionId === activeSessionId) {
        if (event.type === 'round' || !$('#activity-status')) renderMessages();
        else $('#activity-status').textContent = event.phase || '正在处理';
      }
    } else if (event.type === 'tool-start' || event.type === 'tool-end') {
      const run = state?.runs.find(r => r.id === event.runId);
      if (run) run.activeToolCallId = event.type === 'tool-start' ? event.callId : null;
      if (event.novelId === activeId && event.sessionId === activeSessionId) renderMessages();
    } else if (event.type === 'step') {
      refreshQueued().catch(error => toast(errorText(error)));
    } else if (event.type === 'reasoning') {
      const run = state?.runs.find(r => r.id === event.runId); if (run) run.reasoning = (run.reasoning || '') + event.delta;
      if (run && event.novelId === activeId && event.sessionId === activeSessionId) {
        queueStreamPaint();
      }
    } else if (event.type === 'tool') {
      if ((event.novelId === activeId && event.sessionId === activeSessionId) && event.documentId) { documentId = event.documentId; }
      refreshQueued().then(() => { if ((event.novelId === activeId && event.sessionId === activeSessionId) && event.documentId) toast('文件已保存'); }).catch(error => toast(errorText(error)));
    } else if (event.type === 'delta') {
      const run = state?.runs.find(r => r.id === event.runId); if (run) run.text += event.delta;
      if ((event.novelId === activeId && event.sessionId === activeSessionId) && run) {
        queueStreamPaint();
      }
    } else if (event.type === 'idle') {
      refreshQueued().catch(error => toast(errorText(error)));
    } else if (event.type === 'done') {
      if ((event.novelId === activeId && event.sessionId === activeSessionId) && event.documentId) documentId = event.documentId;
      refreshQueued().then(() => { if ((event.novelId === activeId && event.sessionId === activeSessionId) && event.documentId) { $('#document-scroll').classList.remove('updated'); void $('#document-scroll').offsetWidth; $('#document-scroll').classList.add('updated'); toast('文件已保存'); } }).catch(error => toast(errorText(error)));
    } else if (event.type === 'error' && (event.novelId === activeId && event.sessionId === activeSessionId)) toast(event.message);
  });
  refresh().catch(error => { document.body.innerHTML = '<div class="loading-screen">无法加载小说：' + escapeHTML(errorText(error)) + '</div>'; });
}
