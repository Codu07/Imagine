"use strict";
const { normalizePath, docPath, fileKind } = require("./paths.cjs");
const { searchProject, readRange } = require("./search.cjs");
const uuid = () => globalThis.crypto.randomUUID();
const clone = require('./clone.cjs');
const fail = (message) => {
  throw new Error(message);
};
function string(value, name, max = 200000) {
  if (typeof value !== "string" || value.length > max)
    fail(`${name}格式不正确或过长`);
  return value;
}
function document(kind, title, content = "") {
  const doc = {
    id: globalThis.crypto.randomUUID(),
    kind,
    title,
    content,
    revision: 1,
  };
  doc.path = docPath(doc);
  return doc;
}
function novel(title, genre, idea = "") {
  const session = {
    id: globalThis.crypto.randomUUID(),
    title: "创作讨论",
    createdAt: new Date().toISOString(),
  };
  return {
    sessions: [session],
    activeSessionId: session.id,
    id: globalThis.crypto.randomUUID(),
    title,
    genre,
    description: idea,
    revision: 1,
    createdAt: new Date().toISOString(),
    documents: [
      document("background", "背景设定", idea),
      document("outline", "剧情大纲"),
      document("manuscript", "第一章"),
    ],
    messages: [],
    history: [],
  };
}
function initialState() {
  const book = novel(
    "雾海来信",
    "奇幻 · 悬疑",
    "一座会遗忘的城市，一封不该抵达的信。",
  );
  book.documents[0].content =
    "# 世界的底色\n\n雾并非天气，而是一种被遗忘的记忆。\n\n每到午夜，海雾就会漫过堤岸。它带来远方的声音，也带走城里一个人的记忆。没有人知道，雾的另一端通向哪里。\n\n临雾城依海而建。居民将重要的往事写进信里，存入灯塔下的邮局。\n\n# 世界规则\n\n记忆不会真正消失，只会被转移。\n\n# 人物\n\n林深，27 岁，邮差。习惯替别人保管回忆，却不愿面对母亲离世的过去。\n\n沈照，灯塔守夜人。知道雾来临的时间，却记不起自己为何在这里。";
  book.documents[1].content =
    "# 第一卷 · 雾起\n\n第一章 · 没有寄件人的信\n林深收到一封来自已故母亲的信。\n\n第二章 · 灯塔守夜人\n林深来到灯塔，结识失去记忆的守塔人。\n\n第三章 · 潮汐的记忆\n旧邮局的信件消失，有人在抹去全城的过去。\n\n# 待展开的暗线\n\n母亲留下的银色怀表，停在凌晨三点十七分。";
  book.documents[2].title = "第一章 · 没有寄件人的信";
  book.documents[2].content =
    "林深第一次收到死者的来信，是在一个没有雾的清晨。\n\n海面平整得像一封尚未拆开的信。远处的灯塔熄了灯，白色塔身在晨光里显出某种不真实的苍白。\n\n他在邮局的门缝里发现了那个信封。\n\n没有邮票，也没有邮戳。信封上只写着他的名字，墨水还没有完全干透。\n\n林深认得那个字迹。\n\n那是母亲的字。\n\n而母亲已经去世七年了。";
  return {
    schemaVersion: 1,
    novels: [book],
    providers: [],
    selectedProviderId: null,
  };
}
class BaseStore {
  book(state, id) {
    return (
      state.novels.find((b) => b.id === id && !b.deletedAt) ||
      fail("找不到这部小说")
    );
  }
  getBook(id) {
    return clone(this.book(this.state, id));
  }
  getDocuments(id) { return clone(this.book(this.state, id).documents); }
  getDocumentByPath(id, path) { return clone(this.book(this.state, id).documents.find(d => d.path === path)); }
  activeSession(id) { return this.book(this.state, id).activeSessionId; }
  newSession(title, titleSource) {
    return { id: uuid(), title, titleSource, createdAt: new Date().toISOString() };
  }
  createSession({ novelId, title }) {
    const autoTitle = title === undefined;
    if (autoTitle) title = "新会话";
    string(title, "对话名称", 80);
    if (!title.trim()) fail("请输入对话名称");
    return this.transact((state) => {
      const b = this.book(state, novelId),
        session = this.newSession(title.trim(), autoTitle ? "pending" : "manual");
      b.sessions.push(session);
      b.activeSessionId = session.id;
      return session.id;
    });
  }
  selectSession({ novelId, sessionId }) {
    return this.transact((state) => {
      const b = this.book(state, novelId);
      if (!b.sessions.some((s) => s.id === sessionId)) fail("找不到这段对话");
      b.activeSessionId = sessionId;
    });
  }
  renameSession({ novelId, sessionId, title }) {
    string(title, "对话名称", 80);
    if (!title.trim()) fail("请输入对话名称");
    return this.transact((state) => {
      const session =
        this.book(state, novelId).sessions.find((s) => s.id === sessionId) ||
        fail("找不到这段对话");
      session.title = title.trim();
      session.titleSource = "manual";
      delete session.autoTitleRequestId;
    });
  }
  deleteSession({ novelId, sessionId }) {
    return this.transact((state) => {
      const b = this.book(state, novelId);
      const index = b.sessions.findIndex((s) => s.id === sessionId);
      if (index < 0) fail("找不到这段对话");
      if (b.messages.some((m) => m.sessionId === sessionId && m.status === "running"))
        fail("这段对话正在生成，请先停止或等待完成后再删除");
      const messageIds = new Set(b.messages.filter((m) => m.sessionId === sessionId).map((m) => m.id));
      b.sessions.splice(index, 1);
      b.messages = b.messages.filter((m) => m.sessionId !== sessionId);
      b.agentRuns = (b.agentRuns || []).filter((r) => r.sessionId !== sessionId && !messageIds.has(r.messageId));
      if (b.messageRevisions)
        b.messageRevisions = b.messageRevisions.filter((r) => r.sessionId !== sessionId);
      // Manuscripts and their version history belong to the work, not the chat.
      // Keep a valid active session even when the last conversation is deleted.
      if (!b.sessions.length) b.sessions.push(this.newSession("新会话", "pending"));
      if (b.activeSessionId === sessionId)
        b.activeSessionId = b.sessions[Math.min(index, b.sessions.length - 1)].id;
      return b.activeSessionId;
    });
  }
  claimSessionTitle({ novelId, sessionId, messageId, requestId }) {
    return this.transact(state => {
      const b = this.book(state, novelId);
      const session = b.sessions.find(s => s.id === sessionId);
      if (!session || session.titleSource !== "pending" ||
          (session.autoTitleAttempts || 0) >= 2 || session.autoTitleMessageId === messageId) return false;
      session.autoTitleAttempts = (session.autoTitleAttempts || 0) + 1;
      session.autoTitleMessageId = messageId;
      session.autoTitleRequestId = requestId;
      return true;
    });
  }
  applySessionTitle({ novelId, sessionId, requestId, title, sources }) {
    string(title, "对话名称", 40);
    if (!title.trim()) return false;
    return this.transact(state => {
      const b = this.book(state, novelId);
      const session = b.sessions.find(s => s.id === sessionId);
      if (!session || session.titleSource !== "pending" || session.autoTitleRequestId !== requestId) return false;
      // Edited/resubmitted messages must not receive a title from an obsolete branch.
      if (!sources.every(source => b.messages.some(m => m.id === source.id && m.sessionId === sessionId && m.text === source.text && (m.role !== "user" || m.status === "done")))) return false;
      session.title = title.trim(); session.titleSource = "generated";
      delete session.autoTitleRequestId;
      return true;
    });
  }
  deleteNovel(id) {
    return this.transact((state) => {
      const b = this.book(state, id);
      b.deletedAt = new Date().toISOString();
    });
  }
  restoreNovel(id) {
    return this.transact((state) => {
      const b =
        state.novels.find((b) => b.id === id && b.deletedAt) ||
        fail("回收站中找不到这部小说");
      delete b.deletedAt;
    });
  }
  renameNovel({ novelId, title }) {
    string(title, "小说名称", 80);
    if (!title.trim()) fail("请输入小说名称");
    this.transact((state) => {
      this.book(state, novelId).title = title.trim();
    });
  }
  // A revision invalidates open editors and cached views without copying the manuscript.
  documentChanged(book) {
    book.revision++;
    return null;
  }
  editDocument({ novelId, documentId, content, title, expectedRevision }) {
    string(content, "文档");
    if (title !== undefined) {
      string(title, "文档标题", 100);
      if (!title.trim()) fail("文档标题不能为空");
    }
    return this.transact((state) => {
      const b = this.book(state, novelId),
        doc =
          b.documents.find((d) => d.id === documentId) || fail("文档不存在");
      if (doc.revision !== expectedRevision)
        fail("文档已更新，请重新打开编辑器后修改。你的输入仍保留在编辑框中。");
      if (doc.content === content && (!title || doc.title === title))
        return null;
      const after = {
        ...doc,
        content,
        title: title?.trim() || doc.title,
        revision: b.revision + 1,
      };
      const changeId = this.documentChanged(b, doc, after, "编辑 " + doc.title, "manual");
      Object.assign(doc, after);
      return changeId;
    });
  }
  createChapter({ novelId, title }) {
    string(title, "章节标题", 100);
    if (!title.trim()) fail("请输入章节标题");
    return this.transact((state) => {
      const b = this.book(state, novelId),
        doc = document("manuscript", title.trim());
      doc.revision = b.revision + 1;
      this.documentChanged(b, null, doc, "新增 " + doc.title, "manual");
      b.documents.push(doc);
      return doc.id;
    });
  }
  startMessage({
    documentId,
    novelId,
    sessionId,
    text,
    retryMessageId,
    editMessageId,
    runId,
  }) {
    string(text, "消息", 20000);
    if (!text.trim()) fail("请输入消息");
    return this.transact((state) => {
      const b = this.book(state, novelId);
      sessionId ??= b.activeSessionId;
      const session = b.sessions.find((s) => s.id === sessionId);
      if (!session) fail("找不到这段对话");
      // Capture once, in the same transaction as the first accepted message.
      // null records an absent/empty guide; undefined also supports old sessions.
      if (session.styleGuide === undefined) {
        const content = this.projects.read(novelId, "style.md");
        if (content !== null) string(content, "style.md 风格指引");
        session.styleGuide = content?.trim() ? content : null;
      }
      if (editMessageId && retryMessageId)
        fail("编辑重发与继续执行不能同时使用");
      if (editMessageId) {
        const latest = b.messages
          .filter((m) => m.sessionId === sessionId && m.role === "user")
          .at(-1);
        if (!latest || latest.id !== editMessageId)
          fail("只能编辑当前对话最近一条用户消息，请刷新后重试");
        if (b.messages.some((m) => m.role === "user" && m.status === "running"))
          fail("请先停止生成，再编辑重发");
        const index = b.messages.findIndex((m) => m.id === editMessageId);
        const removed = b.messages
          .slice(index)
          .filter((m) => m.sessionId === sessionId);
        const ids = new Set(removed.map((m) => m.id));
        const runs = (b.agentRuns || []).filter((r) => ids.has(r.messageId));
        // Retain a recovery copy, but exclude the superseded branch from active
        // messages/runs so neither context construction nor Continue can replay it.
        b.messageRevisions ??= [];
        b.messageRevisions.push({
          sessionId,
          editedMessageId: editMessageId,
          timestamp: new Date().toISOString(),
          messages: clone(removed),
          agentRuns: clone(runs),
        });
        b.messages = b.messages.filter((m) => !ids.has(m.id));
        b.agentRuns = (b.agentRuns || []).filter((r) => !ids.has(r.messageId));
      }
      if (retryMessageId) {
        const m =
          b.messages.find(
            (m) =>
              m.id === retryMessageId &&
              m.role === "user" &&
              m.sessionId === sessionId,
          ) || fail("找不到重试消息");
        if (!["failed", "cancelled", "interrupted"].includes(m.status))
          fail("这条消息无需重试");
        m.status = "running";
        m.runId = runId;
        delete m.error;
        return m.id;
      }
      const m = {
        sessionId,
        id: uuid(),
        role: "user",
        text: text.trim(),
        context: { 当前文件路径: b.documents.find((d) => d.id === documentId)?.path || null },
        timestamp: new Date().toISOString(),
        status: "running",
        runId,
      };
      b.messages.push(m);
      return m.id;
    });
  }
  failMessage(novelId, messageId, status, error, partialReasoning = "") {
    this.transact((state) => {
      const m =
        this.book(state, novelId).messages.find((m) => m.id === messageId) ||
        fail("消息不存在");
      m.status = status;
      m.error = error;
      if (partialReasoning) {
        const run = this.book(state, novelId).agentRuns?.find(
          (r) => r.messageId === messageId,
        );
        if (run) {
          run.interruptedThinking ??= [];
          run.interruptedThinking.push({
            text: partialReasoning,
            beforeStep: run.steps.length,
          });
        }
      }
    });
  }
  getRun(novelId, messageId) {
    return clone(
      this.book(this.state, novelId).agentRuns?.find(
        (r) => r.messageId === messageId,
      ),
    );
  }
  initRun(novelId, messageId, protocol, initialMessages, retry = false) {
    return this.transact((state) => {
      const b = this.book(state, novelId);
      b.agentRuns ??= [];
      let run = b.agentRuns.find((r) => r.messageId === messageId);
      if (retry && run) {
        if (run.protocol !== protocol)
          fail("继续执行需使用相同 API 协议的模型");
        const ownCount = (run.steps || []).reduce(
          (count, step) =>
            count +
            1 +
            (step.resultsAppended
              ? protocol === "anthropic"
                ? 1
                : step.calls.length
              : 0),
          0,
        );
        run.transcript = [
          ...initialMessages,
          ...(ownCount ? run.transcript.slice(-ownCount) : []),
        ];
        return run;
      }
      run = {
        sessionId: b.messages.find((m) => m.id === messageId).sessionId,
        messageId,
        protocol,
        transcript: initialMessages,
        steps: [],
        receipts: {},
        observed: [],
        rounds: 0,
      };
      b.agentRuns.push(run);
      return run;
    });
  }
  saveAssistantStep(novelId, messageId, step, observed) {
    return this.transact((state) => {
      const b = this.book(state, novelId),
        run = b.agentRuns.find((r) => r.messageId === messageId);
      if (!run) fail("执行记录不存在");
      const ids = new Set();
      for (const call of step.calls) {
        if (
          !call.id ||
          ids.has(call.id) ||
          Object.hasOwn(run.receipts, call.id)
        )
          fail("模型返回重复或缺失的工具调用 ID");
        ids.add(call.id);
      }
      run.rounds++;
      run.steps.push({ ...step, observed });
      run.transcript.push(step.assistantMessage);
      return run;
    });
  }
  appendToolResults(novelId, messageId, resultsMessage) {
    this.transact((state) => {
      const run = this.book(state, novelId).agentRuns.find(
        (r) => r.messageId === messageId,
      );
      run.transcript.push(...resultsMessage);
      run.steps.at(-1).resultsAppended = true;
    });
  }
  finishRun(novelId, messageId, text) {
    string(text, "模型回复", 300000);
    this.transact((state) => {
      const b = this.book(state, novelId),
        m = b.messages.find((m) => m.id === messageId);
      if (m.status !== "running") fail("请求已结束");
      m.status = "done";
      delete m.error;
      b.messages.push({
        sessionId: m.sessionId,
        id: uuid(),
        role: "assistant",
        text,
        reasoningContent:
          b.agentRuns?.find((r) => r.messageId === messageId)?.steps.at(-1)
            ?.assistantMessage?.reasoning_content || "",
        timestamp: new Date().toISOString(),
        agentMessageId: messageId,
      });
    });
  }
  executeTool(novelId, messageId, call, observed) {
    if (!call.id || ["__proto__", "prototype", "constructor"].includes(call.id))
      throw new Error("工具调用 ID 无效");
    const old = this.getRun(novelId, messageId)?.receipts[call.id];
    if (old) return old;
    let result;
    try {
      let input;
      try {
        input = JSON.parse(call.arguments);
      } catch {
        fail("工具参数不是有效 JSON");
      }
      if (!input || typeof input !== "object" || Array.isArray(input))
        fail("工具参数必须是对象");
      if (call.name === "Read") {
        if (
          Object.keys(input).some(
            (k) => !["file_path", "start_line", "max_lines"].includes(k),
          ) ||
          !Object.hasOwn(input, "file_path")
        )
          fail("Read 需要 file_path 参数");
        const file = normalizePath(input.file_path);
        this.syncProject(novelId);
        const content = this.projects.read(novelId, file);
        if (content === null) fail("文件不存在");
        string(content, "文件内容");
        const observation = this.getDocumentByPath(novelId, file);
        result = {
          success: true,
          path: file,
          ...readRange(content, input),
          observation,
        };
      } else if (call.name === "Search") {
        if (
          Object.keys(input).some(
            (k) =>
              !["query", "path", "case_sensitive", "max_results"].includes(k),
          )
        )
          fail("Search 参数不符合定义");
        result = searchProject(this.projects, novelId, input);
      } else if (call.name === "List") {
        if (Object.keys(input).length) fail("List 不接受参数");
        result = { success: true, ...this.projects.list(novelId) };
      } else {
        const allowed =
          call.name === "Write"
            ? ["file_path", "content"]
            : call.name === "Edit"
              ? ["file_path", "old_string", "new_string"]
              : fail("未知工具：" + call.name);
        if (
          Object.keys(input).some((k) => !allowed.includes(k)) ||
          allowed.some((k) => !Object.hasOwn(input, k))
        )
          fail("工具参数不符合定义");
        const file = normalizePath(input.file_path),
          current = this.getDocumentByPath(novelId, file);
        const disk = this.projects.read(novelId, file);
        const expected = observed.find((d) => d.path === file);
        if (
          disk !== (expected?.content ?? null) ||
          (current && current.revision !== expected?.revision)
        )
          fail(
            "文件在本轮之后有改动或尚未读取；请在下一轮重新基于最新内容操作",
          );
        let content;
        if (call.name === "Write") content = string(input.content, "content");
        else {
          if (disk === null) fail("Edit 目标文件不存在");
          string(input.old_string, "old_string");
          string(input.new_string, "new_string");
          if (!input.old_string)
            fail("old_string 不能为空；完整覆盖请用 Write");
          const index = disk.indexOf(input.old_string);
          if (index < 0) fail("old_string 未匹配，文件未修改");
          if (disk.indexOf(input.old_string, index + 1) >= 0)
            fail("old_string 匹配多处，请提供更多上下文以唯一定位");
          content =
            disk.slice(0, index) +
            input.new_string +
            disk.slice(index + input.old_string.length);
        }
        string(content, "写入内容");
        if (content.includes("\0")) fail("只支持 UTF-8 文本内容");
        // Persist the tool receipt in the SAME transaction as its document.
        return this.transact((state) => {
          const book = this.book(state, novelId),
            run = book.agentRuns.find((r) => r.messageId === messageId);
          if (Object.hasOwn(run.receipts, call.id))
            return run.receipts[call.id];
          const before = book.documents.find((d) => d.path === file) || null;
          let changeId = null,
            documentId = before?.id;
          if (disk !== content) {
            const after = before
              ? { ...clone(before), content, revision: book.revision + 1 }
              : {
                  ...document(
                    fileKind(file),
                    file
                      .split("/")
                      .at(-1)
                      .replace(/\.[^.]+$/, ""),
                    content,
                  ),
                  path: file,
                  revision: book.revision + 1,
                };
            changeId = this.documentChanged(book, before, after, call.name + " · " + file, "ai");
            documentId = after.id;
            if (before)
              book.documents[
                book.documents.findIndex((d) => d.id === before.id)
              ] = after;
            else book.documents.push(after);
            if (changeId) book.messages.push({
              sessionId: run.sessionId,
              id: uuid(),
              role: "assistant",
              text: "",
              timestamp: new Date().toISOString(),
              changeId,
              toolCallId: call.id,
            });
          }
          const receipt = {
            success: true,
            path: file,
            operation: call.name,
            changed: disk !== content,
            changeId,
            documentId,
            observation: clone(book.documents.find((d) => d.path === file)),
          };
          if (receipt.observation) {
            run.observed = run.observed.filter((d) => d.path !== file);
            run.observed.push(receipt.observation);
          }
          run.receipts[call.id] = receipt;
          return receipt;
        });
      }
    } catch (error) {
      result = { success: false, error: error.message };
    }
    return this.transact((state) => {
      const run = this.book(state, novelId).agentRuns.find(
        (r) => r.messageId === messageId,
      );
      run.receipts[call.id] = result;
      if (result.observation) {
        run.observed = run.observed.filter((d) => d.path !== result.path);
        run.observed.push(result.observation);
      }
      return result;
    });
  }
  saveProvider(provider) {
    return this.transact((state) => {
      const i = state.providers.findIndex((p) => p.id === provider.id);
      if (i < 0) state.providers.push(provider);
      else state.providers[i] = provider;
      state.selectedProviderId = provider.id;
      return provider.id;
    });
  }
  selectProvider(id) {
    this.transact((state) => {
      if (!state.providers.some((p) => p.id === id)) fail("模型配置不存在");
      state.selectedProviderId = id;
    });
  }
  deleteProvider(id) {
    this.transact((state) => {
      state.providers = state.providers.filter((p) => p.id !== id);
      if (state.selectedProviderId === id)
        state.selectedProviderId = state.providers[0]?.id || null;
    });
  }
}

