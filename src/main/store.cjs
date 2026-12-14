'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID: uuid } = require('node:crypto');
const { ProjectFiles, normalizePath, docPath, fileKind, atomicWrite } = require('./project-files.cjs');
const { searchProject, readRange } = require('./search.cjs');
const { Immer, isDraft, current } = require('immer');
const { StateDatabase } = require('./state-database.cjs');
const immutable = new Immer({ autoFreeze: false });
const clone = value => structuredClone(value);
const fail = message => { throw new Error(message); };
const { BaseStore, initialState, string, novel, document } = require('../shared/domain.cjs');
function archiveLegacySessions(book) {
  for (const session of book.sessions) if (session.engine !== 'pi') {
    session.engine ||= 'legacy';
    session.archivedAt ||= new Date().toISOString();
    session.archiveReason ||= 'legacy-agent';
  }
}
class Store extends BaseStore {
  constructor(directory) {
    super();
    this.file = path.join(directory, 'library.json');
    this.journal = path.join(directory, 'file-transaction.json');
    this.projects = new ProjectFiles(directory);
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    this.database = new StateDatabase(path.join(directory, 'library.sqlite'));
    this.projectDatabases = new Map(); this.contextVersions = new Map(); this.contextEpoch = 0; this.viewVersions = new WeakMap(); this.viewSerial = 0; this.fileCache = new Map();
    if (this.database.hasState()) this.state = this.database.load();
    else if (fs.existsSync(this.file)) {
      try { this.state = JSON.parse(fs.readFileSync(this.file, 'utf8')); }
      catch { fail(`小说数据无法读取。原文件未改动，请检查备份：${this.file}.bak`); }
      if (this.state.schemaVersion !== 1 || !Array.isArray(this.state.novels) || !Array.isArray(this.state.providers)) fail('数据版本不兼容，未覆盖原文件。');
      if (!fs.existsSync(this.file + '.pre-sqlite.bak')) fs.copyFileSync(this.file, this.file + '.pre-sqlite.bak', fs.constants.COPYFILE_EXCL);
      this.persist(this.state);
    } else {
      this.state = initialState();
      for (const b of this.state.novels) for (const session of b.sessions) session.engine = 'pi';
      this.persist(this.state);
    }
    for (const b of this.state.novels) if (b.projectPath) this.projects.roots.set(b.id, b.projectPath);
    this.projectErrors = new Map(); this.syncErrors = new Map();
    this.recoverFiles();
    this.migrateProjects();
    if (this.state.novels.some(b => !b.sessions?.length)) this.transact(state => {
      for (const b of state.novels) if (!b.sessions?.length) {
        const session = { id: uuid(), title: '创作讨论', createdAt: b.createdAt || new Date().toISOString() };
        b.sessions = [session]; b.activeSessionId = session.id;
        for (const m of b.messages) m.sessionId = session.id;
        for (const run of b.agentRuns || []) run.sessionId = session.id;
      }
    });
    if (this.state.novels.some(b => b.sessions.some(s => s.engine !== 'pi' && !s.archivedAt))) {
      this.transact(state => { for (const b of state.novels) archiveLegacySessions(b); });
    }
    // A killed process cannot resume an in-flight network stream.
    if (this.state.novels.some(b => b.messages.some(m => m.status === 'running'))) this.transact(state => {
      for (const b of state.novels) for (const m of b.messages) if (m.status === 'running') {
        m.status = 'interrupted';
        const archived = b.sessions.find(s => s.id === m.sessionId)?.archivedAt;
        m.error = archived ? '上次生成被中断；旧对话已封存，已完成的文件修改保留。' : '上次生成被中断；已完成的文件修改保留，可继续执行。';
      }
    });
    const selections = this.database.readUi('activeSessions') || {};
    for (const b of this.state.novels) if (b.sessions.some(s => s.id === selections[b.id])) b.activeSessionId = selections[b.id];
    this.saveProjectMetadata();
    // Old applications must fail closed instead of reopening a stale JSON copy.
    const marker = JSON.stringify({ schemaVersion: 2, storage: 'library.sqlite' });
    if (!fs.existsSync(this.file) || fs.readFileSync(this.file, 'utf8') !== marker) atomicWrite(this.file, marker);
  }
  newSession(title, titleSource) { return { ...super.newSession(title, titleSource), engine: 'pi' }; }
  assertSessionWritable(novelId, sessionId = this.activeSession(novelId)) {
    const session = this.book(this.state, novelId).sessions.find(s => s.id === sessionId);
    if (!session) fail('找不到对话');
    if (session.engine !== 'pi' || session.archivedAt) fail('此对话已封存，仅供查看。请新建对话继续创作。');
    return session;
  }
  startMessage(input) { this.assertSessionWritable(input.novelId, input.sessionId); return super.startMessage(input); }
  renameSession(input) { this.assertSessionWritable(input.novelId, input.sessionId); return super.renameSession(input); }
  persist(state, previous = null) {
    this.database.commit(state, previous);
    if (!previous) { this.contextVersions?.clear(); this.contextEpoch++; }
  }
  recoverFiles() {
    if (!fs.existsSync(this.journal)) return;
    const journal = JSON.parse(fs.readFileSync(this.journal, 'utf8'));
    const committed = this.state.fileCommit === journal.id;
    for (const item of journal.files) this.projects.write(item.novelId, item.path, committed ? item.after : item.before);
    fs.unlinkSync(this.journal);
  }
  migrateProjects() {
    if (this.state.fileProjectsVersion === 1) return;
    const next = clone(this.state);
    for (const b of next.novels) {
      b.agentRuns ??= [];
      for (const d of b.documents) { d.path = docPath(d); const disk = this.projects.read(b.id, d.path); if (disk !== null && disk !== d.content) fail('项目迁移发现已有不同文件，未覆盖：' + d.path); this.projects.write(b.id, d.path, d.content); }
      for (const h of b.history) { for (const d of h.snapshot) d.path = docPath(d); for (const c of h.changes) { if (c.before) c.before.path = docPath(c.before); if (c.after) c.after.path = docPath(c.after); } }
    }
    next.fileProjectsVersion = 1; this.persist(next); this.state = next;
  }
  transact(fn, { external = false } = {}) {
    let result;
    const beforeState = this.state;
    const next = immutable.produce(beforeState, draft => {
      result = fn(draft);
      if (result?.then) fail('事务不能等待外部操作');
      if (isDraft(result)) result = current(result);
    });
    if (next === beforeState) return clone(result);
    const files = [];
    if (!external) for (const b of next.novels) {
      const old = this.state.novels.find(n => n.id === b.id);
      if (b.documents === old?.documents) continue;
      const oldFiles = new Map((old?.documents || []).map(d => [docPath(d), d.content]));
      const newFiles = new Map(b.documents.map(d => [docPath(d), d.content]));
      for (const file of new Set([...oldFiles.keys(), ...newFiles.keys()])) {
        const before = oldFiles.get(file) ?? null, after = newFiles.get(file) ?? null;
        if (before === after) continue;
        if (this.projects.read(b.id, file) !== before) fail('文件被外部修改，请重新读取后操作：' + file);
        files.push({ novelId: b.id, path: file, before, after });
      }
    }
    if (!files.length) { this.persist(next, beforeState); this.publish(next, beforeState); return clone(result); }
    const journal = { id: uuid(), files }; next.fileCommit = journal.id;
    atomicWrite(this.journal, JSON.stringify(journal));
    try {
      for (const item of files) this.projects.write(item.novelId, item.path, item.after);
      this.persist(next, beforeState);
    } catch (error) {
      try { for (const item of [...files].reverse()) this.projects.write(item.novelId, item.path, item.before); fs.unlinkSync(this.journal); }
      catch { throw new Error('文件事务恢复未完成，请重启应用恢复。原错误：' + error.message); }
      throw error;
    }
    this.publish(next, beforeState);
    try { fs.unlinkSync(this.journal); } catch { /* Startup will replay the committed journal. */ }
    return clone(result);
  }
  publish(next, previous) {
    this.state = next;
    for (const b of next.novels) {
      const old = previous.novels.find(item => item.id === b.id);
      if (b === old) continue;
      const affected = new Set();
      for (const field of ['messages', 'agentRuns', 'sessions']) if (b[field] !== old?.[field]) {
        const prior = new Map((old?.[field] || []).map(item => [item.id || item.messageId, item]));
        for (const item of b[field] || []) {
          const id = item.id || item.messageId;
          if (item !== prior.get(id)) affected.add(item.sessionId || (field === 'sessions' ? item.id : null));
          prior.delete(id);
        }
        for (const item of prior.values()) affected.add(item.sessionId || item.id);
      }
      if (b.title !== old?.title || b.documents !== old?.documents) for (const session of b.sessions || []) affected.add(session.id);
      for (const sessionId of affected) { const key = b.id + ':' + sessionId; this.contextVersions.set(key, (this.contextVersions.get(key) || 0) + 1); }
    }
    this.saveProjectMetadata(previous);
  }
  selectSession({ novelId, sessionId }) {
    const b = this.book(this.state, novelId);
    if (!b.sessions.some(s => s.id === sessionId)) fail('找不到这段对话');
    if (b.activeSessionId === sessionId) return;
    const selections = { ...(this.database.readUi('activeSessions') || {}), [novelId]: sessionId };
    this.database.writeUi('activeSessions', selections);
    this.state = { ...this.state, novels: this.state.novels.map(item => item === b ? { ...b, activeSessionId: sessionId } : item) };
  }
  saveProjectMetadata(previous = null) {
    for (const b of this.state.novels) if (b.projectPath && !b.deletedAt) {
      if (previous?.novels.includes(b) && !this.projectErrors.has(b.id)) continue;
      try {
        const dir = path.join(this.projects.root(b.id), '.imagine'); this.projects.safeDirectory(dir);
        const target = path.join(dir, 'project.json');
        if (fs.existsSync(target) && fs.lstatSync(target).isSymbolicLink()) fail('作品记录不能是符号链接');
        const { projectPath, deletedAt, ...book } = b;
        const databasePath = path.join(dir, 'project.sqlite');
        this.saveProjectDatabase(databasePath, book);
        const marker = JSON.stringify({ version: b.sessions.some(s => s.engine === 'pi') ? 3 : 2, storage: 'project.sqlite' });
        if (!fs.existsSync(target) || fs.readFileSync(target, 'utf8') !== marker) {
          if (fs.existsSync(target) && !fs.existsSync(target + '.v1.bak')) fs.copyFileSync(target, target + '.v1.bak', fs.constants.COPYFILE_EXCL);
          atomicWrite(target, marker);
        }
        this.projectErrors.delete(b.id);
      } catch (e) { this.projectErrors.set(b.id, '作品记录尚未同步到目录（本机记录已保存）：' + e.message); }
    }
  }
  saveProjectDatabase(databasePath, book) {
    let entry = this.projectDatabases.get(book.id);
    if (entry?.path !== databasePath) {
      entry?.db?.close();
      entry = { path: databasePath, db: null, book: null };
      this.projectDatabases.set(book.id, entry);
    }
    entry.db ??= new StateDatabase(databasePath);
    try {
      const previous = entry.book && entry.db.hasState()
        ? { schemaVersion: 1, novels: [entry.book], providers: [] } : null;
      entry.db.commit({ schemaVersion: 1, novels: [book], providers: [] }, previous);
      entry.book = book;
    } finally {
      // An open SQLite handle prevents Windows from moving the project folder.
      if (process.platform === 'win32') {
        entry.db.close();
        entry.db = null;
      }
    }
  }
  getBookRevision(id) { return this.book(this.state, id).revision; }
  invalidateFileCache(id, file) { if (file) this.fileCache.get(id)?.delete(String(file).normalize('NFC')); else this.fileCache.delete(id); }
  contextVersion(id, sessionId) { this.book(this.state, id); return this.contextEpoch + ':' + (this.contextVersions.get(id + ':' + sessionId) || 0); }
  contextSnapshot(id, sessionId) {
    const b = this.book(this.state, id), session = b.sessions.find(s => s.id === sessionId);
    if (!session) fail('找不到对话');
    return clone({ id: b.id, title: b.title, sessions: [session], documents: b.documents.map(d => ({ id: d.id, path: d.path, ...(d.path === 'style.md' ? { content: d.content } : {}) })),
      messages: b.messages.filter(m => m.sessionId === sessionId), agentRuns: (b.agentRuns || []).filter(r => r.sessionId === sessionId || b.messages.some(m => m.id === r.messageId && m.sessionId === sessionId)).map(r => ({ messageId: r.messageId, sessionId: r.sessionId, protocol: r.protocol,
        steps: (r.steps || []).map(s => ({ assistantMessage: s.assistantMessage, calls: s.calls })), receipts: r.receipts })) });
  }
  viewVersion(value) {
    if (!this.viewVersions.has(value)) this.viewVersions.set(value, ++this.viewSerial);
    return this.viewVersions.get(value);
  }
  runView(run, details = false) {
    const thought = step => step.reasoning || step.assistantMessage?.reasoning_content || (Array.isArray(step.assistantMessage?.content) ? step.assistantMessage.content.filter(b => b.type === 'thinking').map(b => b.thinking).join('\n') : '');
    return { messageId: run.messageId, sessionId: run.sessionId, viewVersion: this.viewVersion(run), detailsLoaded: details,
      steps: (run.steps || []).map(step => ({ text: step.text, hasReasoning: !!thought(step), reasoning: details ? thought(step) : '',
        calls: (step.calls || []).map(call => {
          let args = call.arguments;
          if (!details) {
            try { const p = JSON.parse(args); args = JSON.stringify({ file_path: p.file_path, path: p.path, query: p.query, pattern: p.pattern,
              command: typeof p.command === 'string' ? p.command.slice(0, 240) : undefined }); } catch { args = ''; }
          }
          return { id: call.id, name: call.name, arguments: args };
        }) })),
      interruptedThinking: (run.interruptedThinking || []).map(item => typeof item === 'string' ? { text: details ? item : '', hasReasoning: !!item, beforeStep: (run.steps || []).length } : { beforeStep: item.beforeStep, hasReasoning: !!item.text, text: details ? item.text : '' }),
      receipts: Object.fromEntries(Object.entries(run.receipts || {}).map(([id, receipt]) => [id, { success: receipt.success, error: receipt.error, documentId: receipt.documentId }])) };
  }
  publicView({ novelId, sessionId, documentId } = {}) {
    const novels = this.state.novels.filter(b => !b.deletedAt);
    const selected = novels.find(b => b.id === novelId) || novels[0];
    const session = selected?.sessions.find(s => s.id === sessionId) || selected?.sessions.find(s => s.id === selected.activeSessionId) || selected?.sessions[0];
    const document = selected?.documents.find(d => d.id === documentId) || selected?.documents.find(d => d.kind === 'background') || selected?.documents[0];
    return { selectedProviderId: this.state.selectedProviderId,
      selection: { novelId: selected?.id, sessionId: session?.id, documentId: document?.id },
      providers: this.state.providers.map(({ encryptedKey, ...provider }) => ({ ...provider, hasKey: !!encryptedKey })),
      trash: this.state.novels.filter(b => b.deletedAt).map(({ id, title, deletedAt }) => ({ id, title, deletedAt })),
      novels: novels.map(b => ({ id: b.id, title: b.title, genre: b.genre, description: b.description, revision: b.revision, activeSessionId: b.activeSessionId,
        projectPath: b.projectPath || path.join(this.projects.base, b.id), customLocation: this.projects.roots.has(b.id), storageError: this.syncErrors.get(b.id) || this.projectErrors.get(b.id) || null,
        sessions: b.sessions.map(({ id, title, titleSource, createdAt, engine, archivedAt }) => ({ id, title, titleSource, createdAt, engine: engine || 'legacy', archivedAt, readOnly: engine !== 'pi' || !!archivedAt })),
        documents: b === selected ? b.documents.map(d => ({ id: d.id, title: d.title, kind: d.kind, revision: d.revision, path: d.path, ...(d === document ? { content: d.content } : {}) })) : [],
        messages: b === selected ? b.messages.filter(m => m.sessionId === session.id && (!m.changeId || m.text?.trim())).map(m => ({ ...m, viewVersion: this.viewVersion(m) })) : [],
        agentRuns: b === selected ? (b.agentRuns || []).filter(r => r.sessionId === session.id || b.messages.some(m => m.id === r.messageId && m.sessionId === session.id)).map(r => this.runView(r)) : [] })) };
  }
  getRunDetails({ novelId, sessionId, messageId }) {
    const b = this.book(this.state, novelId), message = b.messages.find(m => m.id === messageId && m.sessionId === sessionId);
    const run = message && b.agentRuns?.find(r => r.messageId === messageId);
    if (!run) fail('执行记录已不存在');
    return this.runView(run, true);
  }
  getDocument({ novelId, documentId }) {
    const d = this.book(this.state, novelId).documents.find(d => d.id === documentId);
    if (!d) fail('文档已不存在');
    return clone(d);
  }
  close() { for (const entry of this.projectDatabases.values()) entry.db?.close(); this.projectDatabases.clear(); this.database.close(); }
  publicState() {
    const state = clone(this.state);
    state.trash = state.novels.filter(b => b.deletedAt).map(b => ({ id: b.id, title: b.title, deletedAt: b.deletedAt }));
    state.novels = state.novels.filter(b => !b.deletedAt);
    for (const b of state.novels) { b.projectPath = b.projectPath || path.join(this.projects.base, b.id); b.storageError = this.syncErrors.get(b.id) || this.projectErrors.get(b.id) || null; b.customLocation = this.projects.roots.has(b.id); }
    state.providers = state.providers.map(({ encryptedKey, ...p }) => ({ ...p, hasKey: !!encryptedKey }));
    return state;
  }
  createNovel({ title, genre = '', idea = '', directory }) {
    string(title, '小说名称', 80); string(genre, '类型', 60); string(idea, '灵感', 10000);
    if (!title.trim()) fail('请输入小说名称');
    const b = novel(title.trim(), genre.trim(), idea.trim());
    for (const session of b.sessions) session.engine = 'pi';
    if (directory) {
      b.projectPath = this.newProjectDirectory(directory, title.trim());
      this.projects.roots.set(b.id, b.projectPath);
    }
    try { return this.transact(state => { state.novels.push(b); return b.id; }); }
    catch (e) { this.projects.roots.delete(b.id); throw e; }

  }
  validateDirectory(directory) {
    string(directory, '目录', 4000);
    if (!path.isAbsolute(directory)) fail('请选择绝对目录路径');
    const stat = fs.lstatSync(directory);
    if (!stat.isDirectory() || stat.isSymbolicLink()) fail('请选择普通目录，不能使用符号链接');
    const root = fs.realpathSync(directory);
    for (const b of this.state.novels) {
      const registeredPath = b.projectPath || path.join(this.projects.base, b.id);
      const existing = fs.existsSync(registeredPath) ? fs.realpathSync(registeredPath) : registeredPath;
      if (root === existing || root.startsWith(existing + path.sep) || existing.startsWith(root + path.sep)) fail('此目录与已登记作品重叠，请选择独立目录');
    }
    return root;
  }
  newProjectDirectory(directory, title) {
    // The chosen parent may contain other projects; the new child must be unused.
    string(directory, '目录', 4000);
    if (!path.isAbsolute(directory) || !fs.statSync(directory).isDirectory()) fail('请选择保存目录');
    const name = title.replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').replace(/[. ]+$/, '').trim();
    if (!name || name === '.' || name === '..' || name.startsWith('.')) fail('请使用有效的作品名称');
    const dest = path.join(fs.realpathSync(directory), name);
    if (fs.existsSync(dest)) fail('同名目录已经存在，请更换名称或使用“打开已有作品”');
    fs.mkdirSync(dest, { mode: 0o700 });
    try { this.validateDirectory(dest); } catch (e) { fs.rmdirSync(dest); throw e; }
    return dest;
  }
  openProject(directory) {
    const resolved = fs.realpathSync(directory);
    const registered = this.state.novels.find(b => { const p = b.projectPath || path.join(this.projects.base, b.id); return fs.existsSync(p) && fs.realpathSync(p) === resolved; });
    if (registered) { if (registered.deletedAt) this.restoreNovel(registered.id); this.syncProject(registered.id); return registered.id; }
    const root = this.validateDirectory(directory), metadata = path.join(root, '.imagine', 'project.json');
    let b;
    if (fs.existsSync(path.join(root, '.imagine'))) this.projects.safeDirectory(path.join(root, '.imagine'));
    if (fs.existsSync(metadata)) {
      if (fs.lstatSync(metadata).isSymbolicLink() || fs.statSync(metadata).size > 100000000) fail('作品记录格式不正确');
      const data = JSON.parse(fs.readFileSync(metadata, 'utf8'));
      if ([2, 3].includes(data.version) && data.storage === 'project.sqlite') {
        const databasePath = path.join(root, '.imagine', 'project.sqlite');
        if (!fs.existsSync(databasePath)) fail('作品数据库不存在');
        const source = new StateDatabase(databasePath, { readOnly: true });
        try { const saved = source.load(); if (saved?.novels.length === 1) b = saved.novels[0]; } finally { source.close(); }
      } else if ([1, 3].includes(data.version)) b = data.book;
      if (!b || !/^[a-zA-Z0-9-]+$/.test(b.id) || typeof b.title !== 'string' || !Array.isArray(b.documents) || !Array.isArray(b.sessions) || !b.sessions.length || !Array.isArray(b.messages) || !Array.isArray(b.history)) fail('不支持的作品记录');
      for (const d of [...b.documents, ...b.history.flatMap(h => h.snapshot || [])]) { normalizePath(d.path); string(d.content, '文件内容'); }
      const existing = this.state.novels.find(n => n.id === b.id);
      if (existing && fs.existsSync(existing.projectPath || path.join(this.projects.base, existing.id))) fail('这部作品已登记在另一位置，请使用“迁移保存位置”');
      for (const m of b.messages) if (m.status === 'running') { m.status = 'interrupted'; m.error = '作品重新打开，上一轮生成已中断'; }
      archiveLegacySessions(b);
    } else { b = novel(path.basename(root), ''); b.documents = []; for (const session of b.sessions) session.engine = 'pi'; }
    b.projectPath = root; delete b.deletedAt; this.projects.roots.set(b.id, root);
    try {
      // Import disk content before publishing the project, without writing any manuscripts.
      const imported = [];
      for (const item of this.projects.list(b.id).entries) if (item.type === 'file' && (/\.(md|markdown|txt)$/i.test(item.path) || b.documents.some(d => d.path === item.path))) {
        const content = this.projects.read(b.id, item.path); string(content, '文件内容');
        const d = clone(b.documents.find(d => d.path === item.path) || document(fileKind(item.path), path.basename(item.path).replace(/\.[^.]+$/, '')));
        if (d.content !== content) d.revision = (b.revision || 1) + 1;
        d.path = item.path; d.content = content; imported.push(d);
      }
      if (JSON.stringify(b.documents) !== JSON.stringify(imported)) b.revision++;
      b.documents = imported; b.agentRuns ??= [];
      return this.transact(state => { state.novels = state.novels.filter(n => n.id !== b.id); state.novels.push(b); return b.id; }, { external: true });
    } catch (e) { const old = this.state.novels.find(n => n.id === b.id); old?.projectPath ? this.projects.roots.set(b.id, old.projectPath) : this.projects.roots.delete(b.id); throw e; }
  }
  relocateProject(novelId, directory) {
    this.syncProject(novelId);
    const b = this.getBook(novelId), source = this.projects.root(novelId);
    const dest = this.newProjectDirectory(directory, b.title);
    try {
      const copy = (from, to) => {
        for (const item of fs.readdirSync(from, { withFileTypes: true })) {
          if (item.name === '.imagine') continue;
          if (item.isSymbolicLink()) fail('目录含符号链接，请先移除链接后迁移');
          const target = path.join(to, item.name);
          if (item.isDirectory()) { fs.mkdirSync(target); copy(path.join(from, item.name), target); }
          else if (item.isFile()) fs.copyFileSync(path.join(from, item.name), target, fs.constants.COPYFILE_EXCL);
          else fail('目录包含不支持的特殊文件');
        }
      };
      copy(source, dest);
      // Verify the copied working files before switching the registered location.
      for (const d of b.documents) if (fs.readFileSync(path.join(dest, d.path), 'utf8') !== d.content || this.projects.read(novelId, d.path) !== d.content) fail('迁移期间文件发生变化，请重试');
      const metadataDir = path.join(dest, '.imagine'); fs.mkdirSync(metadataDir, { mode: 0o700 });
      const piMirror = path.join(source, '.imagine', 'pi-sessions');
      if (fs.existsSync(piMirror)) { this.projects.safeDirectory(piMirror); const to = path.join(metadataDir, 'pi-sessions'); fs.mkdirSync(to, { mode: 0o700 }); copy(piMirror, to); }
      const { projectPath, deletedAt, ...portableBook } = b;
      atomicWrite(path.join(metadataDir, 'project.json'), JSON.stringify({ version: 1, book: portableBook }));
      this.projects.roots.set(novelId, dest);
      try { this.transact(state => { this.book(state, novelId).projectPath = dest; }, { external: true }); }
      catch (e) { b.projectPath ? this.projects.roots.set(novelId, source) : this.projects.roots.delete(novelId); throw e; }
      return dest;
    } catch (e) { fs.rmSync(dest, { recursive: true, force: true }); throw e; }
  }
  syncProject(novelId) {
    const b = this.book(this.state, novelId), listing = this.projects.list(novelId), docs = [];
    const known = new Map(b.documents.map(d => [d.path, d])); let changed = false;
    const cache = this.fileCache.get(novelId) || new Map(), nextCache = new Map();
    for (const item of listing.entries) if (known.has(item.path) && item.type !== 'file') fail('已登记文件变为不可读取的路径：' + item.path);
    for (const item of listing.entries) if (item.type === 'file' && (/\.(md|markdown|txt)$/i.test(item.path) || known.has(item.path))) {
      const signature = [item.bytes, item.mtimeMs, item.ctimeMs, item.ino].join(':'), cached = cache.get(item.path);
      let content;
      try { content = cached?.signature === signature ? cached.content : this.projects.read(novelId, item.path); }
      catch (error) { if (known.has(item.path)) throw error; continue; }
      if (content === null) continue;
      if (content.length > 200000) { if (known.has(item.path)) fail('已登记文件超过内容长度限制：' + item.path); continue; }
      nextCache.set(item.path, { signature, content });
      const existing = known.get(item.path);
      if (existing) { if (existing.content !== content) { docs.push({ ...existing, content, revision: b.revision + 1 }); changed = true; } else docs.push(existing); }
      else { const d = document(fileKind(item.path), path.posix.basename(item.path).replace(/\.[^.]+$/, ''), content); d.path = item.path; d.revision = b.revision + 1; docs.push(d); changed = true; }
    }
    // Preserve original document order, appending newly discovered paths.
    const order = new Map(b.documents.map((d, index) => [d.id, index]));
    docs.sort((a, b) => (order.get(a.id) ?? Infinity) - (order.get(b.id) ?? Infinity));
    changed ||= docs.length !== b.documents.length;
    if (changed) this.transact(state => { const target = this.book(state, novelId); target.revision++; target.documents = docs; }, { external: true });
    this.fileCache.set(novelId, nextCache);
    return listing;
  }
  writePiMirror(file, content) {
    if (fs.existsSync(file) && fs.lstatSync(file).isSymbolicLink()) fail('会话备份不能是符号链接');
    atomicWrite(file, content);
  }

}
module.exports = { Store, initialState, string };
