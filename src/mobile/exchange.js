import { zipSync, unzipSync, strToU8, strFromU8 } from "fflate";
import paths from "../shared/paths.cjs";
import domain from "../shared/domain.cjs";
import piSession from "../shared/mobile-pi-session.cjs";
import mobileDomain from "../shared/mobile-store.cjs";
const { normalizePath, fileKind } = paths;
const digest = async (bytes) =>
  Array.from(
    new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
    (v) => v.toString(16).padStart(2, "0"),
  ).join("");
const clean = (book) => {
  const copy = structuredClone(book);
  delete copy.projectPath;
  delete copy.deletedAt;
  delete copy.storageError;
  delete copy.customLocation;
  return copy;
};
export async function exportProject(book, drafts = []) {
  const portable = clean(book),
    files = {};
  for (const d of portable.documents)
    files[normalizePath(d.path)] = strToU8(d.content);
  portable.piOperations ??= [];
  for (const meta of portable.sessions.filter(s => s.engine === 'pi')) {
    const entries = (portable.piEntries || []).filter(r => r.sessionId === meta.id).map(r => r.entry);
    if (!entries.length) {
      if (meta.piHasConversation || portable.messages.some(m => m.sessionId === meta.id)) throw new Error('Pi 会话历史缺失，不能导出不完整作品包');
      delete meta.piFile; delete meta.piHeader; continue;
    }
    piSession.validateEntries(entries);
    if (meta.piLeafId !== entries.at(-1).id) throw new Error('Pi 分支尚未保存，暂不能导出');
    let messageId;
    for (const e of entries) {
      if (e.customType === 'imagine.turn') messageId = e.data.messageId;
      const m = e.message, detail = m?.details;
      if (m?.role === 'toolResult' && detail?.changeId && !portable.piOperations.some(o => o.sessionId === meta.id && o.messageId === messageId && o.toolCallId === m.toolCallId))
        portable.piOperations.push({ id: [meta.id,messageId,m.toolCallId].join(':'), sessionId:meta.id,messageId,toolCallId:m.toolCallId,toolName:m.toolName,status:'synced',path:detail.path,changeId:detail.changeId,documentId:detail.documentId,changed:detail.changed,result:{content:m.content,isError:m.isError} });
    }
    if (!meta.piFile || /[\\/]/.test(meta.piFile)) throw new Error('Pi 会话文件关联无效');
    const header = { ...meta.piHeader, type:'session', version:3, id:meta.piId, cwd:'.' }; delete header.parentSession;
    files['.imagine/pi-sessions/' + meta.piFile] = strToU8([header,...entries].map(e => JSON.stringify(e)).join('\n') + '\n');
    delete meta.piHeader; delete meta.piLeafId;
  }
  delete portable.piEntries;
  files[".imagine/project.json"] = strToU8(
    JSON.stringify({ version: 3, book: portable }),
  );
  if (drafts.length)
    files[".imagine/drafts.json"] = strToU8(JSON.stringify(drafts));
  const entries = [];
  for (const [path, bytes] of Object.entries(files))
    entries.push({ path, bytes: bytes.length, sha256: await digest(bytes) });
  files["manifest.json"] = strToU8(
    JSON.stringify({
      formatVersion: 2,
      sourceVersion: "Imagine Android Pi 1.1.0",
      exportedAt: new Date().toISOString(),
      files: entries,
    }),
  );
  return zipSync(files, { level: 6 });
}
function inspectZip(bytes) {
  if (bytes.length > 100000000) throw new Error("作品包超过 100 MB");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--)
    if (view.getUint32(i, true) === 0x06054b50) {
      end = i;
      break;
    }
  if (end < 0) throw new Error("不是有效 ZIP 作品包");
  if (view.getUint16(end + 4, true) || view.getUint16(end + 6, true))
    throw new Error("不支持分卷 ZIP");
  const count = view.getUint16(end + 10, true);
  let at = view.getUint32(end + 16, true),
    total = 0;
  const names = new Set();
  if (count > 5000) throw new Error("文件数量超过 5000");
  for (let i = 0; i < count; i++) {
    if (at + 46 > bytes.length || view.getUint32(at, true) !== 0x02014b50)
      throw new Error("ZIP 目录损坏");
    const packed = view.getUint32(at + 20, true),
      size = view.getUint32(at + 24, true),
      nameLength = view.getUint16(at + 28, true),
      extra = view.getUint16(at + 30, true),
      comment = view.getUint16(at + 32, true),
      mode = view.getUint32(at + 38, true) >>> 16;
    if ((mode & 0xf000) === 0xa000) throw new Error("不允许符号链接");
    if (view.getUint16(at + 8, true) & 1) throw new Error("不支持加密 ZIP");
    total += size;
    if (
      total > 200000000 ||
      size > 100000000 ||
      size > Math.max(1000000, packed * 200)
    )
      throw new Error("作品包展开大小或压缩率超限");
    const name = strFromU8(bytes.subarray(at + 46, at + 46 + nameLength));
    if (
      name.includes("\\") ||
      name.startsWith("/") ||
      name.split("/").some((p) => p === ".." || p === "." || p.includes(":"))
    )
      throw new Error("作品包包含不安全路径");
    const canonical = name.normalize("NFC").toLowerCase();
    if (names.has(canonical)) throw new Error("作品包包含重复路径");
    names.add(canonical);
    at += 46 + nameLength + extra + comment;
  }
}
function remap(book) {
  const ids = new Map();
  const collect = (value) => {
    if (!value || typeof value !== "object") return;
    if (Array.isArray(value)) {
      value.forEach(collect);
      return;
    }
    if (
      typeof value.id === "string" &&
      !("name" in value && "arguments" in value)
    )
      ids.set(value.id, crypto.randomUUID());
    for (const [k, v] of Object.entries(value))
      if (!["assistantMessage", "transcript", "calls", "receipts"].includes(k))
        collect(v);
  };
  collect(book);
  // Keep provider-native tool IDs intact, including receipt keys and protocol payloads.
  const refs = new Set([
    "id",
    "novelId",
    "sessionId",
    "activeSessionId",
    "documentId",
    "messageId",
    "agentMessageId",
    "changeId",
    "historyId",
    "editedMessageId",
    "runId",
  ]);
  const visit = (value, key = "") => {
    if (typeof value === "string")
      return refs.has(key) && ids.has(value) ? ids.get(value) : value;
    if (Array.isArray(value)) return value.map((v) => visit(v));
    if (value && typeof value === "object") {
      const out = {};
      for (const [k, v] of Object.entries(value)) {
        if (["assistantMessage", "transcript", "calls"].includes(k)) {
          out[k] = v;
          continue;
        }
        out[k] = visit(v, k);
      }
      return out;
    }
    return value;
  };
  return { book: visit(book), ids };
}
export async function importProject(bytes) {
  inspectZip(bytes);
  const unpacked = unzipSync(bytes);
  let total = 0;
  for (const data of Object.values(unpacked)) {
    total += data.length;
    if (total > 200000000) throw new Error("作品包展开超过上限");
  }
  const keys = Object.keys(unpacked);
  let prefix = "";
  let metadata = keys.find((k) => k === ".imagine/project.json");
  if (!metadata) {
    const candidates = keys.filter((k) => k.endsWith("/.imagine/project.json"));
    if (candidates.length > 1) throw new Error("一次只能导入一个作品");
    if (candidates.length) {
      metadata = candidates[0];
      prefix = metadata.slice(0, -".imagine/project.json".length);
    }
  }
  if (!metadata) {
    const roots = new Set(
      keys.filter((k) => !k.endsWith("/")).map((k) => k.split("/")[0]),
    );
    if (roots.size === 1 && keys.some((k) => k.includes("/")))
      prefix = [...roots][0] + "/";
  }
  const files = Object.fromEntries(
    Object.entries(unpacked)
      .filter(([k]) => k.startsWith(prefix) && !k.endsWith("/"))
      .map(([k, v]) => [k.slice(prefix.length), v]),
  );
  if (files["manifest.json"]) {
    const m = JSON.parse(strFromU8(files["manifest.json"]));
    if (![1, 2].includes(m.formatVersion) || !Array.isArray(m.files))
      throw new Error("作品包版本不支持");
    const listed = new Set();
    for (const f of m.files) {
      if (
        listed.has(f.path) ||
        !files[f.path] ||
        files[f.path].length !== f.bytes ||
        (await digest(files[f.path])) !== f.sha256
      )
        throw new Error("作品包校验失败");
      listed.add(f.path);
    }
    if (Object.keys(files).some((k) => k !== "manifest.json" && !listed.has(k)))
      throw new Error("作品包包含未登记文件");
  }
  let book;
  if (files[".imagine/project.json"]) {
    const data = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(
        files[".imagine/project.json"],
      ),
    );
    if (![1, 2, 3].includes(data.version)) throw new Error("作品版本不支持");
    book = clean(data.book);

    if (
      !book ||
      !Array.isArray(book.documents) ||
      !Array.isArray(book.sessions) ||
      !book.sessions.length ||
      !Array.isArray(book.messages) ||
      !Array.isArray(book.history)
    )
      throw new Error("作品记录格式不正确");
  } else {
    book = domain.novel("导入的作品", "", "");
    book.documents = [];
    book.sessions.forEach(s => { s.engine = "pi"; s.piFormat = 1; });
  }
  book.piEntries = [];
  for (const meta of book.sessions.filter(s => s.engine === 'pi')) {
    if (!meta.piFile) { if (meta.piHasConversation || book.messages.some(m => m.sessionId === meta.id)) throw new Error('Pi 会话历史缺失'); continue; }
    if (/[\\/]/.test(meta.piFile) || !meta.piFile.endsWith('.jsonl')) throw new Error('Pi 会话文件关联无效');
    const bytes = files['.imagine/pi-sessions/' + meta.piFile];
    if (!bytes) throw new Error('作品包缺少 Pi 会话文件');
    const raw = new TextDecoder('utf-8', {fatal:true}).decode(bytes);
    if (!raw.endsWith('\n')) throw new Error('Pi 会话文件不完整');
    const [header,...entries] = raw.trimEnd().split('\n').map(line => JSON.parse(line));
    if (header.type !== 'session' || header.version !== 3 || header.id !== meta.piId) throw new Error('Pi 会话头格式或版本不支持');
    piSession.validateEntries(entries);
    const ids = new Set(entries.map(e => e.id));
    if (book.messages.some(m => m.sessionId === meta.id && m.piEntryId && !ids.has(m.piEntryId))) throw new Error('Pi 会话副本缺少消息');
    meta.piHeader = header; meta.piLeafId = entries.at(-1)?.id || null;
    let messageId;
    for (const entry of entries) {
      if (entry.customType === 'imagine.turn') messageId = entry.data.messageId;
      const m = entry.message;
      if (m?.role === 'toolResult') {
        const op = book.piOperations?.find(o => o.sessionId === meta.id && o.messageId === messageId && o.toolCallId === m.toolCallId);
        if (op) m.details = { ...m.details, path:op.path,changeId:op.changeId,documentId:op.documentId,changed:op.changed };
      }
      book.piEntries.push({ id:JSON.stringify([meta.id,entry.id]), sessionId:meta.id, entry });
    }
  }
  if (book.piOperations?.some(o => o.status === 'pending')) throw new Error('作品包含未完成的文件同步，请先在桌面端恢复');
  // Completed desktop operations are now represented in canonical tool-result
  // details and document versions. Never keep their large snapshots in the
  // frequently-read novels metadata row. Export reconstructs the desktop index.
  delete book.piOperations;
  const known = new Map(book.documents.map((d) => [d.path, d]));
  const docs = [];
  for (const [path, data] of Object.entries(files)) {
    if (path.startsWith(".imagine/") || path === "manifest.json") continue;
    normalizePath(path);
    if (!/\.(md|markdown|txt)$/i.test(path))
      throw new Error("首版作品包仅支持文本文件：" + path);
    if (data.length > 800000) throw new Error("单文件超过 800 KB");
    const content = new TextDecoder("utf-8", { fatal: true }).decode(data);
    const existing = known.get(path);
    if (existing && existing.content !== content)
      throw new Error("文稿和项目记录不一致，请先在桌面打开同步后重新导出");
    docs.push(
      existing || {
        ...domain.document(
          fileKind(path),
          path
            .split("/")
            .at(-1)
            .replace(/\.[^.]+$/, ""),
          content,
        ),
        path,
      },
    );
  }
  if (known.size && docs.length !== known.size)
    throw new Error("作品包缺少文稿或包含未同步文稿");
  book.documents = docs;
  book.agentRuns ??= [];
  const sessions = new Set(book.sessions.map((s) => s.id));
  const messages = new Set(book.messages.map((m) => m.id));
  if (
    sessions.size !== book.sessions.length ||
    messages.size !== book.messages.length ||
    !sessions.has(book.activeSessionId) ||
    book.messages.some((m) => !sessions.has(m.sessionId))
  )
    throw new Error("对话引用不正确");
  for (const run of book.agentRuns) {
    if (run.engine === "pi") continue;
    if (
      !sessions.has(run.sessionId) ||
      !messages.has(run.messageId) ||
      !Array.isArray(run.steps) ||
      !run.receipts ||
      !Array.isArray(run.transcript) ||
      !["openai", "anthropic"].includes(run.protocol)
    )
      throw new Error("执行记录不完整");
    for (const step of run.steps) {
      if (
        !Array.isArray(step.calls) ||
        !Array.isArray(step.observed) ||
        !step.assistantMessage
      )
        throw new Error("执行步骤不完整");
    }
  }
  for (const h of book.history) {
    if (!Array.isArray(h.snapshot) || !Array.isArray(h.changes))
      throw new Error("历史记录格式错误");
    for (const d of h.snapshot) {
      normalizePath(d.path);
      domain.string(d.content, "历史文稿");
    }
  }
  for (const m of book.messages)
    if (m.status === "running") {
      m.status = "interrupted";
      m.error = "导入前的生成已中断，可继续执行。";
    }
  const canonical = book.piEntries; delete book.piEntries;
  const result = remap(book);
  const remapId = id => result.ids.get(id) || id;
  for (const r of canonical) if (r.entry.customType === 'imagine.turn' && !result.ids.has(r.entry.data.messageId)) result.ids.set(r.entry.data.messageId, crypto.randomUUID());
  result.book.piEntries = canonical.map(r => {
    const entry = structuredClone(r.entry), sessionId = remapId(r.sessionId);
    if (entry.type === 'custom' && ['imagine.turn','imagine.attempt'].includes(entry.customType)) {
      entry.data.messageId = remapId(entry.data.messageId); entry.data.runId = remapId(entry.data.runId);
    }
    if (entry.message?.role === 'toolResult' && entry.message.details) for (const key of ['changeId','documentId']) entry.message.details[key] = remapId(entry.message.details[key]);
    return { id:JSON.stringify([sessionId,entry.id]),sessionId,entry };
  });
  for (const meta of result.book.sessions.filter(s => s.engine === 'pi')) {
    meta.piId = crypto.randomUUID(); meta.piFile = meta.piId + '.jsonl';
    meta.piHeader = { ...meta.piHeader,type:'session',version:3,id:meta.piId,cwd:'.',timestamp:meta.piHeader?.timestamp || new Date().toISOString() };
    if (result.book.piEntries.some(r => r.sessionId === meta.id)) piSession.project(result.book,meta,false);
  }
  piSession.archiveLegacy(result.book);
  const s = new mobileDomain.MobileStore(result.book);
  s.validate(s.state);
  if (files[".imagine/drafts.json"]) {
    const drafts = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(
        files[".imagine/drafts.json"],
      ),
    );
    if (!Array.isArray(drafts)) throw new Error("草稿格式不正确");
    result.book.mobileDrafts = drafts.map((d) => {
      domain.string(d.content, "草稿");
      const copy = { ...d, novelId: result.book.id };
      if (d.sessionId) {
        if (!sessions.has(d.sessionId)) throw new Error("草稿对话不存在");
        copy.sessionId = result.ids.get(d.sessionId);
        if (d.editMessageId) copy.editMessageId = result.ids.get(d.editMessageId);
      } else {
        if (!known.has(book.documents.find((x) => x.id === d.id)?.path))
          throw new Error("草稿文稿不存在");
        copy.id = result.ids.get(d.id);
        if (!Number.isInteger(d.baseRevision))
          throw new Error("草稿基础版本不正确");
      }
      return copy;
    });
  }
  return result.book;
}
export const markdownExport = (book) =>
  "# " +
  book.title +
  "\n\n" +
  book.documents.map((d) => "## " + d.title + "\n\n" + d.content).join("\n\n");
