"use strict";
const clone = require("./clone.cjs");
const { MobileStore } = require("./mobile-store.cjs");
const FIELDS = { sessions: "sessions", documents: "documents", messages: "messages", history: "revisions", agentRuns: "runs", messageRevisions: "message_revisions", piEntries: "pi_entries" };
const piSession = require("./mobile-pi-session.cjs");
const nestedRows = new WeakMap();
function entityRows(field, value, owner, index) {
  let cached = nestedRows.get(value);
  if (cached?.field === field && cached.owner === owner && cached.index === index) return cached.rows;
  const id = value.id || value.messageId || `${owner}:branch:${value.editedMessageId}:${value.timestamp}`;
  const rows = [], add = (table, id, position, value) => rows.push({ table, id, owner, position, value });
  if (field === "history") {
    const { snapshot, ...meta } = value;
    add("revisions", id, index, meta);
    if (snapshot !== undefined) add("revision_snapshots", id, index, { snapshot });
  } else if (field === "agentRuns") {
    const { steps, receipts, transcript, ...meta } = value;
    add("runs", id, index, meta);
    (steps || []).forEach((step, i) => add("run_steps", JSON.stringify([id, i]), i, { runId: id, step }));
    Object.entries(receipts || {}).forEach(([callId, receipt], i) => add("tool_receipts", JSON.stringify([id, callId]), i, { runId: id, callId, receipt }));
    (transcript || []).forEach((message, i) => add("run_transcripts", JSON.stringify([id, i]), i, { runId: id, message }));
  } else add(FIELDS[field], id, index, value);
  nestedRows.set(value, { field, owner, index, rows });
  return rows;
}
function flatten(book) {
  const result = [], metadata = { ...book };
  for (const field of Object.keys(FIELDS)) {
    delete metadata[field];
    (book[field] || []).forEach((value, index) => result.push(...entityRows(field, value, book.id, index)));
  }
  result.push({ table: "novels", id: book.id, owner: "", position: 0, value: metadata });
  return result;
}
const keyFor = row => row.table + ":" + row.id;
// Compare references before serializing: immutable tool bodies and snapshots can
// be megabytes, and unchanged rows must never cross the native bridge again.
function equal(a, b) {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every(k => Object.hasOwn(b, k) && equal(a[k], b[k]));
}
class Repository {
  constructor(driver) { this.driver = driver; this.queue = Promise.resolve(); this.cache = new Map(); this.tick = 0; }
  serial(fn) { const next = this.queue.then(fn); this.queue = next.catch(() => {}); return next; }
  invalidate(id) { for (const [key, entry] of this.cache) if (entry.book.id === id) this.cache.delete(key); }
  async open() {
    await this.driver.open();
    const rows = await this.driver.query({ table: "novels" });
    for (const row of rows) {
      // Additive migration. The old rows remain valid until this CAS commit is
      // durable; retry after a crash is safe. No user content is discarded.
      if (!(await this.get("ui_state", "storage:" + row.id))?.splitRecords) {
        const runs = await this.driver.query({ table: "runs", owner: row.id, omit: ["observed", "interruptedThinking"] });
        await this.serial(async () => {
          const meta = (await this.driver.query({ table: "novels", id: row.id }))[0];
          const ops = [{ table: "ui_state", id: "storage:" + row.id, owner: "", position: 0, value: { splitRecords: true } }];
          for (const run of runs) if (run.value.transcript) {
            const full = await this.get("runs", run.id), { transcript, ...value } = full;
            transcript.forEach((message, i) => ops.push({ table: "run_transcripts", id: JSON.stringify([run.id, i]), owner: row.id, position: i, value: { runId: run.id, message } }));
            ops.push({ ...run, value });
          }
          const { messageRevisions, ...value } = meta.value;
          (messageRevisions || []).forEach((v, i) => ops.push(...entityRows("messageRevisions", v, row.id, i)));
          ops.push({ table: "novels", id: row.id, owner: "", position: 0, value });
          await this.driver.commit({ guard: { id: row.id, version: meta.version }, ops });
        });
      }
      const sessions = await this.driver.query({ table: "sessions", owner: row.id });
      if (sessions.some(r => r.value.engine !== 'pi' && !r.value.archivedAt)) await this.mutate(row.id, s => piSession.archiveLegacy(s.state.novels[0]), undefined, { fields: ['sessions'] });
      const running = await this.driver.query({ table: "messages", owner: row.id, status: "running" });
      if (running.length) await this.serial(async () => {
        const current = (await this.driver.query({ table: "novels", id: row.id }))[0];
        await this.driver.commit({ guard: { id: row.id, version: current.version }, ops: running.map(r => ({ ...r, table: "messages", value: { ...r.value, status: "interrupted", error: "上次生成被中断，已完成修改保留。" } })) });
      });
    }
    await this.recoverPi();
  }
  async recoverPi(force = false) {
    for (const row of await this.driver.query({ table: 'novels' })) {
      const sessions = await this.driver.query({ table: 'sessions', owner: row.id });
      for (const {value: meta} of sessions.filter(r => r.value.engine === 'pi' && r.value.piHasConversation && (force || r.value.piNeedsRecovery))) {
        await this.mutate(row.id, s => {
          const b=s.state.novels[0], session=b.sessions.find(x=>x.id===meta.id);
          if (!b.piEntries.length) throw new Error('Pi 会话历史缺失，原数据已保留，请从完整作品包恢复');
          piSession.validateEntries(b.piEntries.map(r=>r.entry));
          piSession.repair(b,session);piSession.project(b,session,false);session.piNeedsRecovery=false;
        }, undefined, { sessionId:meta.id,fields:['sessions','piEntries','messages','agentRuns'] });
      }
    }
  }
  async books() { return (await this.driver.query({ table: "novels" })).map(r => r.value); }
  async snapshot(id) { return this.serial(() => this.book(id)); }
  async view(id, documentId, sessionId, content = true) {
    const b = await this.get("novels", id);
    if (!b) throw new Error("找不到作品");
    const [sessions, documents, history, runs, choice] = await Promise.all([
      this.driver.query({ table: "sessions", owner: id, omit: ["styleGuide"] }),
      this.driver.query({ table: "documents", owner: id, omit: ["content"] }),
      this.driver.query({ table: "revisions", owner: id, omit: ["snapshot", "changes"] }),
      this.driver.query({ table: "runs", owner: id, ...(sessionId ? { sessionId } : {}), omit: ["transcript", "observed", "interruptedThinking"] }),
      this.get("ui_state", "session:" + id),
    ]);
    b.sessions = sessions.map(r => r.value); b.documents = documents.map(r => r.value);
    if (b.sessions.some(s => s.id === choice?.id)) b.activeSessionId = choice.id;
    const selected = b.documents.find(d => d.id === documentId) || b.documents[0];
    if (selected && content) Object.assign(selected, await this.get("documents", selected.id));
    b.history = history.map(r => r.value); b.agentRuns = runs.map(r => r.value); b.messages = [];
    return b;
  }
  async run(id, { transcript = true } = {}) {
    const r = await this.get("runs", id);
    if (!r) throw new Error("执行记录已不存在");
    await this.hydrateRun(r, transcript);
    r.partial = await this.get("drafts", "partial:" + id);
    return r;
  }
  async hydrateRun(r, transcript = true) {
    const id = r.id || r.messageId, prefix = JSON.stringify([id]).slice(0, -1) + ",";
    const [steps, receipts, messages] = await Promise.all([
      this.driver.query({ table: "run_steps", prefix, ...(!transcript ? { omit: ["step.observed"] } : {}) }), this.driver.query({ table: "tool_receipts", prefix, ...(!transcript ? { omit: ["receipt.observation"] } : {}) }),
      transcript ? this.driver.query({ table: "run_transcripts", prefix }) : [],
    ]);
    r.steps = steps.map(s => s.value.step);
    r.receipts = Object.fromEntries(receipts.map(s => [s.value.callId, s.value.receipt]));
    if (transcript) r.transcript = messages.length ? messages.map(s => s.value.message) : r.transcript || [];
  }
  async load(id, options = {}) {
    const { snapshots = false, sessionId, runMessageId, replay = false, fullMessageId, fields = Object.keys(FIELDS) } = options;
    const rows = await this.driver.query({ table: "novels", id });
    if (!rows.length) throw new Error("找不到作品");
    const cacheKey = JSON.stringify([id, sessionId, runMessageId, replay, fullMessageId, fields]);
    const old = this.cache.get(cacheKey);
    if (!snapshots && old?.version === rows[0].version) return old;
    const b = { ...rows[0].value }, positions = new Map();
    for (const f of Object.keys(FIELDS)) b[f] = [];
    await Promise.all(fields.map(async f => {
      const scoped = sessionId && ["messages", "agentRuns", "messageRevisions", "piEntries"].includes(f);
      const values = await this.driver.query({ table: FIELDS[f], owner: id, ...(scoped ? { sessionId } : {}), ...(f === "agentRuns" && (replay || runMessageId) ? { omit: ["transcript", "observed", "interruptedThinking"] } : {}) });
      b[f] = values.filter(r => f !== "agentRuns" || !runMessageId || r.value.messageId === runMessageId).map(r => r.value);
      for (const row of values) positions.set(FIELDS[f] + ":" + row.id, row.position);
    }));
    if (snapshots) {
      const values = new Map((await this.driver.query({ table: "revision_snapshots", owner: id })).map(r => [r.id, r.value.snapshot]));
      for (const h of b.history) h.snapshot = values.get(h.id) || [];
    }
    await Promise.all(b.agentRuns.map(async r => {
      const full = !replay || r.messageId === fullMessageId;
      if (full && (replay || runMessageId)) Object.assign(r, await this.get("runs", r.id || r.messageId));
      await this.hydrateRun(r, full);
    }));
    const result = { book: b, version: rows[0].version, positions, cacheKey };
    if (!snapshots) { this.cache.set(cacheKey, result); if (this.cache.size > 3) this.cache.delete(this.cache.keys().next().value); }
    return result;
  }
  async book(id, options = {}) { const data = await this.load(id, { snapshots: true, ...options }); return { book: structuredClone(data.book), version: data.version }; }
  contextBook(id, sessionId, fullMessageId) { return this.load(id, { sessionId, replay: true, fullMessageId, fields: ["sessions", "documents", "messages", "agentRuns"] }); }
  async messages(id, sessionId, before = Number.MAX_SAFE_INTEGER, limit = 40) {
    const rows = await this.driver.query({ table: "messages", owner: id, before, sessionId, limit, descending: true, omit: ["reasoningContent"] });
    return rows.reverse();
  }
  async create(input) {
    return this.serial(async () => { const s = new MobileStore(); const id = s.createNovel(input); await this.driver.commit({ guard: { id, version: 0 }, ops: [...flatten(s.finish().novels[0]), { table: "ui_state", id: "storage:" + id, owner: "", position: 0, value: { splitRecords: true } }] }); return id; });
  }
  async mutate(id, fn, historyId, options = {}) {
    return this.serial(async () => {
      const loaded = await this.load(id, options), { version, positions } = loaded;
      let book = loaded.book;
      if (historyId) book = { ...book, history: await Promise.all(book.history.map(async h => h.id === historyId ? { ...h, snapshot: (await this.get("revision_snapshots", historyId))?.snapshot || [] } : h)) };
      const s = new MobileStore(book), result = clone(fn(s));
      if (result?.then) throw new Error("事务规则不能等待外部操作");
      s.validate(s.state);
      const next = s.finish().novels[0], old = flatten(book), now = flatten(next);
      const keyed = new Map(old.map(r => [keyFor(r), r])), ops = [];
      for (let row of now) {
        const key = keyFor(row), previous = keyed.get(key);
        if (!previous || previous.position !== row.position || !equal(previous.value, row.value)) {
          if (["messages", "runs", "message_revisions"].includes(row.table)) row = { ...row, position: positions.get(key) ?? Date.now() * 1000 + (this.tick++ % 1000) };
          ops.push(row);
        }
        keyed.delete(key);
      }
      for (const row of keyed.values()) {
        ops.push({ table: row.table, id: row.id, delete: true });
        if (row.table === "revisions") ops.push({ table: "revision_snapshots", id: row.id, delete: true });
        if (row.table === "runs") ops.push({ table: "drafts", id: "partial:" + row.id, delete: true });
        if (row.table === "sessions") ops.push({ table: "drafts", id: "session:" + row.id, delete: true });
      }
      if (ops.length) {
        const touched = new Set(ops.filter(r => ["run_steps", "tool_receipts", "run_transcripts"].includes(r.table)).map(r => JSON.parse(r.id)[0]));
        for (const op of ops) if (op.table === "runs" && !op.delete) touched.add(op.id);
        for (const runId of touched) {
          const run = next.agentRuns.find(r => (r.id || r.messageId) === runId);
          if (!run) continue;
          const row = now.find(r => r.table === "runs" && r.id === runId);
          const existing = ops.find(r => r.table === "runs" && r.id === runId && !r.delete);
          if (existing) existing.value = { ...existing.value, detailVersion: version + 1 };
          else ops.push({ ...row, position: positions.get(keyFor(row)) ?? row.position, value: { ...row.value, detailVersion: version + 1 } });
        }
        try { await this.driver.commit({ guard: { id, version }, ops }); } catch (e) { this.invalidate(id); throw e; }
        this.invalidate(id);
        for (const op of ops) if (!op.delete) positions.set(keyFor(op), op.position);
        // Historical snapshots are never retained by the hot transaction cache.
        const light = { ...next, agentRuns: next.agentRuns.map(r => touched.has(r.id || r.messageId) ? { ...r, detailVersion: version + 1 } : r), history: next.history.map(({ snapshot, ...h }) => h) };
        this.cache.set(loaded.cacheKey, { ...loaded, book: light, version: version + 1 });
      }
      return result;
    });
  }
  async invoke(id, name, ...args) {
    if (name === "selectSession") {
      const session = (await this.driver.query({ table: "sessions", id: args[0].sessionId, owner: id }))[0];
      if (!session) throw new Error("找不到这段对话");
      return this.set("ui_state", "session:" + id, { id: session.id });
    }
    let fields, sessionId, runMessageId;
    if (["createSession", "renameSession", "claimSessionTitle"].includes(name)) fields = ["sessions"];
    if (["renameNovel", "deleteNovel", "restoreNovel"].includes(name)) fields = [];
    if (["editDocument", "createChapter", "rollback", "restore", "createFile"].includes(name)) fields = ["documents", "history"];
    if (name === "deleteSession") { sessionId = args[0].sessionId; fields = ["sessions", "messages", "agentRuns", "messageRevisions", "piEntries"]; }
    if (name === "applySessionTitle") { sessionId = args[0].sessionId; fields = ["sessions", "messages"]; }
    if (["saveAssistantStep", "finishRun", "failMessage", "executeTool", "appendToolResults", "executePiTool"].includes(name)) {
      const m = await this.get("messages", args[1]); sessionId = m?.sessionId; runMessageId = args[1];
    }
    if (name === "executePiTool") fields = ["sessions", "documents", "history", "messages", "agentRuns"];
    return this.mutate(id, s => s[name](...args), name === "restore" ? args[0].historyId : undefined, { ...(fields ? { fields } : {}), ...(sessionId ? { sessionId } : {}), ...(runMessageId ? { runMessageId } : {}) });
  }
  async get(table, id) { return (await this.driver.query({ table, id }))[0]?.value; }
  async set(table, id, value) { return this.serial(() => this.driver.commit({ ops: [{ table, id, owner: "", position: 0, value }] })); }
  async remove(table, id) { return this.serial(() => this.driver.commit({ ops: [{ table, id, delete: true }] })); }
  async importBook(book) {
    return this.serial(async () => {
      book = structuredClone(book); piSession.archiveLegacy(book);
      const drafts = book.mobileDrafts || []; book = structuredClone(book); delete book.mobileDrafts;
      const s = new MobileStore(book); s.validate(s.state); const ops = [...flatten(book), { table: "ui_state", id: "storage:" + book.id, owner: "", position: 0, value: { splitRecords: true } }];
      for (const d of drafts) ops.push({ table: "drafts", id: d.sessionId ? "session:" + d.sessionId : "document:" + d.id, owner: "", position: 0, value: d });
      await this.driver.commit({ guard: { id: book.id, version: 0 }, ops }); return book.id;
    });
  }
}
module.exports = { Repository, flatten };
