import fs from 'node:fs';
import path from 'node:path';
import { createAgentSession, SessionManager } from '@earendil-works/pi-coding-agent';
import { WRITING_TOOLS, writingResources } from './writing-resources.mjs';
import { modelAdapter } from './pi-models.mjs';
import { contextBudget, pendingTokens, sessionUsage } from './pi-usage.mjs';
export { statelessBudget } from './pi-usage.mjs';
import { writingToolsExtension } from './extensions/writing-tools.mjs';
import { eventBridge, projectSession } from './pi-event-bridge.mjs';
import providers from '../../shared/providers.cjs';

export function sessionDirectory(store, novelId) { return path.join(path.dirname(store.file), 'pi', 'sessions', novelId); }
function validateSessionFile(file) {
  // SDK tolerates malformed lines. Appending to a torn final line would hide
  // later records too, so retain the original and fail closed instead.
  let text, entries;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(fs.readFileSync(file)); entries = text.trimEnd().split('\n').map(line => JSON.parse(line)); }
  catch { throw new Error('Pi 会话文件不完整或损坏，原文件已保留，请从备份恢复'); }
  if (!text.endsWith('\n') || entries[0]?.type !== 'session' || entries[0].version > 3) throw new Error('Pi 会话文件不完整或版本不支持，原文件已保留，请从备份恢复');
}
function sessionPath(store, novelId, meta) {
  if (!meta.piFile || path.basename(meta.piFile) !== meta.piFile || !/\.jsonl$/.test(meta.piFile)) throw new Error('Pi 会话文件关联无效');
  const directory = sessionDirectory(store, novelId);
  store.projects.safeDirectory(directory);
  const file = path.join(directory, meta.piFile);
  if (fs.existsSync(file) && fs.lstatSync(file).isSymbolicLink()) throw new Error('会话文件不能是符号链接');
  return file;
}
function openManager(store, novelId, sessionId) {
  const meta = store.book(store.state, novelId).sessions.find(s => s.id === sessionId);
  if (meta.piFormat && meta.piFormat !== 1) throw new Error('Pi 会话关联版本不支持');
  const cwd = store.projects.root(novelId), dir = sessionDirectory(store, novelId);
  store.projects.safeDirectory(dir);
  if (meta.piFile) {
    const file = sessionPath(store, novelId, meta);
    if (!fs.existsSync(file)) {
      const backup = path.join(cwd, '.imagine', 'pi-sessions', meta.piFile);
      if (fs.existsSync(backup) && !fs.lstatSync(backup).isSymbolicLink()) {
        store.projects.safeDirectory(path.dirname(backup));
        validateSessionFile(backup);
        const saved = SessionManager.open(backup, path.dirname(backup), cwd);
        const ids = new Set(saved.getEntries().map(e => e.id));
        if (store.book(store.state, novelId).messages.some(m => m.sessionId === sessionId && m.piEntryId && !ids.has(m.piEntryId))) throw new Error('作品目录中的会话备份较旧，不能覆盖较新的执行记录');
        fs.copyFileSync(backup, file, fs.constants.COPYFILE_EXCL);
      }
      else if (meta.piHasConversation || store.book(store.state, novelId).messages.some(m => m.sessionId === sessionId && m.piEntryId)) throw new Error('Pi 会话文件缺失，请从备份恢复；不会用展示索引代替模型历史');
      else return SessionManager.create(cwd, dir);
    }
    validateSessionFile(file);
    return SessionManager.open(file, dir, cwd);
  }
  return SessionManager.create(cwd, dir);
}

// A missing tool result is unknown. Never repeat a possibly completed write.
function repairUnfinishedTools(manager) {
  const missing = new Map();
  for (const { message } of manager.getBranch()) {
    if (message?.role === 'assistant' && !['error', 'aborted'].includes(message.stopReason)) {
      for (const call of message.content) if (call.type === 'toolCall') missing.set(call.id, call);
    } else if (message?.role === 'toolResult') missing.delete(message.toolCallId);
  }
  for (const call of missing.values()) {
    manager.appendMessage({ role: 'toolResult', toolCallId: call.id, toolName: call.name, isError: true,
      content: [{ type: 'text', text: '上次运行在此工具结果保存前中断。是否执行未知，没有自动重放；请先读取当前文件确认。' }], timestamp: Date.now() });
  }
}

export function mirrorSession(store, novelId, manager) {
  const file = manager.getSessionFile();
  if (!file || !fs.existsSync(file)) return;
  fs.chmodSync(file, 0o600);
  const dir = path.join(store.projects.root(novelId), '.imagine', 'pi-sessions');
  store.projects.safeDirectory(dir);
  // atomicWrite fsyncs before replacing the mirror. Never copy an active stream.
  store.writePiMirror(path.join(dir, path.basename(file)), fs.readFileSync(file, 'utf8'));
}