// The mobile store still uses the original snapshot and rollback format.
class DomainStore extends BaseStore {
  documentChanged(book, before, after, title, kind) {
    return this.record(book, title, [{ documentId: after.id, before, after }], kind).id;
  }
  record(book, title, changes, kind = "edit") {
    const entry = {
      id: uuid(),
      title,
      kind,
      timestamp: new Date().toISOString(),
      version: book.revision,
      snapshot: clone(book.documents),
      changes: clone(changes),
      rolledBack: false,
    };
    book.history.unshift(entry);
    book.history = book.history.slice(0, 80);
    book.revision++;
    return entry;
  }
  rollback({ novelId, changeId }) {
    return this.transact((state) => {
      const b = this.book(state, novelId),
        entry =
          b.history.find((h) => h.id === changeId) || fail("版本记录已过期");
      if (entry.rolledBack) fail("本次修改已经回滚");
      if (!entry.changes.length) fail("此记录不能单次回滚，请使用历史恢复");
      const inverse = [];
      for (const c of entry.changes) {
        const doc = b.documents.find((d) => d.id === c.documentId);
        if (
          (c.after ? (!doc || doc.content !== c.after.content || doc.title !== c.after.title || doc.kind !== c.after.kind) : !!doc)
        )
          fail(
            "这部分内容后来被修改过。为保留后续编辑，请在版本记录中查看后恢复。",
          );
        inverse.push({
          documentId: c.documentId,
          before: clone(doc),
          after: c.before
            ? { ...clone(c.before), revision: b.revision + 1 }
            : null,
        });
      }
      // A rollback has its own recoverable snapshot; history recovery can undo it.
      this.record(b, "回滚：" + entry.title, [], "rollback");
      for (const c of inverse) {
        const i = b.documents.findIndex((d) => d.id === c.documentId);
        if (c.after) { if (i >= 0) b.documents[i] = c.after; else b.documents.push(c.after); }
        else if (i >= 0) b.documents.splice(i, 1);
      }
      entry.rolledBack = true;
    });
  }
  restore({ novelId, historyId }) {
    this.transact((state) => {
      const b = this.book(state, novelId),
        entry =
          b.history.find((h) => h.id === historyId) || fail("找不到历史版本");
      const docs = clone(entry.snapshot);
      this.record(b, "恢复 v." + entry.version, [], "restore");
      b.documents = docs.map((d) => ({ ...d, revision: b.revision }));
      // A restored write can once again be rolled back when its after-content matches.
      for (const h of b.history)
        if (h.changes.length)
          h.rolledBack = !h.changes.every((c) => {
            const d = b.documents.find((d) => d.id === c.documentId);
            return (
              c.after ? d && d.content === c.after.content && d.title === c.after.title : !d
            );
          });
    });
  }
}
module.exports = { BaseStore, DomainStore, initialState, string, novel, document };
