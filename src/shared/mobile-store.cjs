"use strict";
const { DomainStore, novel, string } = require("./domain.cjs");
const { normalizePath, fileKind } = require("./paths.cjs");
const clone = require("./clone.cjs");
const { createDraft, finishDraft, current, produce, setAutoFreeze } = require("immer");
setAutoFreeze(false);
// The domain executes synchronously against a private transaction snapshot. The
// repository publishes it only after the native SQLite CAS transaction commits.
class MobileStore extends DomainStore {
  constructor(book) {
    super();
    this.state = createDraft({ novels: book ? [book] : [], providers: [] });
    this.projects = {
      read: (id, path) =>
        this.book(this.state, id).documents.find((d) => d.path === normalizePath(path))
          ?.content ?? null,
      list: (id) => {
        const entries = [],
          directories = new Set();
        for (const doc of this.book(this.state, id).documents) {
          const parts = doc.path.split("/");
          for (let i = 1; i < parts.length; i++)
            directories.add(parts.slice(0, i).join("/"));
          entries.push({
            path: doc.path,
            type: "file",
            bytes: new TextEncoder().encode(doc.content).length,
          });
        }
        for (const path of directories)
          entries.push({ path, type: "directory" });
        entries.sort((a, b) => a.path.localeCompare(b.path));
        return {
          entries,
          tree: entries
            .map(
              (e) =>
                "  ".repeat(e.path.split("/").length - 1) +
                e.path.split("/").at(-1) +
                (e.type === "directory" ? "/" : ""),
            )
            .join("\n"),
        };
      },
    };
  }
  transact(fn) {
    let result;
    // A domain operation is its own savepoint: tools may catch a validation
    // error and record a failed receipt in the enclosing repository transaction.
    const next = produce(current(this.state), draft => { result = clone(fn(draft)); });
    this.validate(next);
    finishDraft(this.state);
    this.state = createDraft(next);
    return result;
  }
  finish() { this.state = finishDraft(this.state); return this.state; }
  validate(state) {
    for (const book of state.novels) {
      const names = new Map();
      for (const doc of book.documents) {
        const name = normalizePath(doc.path);
        if (name !== doc.path) throw new Error("文件路径必须使用 NFC 编码");
        const canonical = name.toLowerCase();
        if (names.has(canonical)) throw new Error("文件路径重复或大小写冲突");
        names.set(canonical, true);
        string(doc.content, "文稿");
        if (doc.content.includes("\0")) throw new Error("只支持 UTF-8 文本");
      }
      for (const path of names.keys()) {
        const parts = path.split("/");
        for (let i = 1; i < parts.length; i++)
          if (names.has(parts.slice(0, i).join("/")))
            throw new Error("文件与目录路径冲突");
      }
    }
  }
  newSession(title, titleSource) { return { ...super.newSession(title, titleSource), engine: 'pi', piFormat: 1 }; }
  startMessage(input) {
    const b = this.book(this.state, input.novelId);
    require('./mobile-pi-session.cjs').assertWritable(b.sessions.find(s => s.id === (input.sessionId || b.activeSessionId)));
    return super.startMessage(input);
  }
  renameSession(input) {
    require('./mobile-pi-session.cjs').assertWritable(this.book(this.state, input.novelId).sessions.find(s => s.id === input.sessionId));
    return super.renameSession(input);
  }
  deleteSession(input) {
    const next = super.deleteSession(input);
    const b = this.book(this.state, input.novelId);
    b.piEntries = (b.piEntries || []).filter(e => e.sessionId !== input.sessionId);
    return next;
  }
  executePiTool(novelId, messageId, call) { return require('./mobile-pi-tools.cjs').execute(this, novelId, messageId, call); }
  syncProject(id) {
    return this.projects.list(id);
  }
  createFile({ novelId, path, content = "" }) {
    path = normalizePath(path); string(content, "文稿");
    return this.transact(state => {
      const b = this.book(state, novelId);
      if (b.documents.some(d => d.path.toLowerCase() === path.toLowerCase())) throw new Error("文件已存在");
      const doc = { id: globalThis.crypto.randomUUID(), path, title: path.split("/").at(-1).replace(/\.[^.]+$/, ""), kind: fileKind(path), content, revision: b.revision + 1 };
      this.record(b, "新增 " + path, [{ documentId: doc.id, before: null, after: doc }], "manual");
      b.documents.push(doc); return doc.id;
    });
  }
  createNovel({ title, idea = "" }) {
    string(title, "名称", 80);
    string(idea, "简介", 10000);
    if (!title.trim()) throw new Error("请输入作品名称");
    const book = novel(title.trim(), "", idea.trim());
    book.agentRuns = [];
    book.sessions.forEach(s => { s.engine = "pi"; s.piFormat = 1; });
    this.state.novels.push(book);
    return book.id;
  }
}
module.exports = { MobileStore };