export async function rebuildPiSessions(service) {
  for (const b of service.store.state.novels.filter(b => !b.deletedAt)) {
    if (service.runs.has(b.id)) continue;
    const sessions = b.sessions.filter(s => s.engine === 'pi' && s.piFile);
    if (!sessions.length) continue;
    // A process may have exited after a file was saved but before the UI updated.
    try { service.store.syncProject(b.id); }
    catch (error) { service.store.syncErrors.set(b.id, '作品目录同步失败：' + error.message); }
    for (const meta of sessions) {
      try {
        const manager = openManager(service.store, b.id, meta.id);
        repairUnfinishedTools(manager);
        projectSession(service.store, b.id, meta.id, manager);
        mirrorSession(service.store, b.id, manager);
      } catch (error) { service.store.syncErrors.set(b.id, '会话恢复失败：' + error.message); }
    }
  }
}

export async function executePi(service, run, provider, key, input) {
  const { store, limits } = service;
  const notify = (type, extra = {}) => service.emit({ type, novelId: run.novelId, sessionId: run.sessionId, runId: run.id, ...extra });
  const signal = AbortSignal.any([run.controller.signal, AbortSignal.timeout(limits.totalMs)]);
  let session, manager, bridge, failure, completed = false;
  const onAbort = () => { if (session) void session.abort().catch(error => { failure ??= error; }); };
  const stop = error => { failure ??= error; onAbort(); };
  try {
    signal.throwIfAborted(); store.projects.protectMetadata(run.novelId);
    manager = openManager(store, run.novelId, run.sessionId);
    repairUnfinishedTools(manager);
    const meta = store.book(store.state, run.novelId).sessions.find(s => s.id === run.sessionId);
    let style = manager.getEntries().find(e => e.type === 'custom' && e.customType === 'imagine.style')?.data;
    if (!style) { style = { text: meta.styleGuide ?? null }; manager.appendCustomEntry('imagine.style', style); }
    if (input.editMessageId) {
      const previous = manager.getBranch().find(e => e.type === 'custom' && e.customType === 'imagine.turn' && e.data.messageId === input.editMessageId);
      if (!previous) throw new Error('找不到原消息的 Pi 分支，不能编辑重发');
      if (previous.parentId) manager.branch(previous.parentId); else manager.resetLeaf();
    }
    const accepted = store.book(store.state, run.novelId).messages.find(m => m.id === run.messageId);
    const existing = manager.getBranch().some(e => e.type === 'custom' && e.customType === 'imagine.turn' && e.data.messageId === run.messageId);
    if (input.retryMessageId && existing) {
      const branch = manager.getBranch(), start = branch.findLastIndex(e => e.type === 'custom' && e.customType === 'imagine.turn');
      run.roundBase = branch.slice(start).filter(e => e.type === 'message' && e.message.role === 'assistant').length;
      run.previousToolIds = branch.slice(start).filter(e => e.message?.role === 'toolResult').map(e => e.message.toolCallId);
    }
    if (input.retryMessageId && existing) manager.appendCustomEntry('imagine.attempt', { messageId: run.messageId, runId: run.id });
    else manager.appendCustomEntry('imagine.turn', { messageId: run.messageId, runId: run.id, text: accepted.text, context: accepted.context, protocol: provider.protocol });
    store.transact(state => {
      const s = store.book(state, run.novelId).sessions.find(s => s.id === run.sessionId);
      s.styleGuide = style.text;
      s.engine = 'pi'; s.piFormat = 1; s.piSdkVersion = '1.1.0'; s.piId = manager.getSessionId(); s.piFile = path.basename(manager.getSessionFile());
    }, { external: true });
    const agentDir = path.join(path.dirname(store.file), 'pi', 'runtime');
    store.projects.safeDirectory(agentDir);
    const cwd = store.projects.root(run.novelId);
    const resources = await writingResources({ cwd, agentDir, title: store.book(store.state, run.novelId).title, styleGuide: style.text,
      extensions: [writingToolsExtension({ store, run, limits, stop, notify })] });
    const models = await modelAdapter({ agentDir, provider, key, limits, run, notify, signal, generate: service.generate,
      onPartialUsage: (usage, model) => manager.appendUsage('imagine.partial-response', model.provider, model.id, usage, '供应商未返回完整用量'),
      onRequest: () => { if (!store.book(store.state, run.novelId).sessions.find(s => s.id === run.sessionId).piHasConversation) store.transact(state => { store.book(state, run.novelId).sessions.find(s => s.id === run.sessionId).piHasConversation = true; }, { external: true }); } });
    ({ session } = await createAgentSession({ cwd, agentDir, ...resources, ...models,
      sessionManager: manager, tools: WRITING_TOOLS, thinkingLevel: 'off' }));
    session.agent.toolExecution = 'sequential';
    run.piSession = session;
    signal.addEventListener('abort', onAbort, { once: true });
    await session.bindExtensions({ mode: 'sdk', abortHandler: onAbort, onError: event => stop(new Error('写作扩展错误：' + event.error)) });
    bridge = eventBridge({ session, store, run, notify, stop });
    signal.throwIfAborted();
    // A retry is a visible continuation instruction, never a replay of the old
    // tool batch. Pi's public prompt API handles assistant/error tail states.
    await session.prompt(input.retryMessageId && existing
      ? '继续完成上一条用户任务。已经完成的文件修改保留。先核对未知或失败调用涉及的文件，不要重复已完成的修改。'
      : providers.userContent(accepted), { expandPromptTemplates: false });
    await session.waitForIdle();
    signal.throwIfAborted();
    if (failure) throw failure;
    if (!bridge.settled) throw new Error('Agent 尚未完成收尾');
    const last = manager.buildSessionContext().messages.findLast(m => m.role === 'assistant');
    if (!last || last.stopReason !== 'stop') throw new Error(last?.errorMessage || '模型未正常完成回复');
    manager.appendCustomEntry('imagine.outcome', { status: 'done' });
    projectSession(store, run.novelId, run.sessionId, manager);
    mirrorSession(store, run.novelId, manager);
    completed = true; notify('done');
  } catch (error) {
    const status = run.controller.signal.aborted ? 'cancelled' : 'failed';
    const message = (status === 'cancelled' ? '已停止。' : signal.aborted ? '请求超时。' : (failure || error).message + '。') +
      '已写入的文件保留，继续时请先核对当前内容。';
    try {
      if (manager && fs.existsSync(manager.getSessionFile())) { manager.appendCustomEntry('imagine.outcome', { status, error: message }); projectSession(store, run.novelId, run.sessionId, manager); mirrorSession(store, run.novelId, manager); }
      store.failMessage(run.novelId, run.messageId, status, message);
    } catch { notify('error', { message: '本地执行记录保存失败，请检查磁盘空间并从备份恢复' }); }
    notify('error', { message });
  } finally {
    signal.removeEventListener('abort', onAbort); bridge?.unsubscribe(); session?.dispose(); delete run.piSession;
    service.runs.delete(run.novelId); notify('idle');
    if (completed && !run.controller.signal.aborted) void service.nameSession(run, provider, key);
  }
}

export async function piContextUsage(service, input) {
  const { store } = service;
  const b = store.book(store.state, input.novelId), meta = b.sessions.find(s => s.id === input.sessionId);
  const live = service.runs.get(input.novelId)?.sessionId === input.sessionId ? service.runs.get(input.novelId) : null;
  const provider = live?.provider || store.state.providers.find(p => p.id === store.state.selectedProviderId);
  if (!provider) return null;
  const version = store.contextVersion(input.novelId, input.sessionId), key = input.novelId + ':' + input.sessionId;
  const manager = live?.piSession?.sessionManager;
  const revision = manager ? manager.getEntryCount() + ':' + manager.getLeafId() : null;
  service.piContextCache ??= new Map();
  let cached = service.piContextCache.get(key);
  if (!cached || cached.version !== version || cached.provider !== provider || cached.liveId !== live?.id || cached.revision !== revision) {
    let usage, model;
    if (live?.piSession) { usage = sessionUsage(live.piSession); model = live.piSession.model; }
    else {
      const cwd = store.projects.root(input.novelId);
      const source = meta.piFile ? openManager(store, input.novelId, input.sessionId) : null;
      // SDK initialization may append metadata. All preview changes stay in RAM.
      const preview = SessionManager.inMemory(cwd, undefined, source ? structuredClone([source.getHeader(), ...source.getEntries()]) : undefined);
      if (source?.getLeafId()) preview.branch(source.getLeafId());
      else if (source) preview.resetLeaf();
      const savedStyle = source?.getEntries().find(e => e.type === 'custom' && e.customType === 'imagine.style')?.data;
      const style = savedStyle ? savedStyle.text : meta.styleGuide === undefined ? b.documents.find(d => d.path === 'style.md')?.content : meta.styleGuide;
      const agentDir = path.join(path.dirname(store.file), 'pi', 'runtime');
      store.projects.safeDirectory(agentDir);
      const resources = await writingResources({ cwd, agentDir, title: b.title, styleGuide: style });
      let session;
      const models = await modelAdapter({ agentDir, provider, preview: () => { usage = sessionUsage(session); } });
      ({ session } = await createAgentSession({ cwd, agentDir, ...resources, ...models,
        sessionManager: preview, tools: WRITING_TOOLS, thinkingLevel: 'off' }));
      try {
        // Empty user content contributes zero estimated tokens. Measure at the
        // request boundary, before the synthetic response, with all SDK updates.
        await session.prompt('', { expandPromptTemplates: false });
        await session.waitForIdle();
        if (!usage) throw new Error('SDK 未返回上下文统计');
        model = models.model;
      } finally { session.dispose(); }
    }
    cached = { version, provider, liveId: live?.id, revision, usage, model };
    service.piContextCache.set(key, cached);
    if (service.piContextCache.size > 32) service.piContextCache.delete(service.piContextCache.keys().next().value);
  }
  const extra = pendingTokens({ draft: input.draft, documentPath: b.documents.find(d => d.id === input.documentId)?.path, live });
  const tokens = cached.usage.tokens === null ? null : cached.usage.tokens + extra;
  return { ...contextBudget(provider, tokens, cached.model), source: 'pi-sdk', automatic: provider.limitMode === 'auto',
    totals: cached.usage.totals, incompleteResponses: cached.usage.incompleteResponses };
}
