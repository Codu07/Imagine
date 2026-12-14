import "./style.css";
import MarkdownIt from "markdown-it";
import { App } from "@capacitor/app";
import { Keyboard } from "@capacitor/keyboard";
import { Filesystem, Directory } from "@capacitor/filesystem";
import { Share } from "@capacitor/share";
import repoModule from "../shared/repository.cjs";
import agentModule from "../shared/mobile-agent.cjs";
import providers from "../shared/providers.cjs";
import providerConfig from "../shared/provider-config.js";
import modelDiscovery from "../shared/model-discovery.cjs";
import "../renderer/appearance.js";
import appPackage from "../../package.json";
import prompt from "../../prompts/writing-agent.md?raw";
import {
  Native,
  isNative,
  driver,
  transport,
} from "../adapters/mobile/native.js";
import { PreviewDriver } from "../adapters/mobile/preview.js";
import { exportProject, importProject, markdownExport } from "./exchange.js";
import { createDrawer } from "./drawer.js";

const repo = new repoModule.Repository(isNative ? driver : new PreviewDriver());
const md = new MarkdownIt({ html: false, linkify: false, breaks: true });
const appearance = window.ImagineAppearance;
const markdownCache = new Map(), messageCache = new Map(), detailsCache = new Map();
function markdown(text = "") {
  if (markdownCache.has(text)) return markdownCache.get(text);
  const html = md.render(text); markdownCache.set(text, html);
  if (markdownCache.size > 120) markdownCache.delete(markdownCache.keys().next().value);
  return html;
}
const routeKey = () => JSON.stringify(route);
let navigationToken = 0, refreshPromise, refreshPending = false, usageTimer, usageToken = 0, usageRunning = false, usagePending = false;
let editingMessageId = null, conversationRows = [];
let usageDetails = null;
let composerObserver;

// Small, consistent icons retain accessible names on their buttons.
const icons = {
  menu: '<path d="M4 6h16M4 12h16M4 18h16"/>',
  more: '<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>',
  back: '<path d="m14 5-7 7 7 7"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  send: '<path d="M12 19V5m-6 6 6-6 6 6"/>',
  stop: '<rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor" stroke="none"/>',
  edit: '<path d="m15 5 4 4M4 20l5-1L20 8a2.8 2.8 0 0 0-4-4L5 15Z"/>',
  file: '<path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9Zm0 0v6h6M8 13h8M8 17h5"/>',
  chevron: '<path d="m6 9 6 6 6-6"/>',
  check: '<path d="m5 12 4 4L19 6"/>',
  settings: '<path d="M4 7h16M4 17h16"/><circle cx="9" cy="7" r="3" fill="var(--canvas)"/><circle cx="15" cy="17" r="3" fill="var(--canvas)"/>',
};
const icon = name => `<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[name]}</svg>`;

const $ = (s) => document.querySelector(s),
  escape = (s) =>
    String(s ?? "").replace(
      /[&<>"']/g,
      (c) =>
        ({
          "&": "&amp;",
          "<": "&lt;",
          ">": "&gt;",
          '"': "&quot;",
          "'": "&#39;",
        })[c],
    );
const app = $("#app"),
  dialog = $("#dialog");
let route = { page: "library" },
  book = null,
  providersList = [],
  selectedProvider = null,
  editor = null,
  draftTimer,
  composition = false,
  toastTimer,
  renderToken = 0,
  deltaTimer,
  keyboardVisible = false,
  busy = false;
let visibleMessages = 40,
  newContent = false;
const agent = new agentModule.MobileAgent(repo, transport, prompt, onAgent);
const directoryStates = new Map();
let directoryWrite = Promise.resolve();
const navigation = createDrawer({
  app,
  getContent: navigationContent,
  canOpen: () => route.page === "work" && !!book && !dialog.open,
});
function toast(message) {
  $("#toast").textContent = message;
  $("#toast").classList.add("visible");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $("#toast").classList.remove("visible"), 4500);
}
const act =
  (fn) =>
  async (...args) => {
    try {
      await fn(...args);
    } catch (e) {
      toast(e.message || String(e));
    }
  };
function shell(title, subtitle, content, footer = "", actions = "", workspace = false, beforeTabs = "") {
  composerObserver?.disconnect();
  usageDetails = null;
  navigation.setEnabled(workspace);
  app.innerHTML = `<div class="shell ${workspace ? 'workspace' : ''}"><header class="topbar row"><button class="icon-button ${workspace ? "navigation-trigger" : ""}" data-action="${workspace ? "open-navigation" : "back"}" aria-label="${workspace ? route.tab === "chat" ? "打开对话列表" : "打开文稿目录" : "返回"}" ${workspace ? `aria-expanded="${navigation.isOpen}" aria-controls="navigation-drawer"` : ""}>${icon(workspace ? 'menu' : 'back')}</button><div class="grow"><strong ${workspace ? 'id="work-title"' : ""} title="${escape(title)}">${escape(title)}</strong><small>${escape(subtitle)}</small></div>${beforeTabs}${workspace ? tabs() : ''}${actions}</header>${content}${footer}</div>`;
}
function modal(title, content) {
  closeModelMenu();
  navigation.close({ restoreFocus: false });
  dialog.innerHTML = `<div class="dialog-head"><h2>${escape(title)}</h2><button data-action="close" aria-label="关闭">×</button></div>${content}`;
  if (!dialog.open) dialog.showModal();
}
const menu = (title, items) =>
  modal(
    title,
    `<div class="menu">${items.map(([action, label, id]) => `<button data-action="${action}" ${id ? `data-id="${escape(id)}"` : ""}>${escape(label)}</button>`).join("")}</div>`,
  );
function closeModelMenu({ restoreFocus = false } = {}) {
  const panel = $("#model-menu");
  if (!panel || panel.hidden) return false;
  panel.hidden = true;
  $("#model-label")?.setAttribute("aria-expanded", "false");
  if (restoreFocus) $("#model-label")?.focus({ preventScroll: true });
  return true;
}
function positionModelMenu() {
  const panel = $("#model-menu"), frame = $(".composer-box");
  if (!panel || panel.hidden || !frame) return;
  const top = Math.max((window.visualViewport?.offsetTop || 0) + 8, $(".topbar")?.getBoundingClientRect().bottom || 0);
  panel.style.maxHeight = Math.max(0, Math.min(320, Math.floor(frame.getBoundingClientRect().top - top - 8))) + "px";
  revealModelOption(panel.querySelector('[aria-checked="true"]'));
}
function revealModelOption(option) {
  const list = option?.closest('.model-menu-options');
  if (!list) return;
  const item = option.getBoundingClientRect(), bounds = list.getBoundingClientRect();
  // Scroll only the options, never the conversation or the page viewport.
  if (item.top < bounds.top) list.scrollTop += item.top - bounds.top;
  else if (item.bottom > bounds.bottom) list.scrollTop += item.bottom - bounds.bottom;
}
function toggleModelMenu(event) {
  if (closeModelMenu()) return;
  const panel = $("#model-menu"), trigger = $("#model-label");
  if (!panel || !trigger) return;
  if (agent.active || agent.starting) { toast("请先停止生成，再切换模型"); return; }
  panel.innerHTML = `<div class="model-menu-options" role="group">${providersList.map(p => `<button class="model-option" role="menuitemradio" aria-checked="${p.id === selectedProvider?.id}" tabindex="-1" data-action="select-provider" data-id="${escape(p.id)}"><span class="model-option-label"><strong>${escape(p.name)}</strong><small>${escape(p.model)}</small></span><span class="model-option-check" aria-hidden="true">${p.id === selectedProvider?.id ? icon('check') : ''}</span></button>`).join('') || '<p class="model-menu-empty">还没有配置模型</p>'}</div><button class="model-menu-settings" role="menuitem" tabindex="-1" data-action="settings">${providersList.length ? '模型设置' : '添加模型'}</button>`;
  panel.hidden = false;
  trigger.setAttribute("aria-expanded", "true");
  positionModelMenu();
  if (event?.detail === 0) (panel.querySelector('[aria-checked="true"]') || panel.querySelector('button'))?.focus({ preventScroll: true });
}
async function inputDialog(title, fields, submit) {
  await persistDraft();
  await remember();
  modal(
    title,
    `<form id="input-form">${fields.map((f) => `<label>${escape(f.label)}${f.multiline ? `<textarea name="${f.name}" rows="4" maxlength="${f.max || 10000}">${escape(f.value || "")}</textarea>` : `<input name="${f.name}" value="${escape(f.value || "")}" maxlength="${f.max || 80}" ${f.required ? "required" : ""}>`}</label>`).join("")}<button class="primary" type="submit">保存</button></form>`,
  );
  $("#input-form").onsubmit = act(async (e) => {
    e.preventDefault();
    const values = Object.fromEntries(new FormData(e.currentTarget));
    await submit(values);
    await repo.set("ui_state", "route", route);
    dialog.close();
    await render();
  });
}
async function persistDraft() {
  clearTimeout(draftTimer);
  if (editor) {
    await repo.set("drafts", "document:" + editor.id, {
      ...editor,
      updatedAt: Date.now(),
    });
    $("#save-status") && ($("#save-status").textContent = "草稿已保存");
  } else if (route.page === "work" && route.tab === "chat" && $("#prompt")) {
    await repo.set("drafts", "session:" + route.sessionId, {
      content: $("#prompt").value,
      editMessageId: editingMessageId,
      novelId: route.bookId,
      sessionId: route.sessionId,
      updatedAt: Date.now(),
    });
  }
}
async function remember() {
  if (route.page === "work" && $("#scroll"))
    await repo.set(
      "ui_state",
      "scroll:" +
        route.bookId +
        ":" +
        route.tab +
        ":" +
        (route.tab === "chat" ? route.sessionId : route.docId),
      { top: $("#scroll").scrollTop },
    );
}
async function navigate(next) {
  const intent = ++navigationToken;
  ++renderToken; ++usageToken;
  navigation.close({ restoreFocus: false });
  closeModelMenu();
  if (dialog.open) dialog.close();
  await persistDraft();
  await remember();
  if (intent !== navigationToken) return;
  editor = null;
  editingMessageId = null;
  composition = false;
  route = next;
  newContent = false;
  visibleMessages = 40;
  await repo.set("ui_state", "route", route);
  await render();
}
async function refreshBook(token = renderToken) {
  const key = routeKey(), id = route.bookId;
  const next = id ? await repo.view(id, route.docId, route.sessionId, route.page === "edit" || route.tab === "document") : null;
  if (id && !directoryStates.has(id)) {
    const saved = await repo.get("ui_state", "navigation:" + id);
    if (!directoryStates.has(id)) directoryStates.set(id, new Set(Array.isArray(saved?.closedDirectories) ? saved.closedDirectories : []));
  }
  if (key !== routeKey() || token !== renderToken) return false;
  book = next; return true;
}
async function render() {
  const token = ++renderToken;
  if (!await refreshBook(token)) return;
  if (token !== renderToken) return;
  if (route.page === "library") return renderLibrary();
  if (route.page === "settings") return renderSettings();
  if (route.page === "files") return renderFiles();
  if (route.page === "history") return renderHistory();
  if (route.page === "edit") return renderEditor();
  if (route.page === "work") return renderWork();
}
async function renderLibrary() {
  const key = routeKey();
  const books = await repo.books();
  if (key !== routeKey()) return;
  const trash = route.trash;
  const listed = books.filter((b) => !!b.deletedAt === !!trash);
  composerObserver?.disconnect();
  navigation.setEnabled(false);
  app.innerHTML = `<div class="shell library-shell"><header class="topbar row between"><span class="brand">Imagine</span><div class="row"><button data-action="${trash ? "library" : "trash"}">${trash ? "作品库" : "回收站"}</button><button class="icon-button" data-action="settings" aria-label="设置">${icon('settings')}</button></div></header><main class="content library"><div class="library-heading row between"><h1>${trash ? "回收站" : "我的作品"}<small>${listed.length}</small></h1>${!trash ? '<button data-action="import">导入作品</button>' : ''}</div>${trash ? '<p class="muted">移出的作品保存在本机，点按即可恢复。</p>' : ''}${listed.map((b) => `<article class="book"><span class="cover" aria-hidden="true">${escape(b.title.slice(0, 1))}</span><button class="open-book" data-action="${trash ? "restore-book" : "open-book"}" data-id="${b.id}"><strong>${escape(b.title)}</strong><small>${escape(trash ? "点按恢复" : b.description?.slice(0, 64) || "继续创作")}</small></button>${!trash ? `<button class="icon-button" data-action="book-menu" data-id="${b.id}" aria-label="${escape(b.title)}的操作">${icon('more')}</button>` : ''}</article>`).join('') || '<div class="empty library-empty"><h2>从一个念头开始</h2><p>新建作品，写下你的第一个故事。</p></div>'}${!isNative ? '<p class="preview-notice">浏览器预览 · 独立测试数据</p>' : ''}</main>${!trash ? `<button class="library-create primary" data-action="new-book">${icon('plus')}新建作品</button>` : ''}</div>`;
}
function tabs() {
  return `<nav class="tabs" aria-label="工作区"><button data-action="chat" aria-pressed="${route.tab === "chat"}" class="${route.tab === "chat" ? "active" : ""}">对话</button><button data-action="document" aria-pressed="${route.tab === "document"}" class="${route.tab === "document" ? "active" : ""}">文稿</button></nav>`;
}
function activity(run) {
  if (!run) return "";
  if (!run.steps) return `<div class="activity" data-run-id="${run.id || run.messageId}"><button data-action="load-activity" data-id="${run.id || run.messageId}">思考与工具 · ${run.rounds || 0} 轮 <span aria-hidden="true">›</span></button></div>`;
  if (!run.steps.length && !run.partial) return "";
  return `<details class="activity" data-run-id="${run.id || run.messageId}"><summary>思考与工具 · ${run.steps.length} 轮</summary>${run.partial?.text || run.partial?.reasoning ? `<details><summary>中断时的片段（不完整）</summary><pre>${escape(run.partial.reasoning || "")}\n${escape(run.partial.text || "")}</pre></details>` : ""}${(run.interruptedThinking || []).map(p => `<details><summary>中断时的思考</summary><pre>${escape(p.text)}</pre></details>`).join("")}${run.steps.map((s,i) => `<section class="activity-round"><small>第 ${i + 1} 轮</small>${s.reasoning ? `<details class="thinking-record"><summary>思考内容</summary><pre>${escape(s.reasoning)}</pre></details>` : ""}${s.text && (s.calls.length || i < run.steps.length - 1 || ['error','aborted'].includes(s.stopReason)) ? `<div class="activity-text">${markdown(s.text)}</div>` : ""}${s.calls.map(c => {
    const receipt = run.receipts[c.id], { observation, result, ...display } = receipt || {};
    let path; try { const args = JSON.parse(c.arguments); path = args.path || args.file_path; } catch {}
    const document = book.documents.find(d => d.path === path);
    return `<div class="tool-record"><details><summary>${escape(c.name)}${path ? ' · ' + escape(path) : ''} · ${receipt?.success ? "已完成" : receipt ? "未成功" : "待执行"}</summary><small>参数</small><pre>${escape(c.arguments)}</pre>${receipt ? `<small>结果</small><pre>${escape(result ? (result.content || []).filter(c => c.type === 'text').map(c => c.text).join('\n') : JSON.stringify(display, null, 2))}</pre>` : ""}</details>${document ? `<button class="preview-link" data-action="preview-document" data-id="${document.id}">预览文稿</button>` : ""}</div>`;
  }).join("")}</section>`).join("")}</details>`;
}
function isArchived() { return book?.sessions.find(s => s.id === route.sessionId)?.engine !== "pi"; }
function messageMarkup(m) {
  const canEdit = !isArchived() && !agent.active && m.role === "user" && m.id === conversationRows.findLast(r => r.value.role === "user")?.value.id;
  const hasReply = m.role === "user" && conversationRows.some(r => r.value.agentMessageId === m.id);
  const meta = hasReply ? null : book.agentRuns.find((r) => r.messageId === (m.agentMessageId || m.id));
  const detail = detailsCache.get(meta?.id || meta?.messageId);
  const run = detail && detail.detailVersion === meta?.detailVersion ? detail : meta;
  const change = book.history.find((h) => h.id === m.changeId);
  const signature = JSON.stringify([m, change?.id, change?.rolledBack, run?.rounds, run?.detailVersion, !!run?.steps, canEdit]);
  const cached = messageCache.get(m.id);
  if (cached?.signature === signature) return cached.html;
  const html = `<article data-message-id="${m.id}" class="message ${m.role}"><div class="who ${m.role === "user" || m.changeId ? "sr-only" : ""}">${m.role === "user" ? "你" : "Imagine"}</div>${m.role === "assistant" ? activity(run) : ""}${m.text ? `<div class="bubble">${m.role === "user" ? escape(m.text) : markdown(m.text)}</div>` : ""}${change ? `<details class="change"><summary>文稿已更新 · ${escape(change.title.replace(/^(write|edit) · /, ""))}</summary><div class="row"><button data-action="view-change" data-id="${change.id}">查看修改</button><button data-action="rollback" data-id="${change.id}" ${change.rolledBack ? "disabled" : ""}>${change.rolledBack ? "已回滚" : "回滚"}</button></div></details>` : ""}${canEdit ? `<button class="edit-message" data-action="edit-message" data-id="${m.id}" aria-label="编辑重发" title="编辑重发">${icon("edit")}</button>` : ""}${m.role === "user" ? activity(run) : ""}${m.error ? `<p class="error">${escape(m.error)}</p>` : ""}${!isArchived() && ["failed", "interrupted", "cancelled"].includes(m.status) ? `<button class="outline" data-action="continue" data-id="${m.id}">继续执行</button>` : ""}</article>`;
  messageCache.set(m.id, { signature, html });
  if (messageCache.size > 160) messageCache.delete(messageCache.keys().next().value);
  return html;
}
async function renderWork() {
  const token = renderToken;
  if (!book || book.deletedAt) return navigate({ page: "library" });
  route.sessionId = book.sessions.some((s) => s.id === route.sessionId)
    ? route.sessionId
    : book.activeSessionId;
  const current =
    book.documents.find((d) => d.id === route.docId) || book.documents[0];
  route.docId = current?.id;
  const session = book.sessions.find((s) => s.id === route.sessionId);
  const extra =
    `<button class="icon-button" data-action="work-menu" aria-label="作品操作">${icon('more')}</button>`;
  if (route.tab === "document") {
    shell(
      current?.title || "选择文稿",
      book.title,
      `<main class="content document" id="scroll">${current ? markdown(current.content || "这份文稿还是空白。") : '<p class="empty">还没有文稿</p>'}</main>`,
      "",
      extra,
      true,
      `<button class="icon-button" data-action="edit" aria-label="编辑文稿" ${current ? "" : "disabled"}>${icon("edit")}</button>`,
    );
  } else {
    const rows = await repo.messages(
      book.id,
      route.sessionId,
      Number.MAX_SAFE_INTEGER,
      visibleMessages,
    );
    const draft = await repo.get("drafts", "session:" + route.sessionId);
    if (token !== renderToken) return;
    conversationRows = rows;
    editingMessageId = draft?.editMessageId || null;
    shell(
      session?.title || "对话",
      book.title,
      `<main class="content messages" id="scroll">${rows.length === visibleMessages ? '<button class="outline" data-action="older">加载更早消息</button>' : ""}<div id="message-list">${rows.map((r) => messageMarkup(r.value)).join("") || '<div class="chat-empty"><span class="brand">Imagine</span><h2>今天，故事从哪里开始？</h2><p>一个人物、一段情节，或一句突然想到的对白。</p></div>'}</div><div id="live"></div>${isArchived() ? '<div class="archived-notice"><p>这段旧对话已封存，消息、文稿和版本记录仍保留。</p><button class="primary" data-action="new-session">新建对话继续创作</button></div>' : ""}</main>`,
      `<footer class="compose" ${isArchived() ? "hidden" : ""}><div id="edit-banner" ${editingMessageId ? "" : "hidden"}>编辑重发 · 原回复保留在旧分支 <button data-action="cancel-edit">取消</button></div><div class="composer-box"><textarea id="prompt" aria-label="创作消息" placeholder="聊聊你的故事…" rows="1" maxlength="20000">${escape(draft?.content || "")}</textarea><div class="compose-tools"><button class="grow" data-action="choose-provider" id="model-label" aria-haspopup="menu" aria-controls="model-menu" aria-expanded="false" title="${escape(selectedProvider?.name || '选择模型')}"><span class="compose-choice"><span class="compose-choice-label">${escape(selectedProvider?.name || "选择模型")}</span>${icon('chevron')}</span></button><button id="context-usage" data-action="usage" aria-label="查看上下文用量" title="查看上下文用量">—</button><button class="primary icon-button" data-action="stop" id="stop" aria-label="停止生成" ${agent.active ? "" : "hidden"}>${icon('stop')}</button><button class="primary icon-button" data-action="send" id="send" aria-label="发送消息" ${agent.active ? "hidden disabled" : ""}>${icon('send')}</button></div><div id="model-menu" class="model-menu" role="menu" aria-label="选择模型" hidden></div></div><div id="budget-warning" class="error" role="status" hidden>上下文超出模型窗口，请减少参考内容或新建对话。</div></footer>`,
      extra,
      true,
    );
    $("#message-list").querySelectorAll("[data-message-id]").forEach(n => n._html = messageCache.get(n.dataset.messageId)?.html);
    bindDraft($("#prompt"));
    resizePrompt();
    composerObserver = new ResizeObserver(() => {
      const compose = $(".compose"), frame = $(".shell");
      if (compose && frame) frame.style.setProperty("--compose-height", compose.getBoundingClientRect().height + "px");
      positionModelMenu();
    });
    composerObserver.observe($(".compose"));
    renderLive();
    scheduleUsage();
  }
  navigation.refresh();
  const saved = await repo.get(
    "ui_state",
    "scroll:" +
      route.bookId +
      ":" +
      route.tab +
      ":" +
      (route.tab === "chat" ? route.sessionId : route.docId),
  );
  if (token !== renderToken) return;
  if ($("#scroll"))
    $("#scroll").scrollTop =
      saved?.top ?? (route.tab === "chat" ? $("#scroll").scrollHeight : 0);
}
function renderLive() {
  if (!$("#live")) return;
  const run = agent.active;
  if (!run || run.sessionId !== route.sessionId) {
    $("#live").innerHTML = "";
    delete $("#live").dataset.runId;
    return;
  }
  const near =
    $("#scroll").scrollHeight -
      $("#scroll").scrollTop -
      $("#scroll").clientHeight <
    100;
  const live = $("#live");
  if (live.dataset.runId !== run.id) {
    live.dataset.runId = run.id;
    live.innerHTML = '<article class="message assistant"><div class="who"></div><details class="activity" hidden><summary>正在思考</summary><pre></pre></details><div class="bubble"></div></article>';
    live.querySelector("details").addEventListener("toggle", renderLive);
    live._text = undefined;
  }
  live.querySelector(".who").textContent = "Imagine · " + run.phase;
  const thinking = live.querySelector("details"); thinking.hidden = !run.reasoning;
  thinking.querySelector("summary").textContent = "思考 · " + run.reasoning.length.toLocaleString() + " 字符";
  if (thinking.open) thinking.querySelector("pre").textContent = run.reasoning;
  if (live._text !== run.text) { live.querySelector(".bubble").innerHTML = md.render(run.text); live._text = run.text; }
  if (near) $("#scroll").scrollTop = $("#scroll").scrollHeight;
  else if (!newContent) {
    newContent = true;
    const b = document.createElement("button");
    b.className = "new-content";
    b.textContent = "↓";
    b.setAttribute("aria-label", "跳到最新内容");
    b.title = "跳到最新内容";
    b.dataset.action = "bottom";
    $(".shell").append(b);
  }
}
function reconcileMessages(rows) {
  const list = $("#message-list"); if (!list) return;
  const remaining = new Map([...list.querySelectorAll(":scope > [data-message-id]")].map(n => [n.dataset.messageId, n]));
  if (!remaining.size) list.replaceChildren();
  let cursor = list.firstElementChild;
  for (const { value: m } of rows) {
    const html = messageMarkup(m); let node = remaining.get(m.id);
    remaining.delete(m.id);
    if (!node || node._html !== html) {
      const template = document.createElement("template"); template.innerHTML = html;
      const replacement = template.content.firstElementChild; replacement._html = html;
      if (node) { const opened = [...node.querySelectorAll("details")].map(d => d.open); replacement.querySelectorAll("details").forEach((d, i) => d.open = opened[i] || false); const wasCursor = node === cursor; node.replaceWith(replacement); if (wasCursor) cursor = replacement; }
      node = replacement;
    }
    if (node !== cursor) list.insertBefore(node, cursor);
    cursor = node.nextElementSibling;
  }
  for (const node of remaining.values()) node.remove();
}
async function refreshConversation() {
  if (route.page !== "work") return;
  if (route.tab === "document") {
    // A run may create documents while the user is reading. Keep its directory
    // current without loading document bodies, run records or replacing the reader.
    const key = routeKey(), token = renderToken, id = route.bookId;
    const [documents, sessions] = await Promise.all([
      repo.driver.query({ table: "documents", owner: id, omit: ["content"] }),
      repo.driver.query({ table: "sessions", owner: id, omit: ["styleGuide"] }),
    ]);
    if (key !== routeKey() || token !== renderToken || book?.id !== id) return;
    const previous = new Map(book.documents.map(d => [d.id, d]));
    book.documents = documents.map(({ value: d }) => previous.get(d.id)?.revision === d.revision ? { ...previous.get(d.id), ...d } : d);
    book.sessions = sessions.map(r => r.value);
    const current = book.documents.find(d => d.id === route.docId);
    if (current && $("#work-title")) { $("#work-title").textContent = current.title; $("#work-title").title = current.title; }
    navigation.refresh();
    return;
  }
  const key = routeKey(), token = renderToken, sc = $("#scroll"); if (!sc) return;
  const top = sc.scrollTop, near = sc.scrollHeight - top - sc.clientHeight < 100;
  const next = await repo.view(route.bookId, route.docId, route.sessionId, false);
  const rows = await repo.messages(next.id, route.sessionId, Number.MAX_SAFE_INTEGER, visibleMessages);
  if (key !== routeKey() || token !== renderToken || sc !== $("#scroll")) return;
  for (const run of next.agentRuns) {
    const id = run.id || run.messageId;
    const node = document.querySelector(`details.activity[data-run-id="${id}"]`);
    if (detailsCache.has(id) && detailsCache.get(id).detailVersion !== run.detailVersion) {
      detailsCache.delete(id);
      if (node?.open) detailsCache.set(id, await repo.run(id, { transcript: false }));
    }
  }
  if (key !== routeKey() || token !== renderToken || sc !== $("#scroll")) return;
  book = next; conversationRows = rows;
  reconcileMessages(rows); renderLive();
  $("#send").disabled = !!agent.active || busy; $("#send").hidden = !!agent.active; $("#stop").hidden = !agent.active;
  const session = book.sessions.find(s => s.id === route.sessionId);
  if (session && $("#work-title")) {
    $("#work-title").textContent = session.title;
    $("#work-title").title = session.title;
  }
  navigation.refresh();
  sc.scrollTop = near ? sc.scrollHeight : top; scheduleUsage();
}
function updateConversation() {
  refreshPending = true;
  if (!refreshPromise) refreshPromise = (async () => {
    try { while (refreshPending) { refreshPending = false; await refreshConversation(); } }
    finally { refreshPromise = null; }
  })();
  return refreshPromise;
}
function scheduleUsage() {
  clearTimeout(usageTimer); ++usageToken;
  if (composition) return;
  usageTimer = setTimeout(() => void act(refreshUsage)(), 250);
}
async function refreshUsage() {
  if (usageRunning) { usagePending = true; return; }
  if (composition || !$("#context-usage")) return;
  const key = routeKey(), token = usageToken, node = $("#context-usage"); usageRunning = true;
  try {
    const usage = await agent.contextUsage({ novelId: route.bookId, sessionId: route.sessionId, documentId: route.contextNone ? null : route.docId, draft: $("#prompt")?.value || "" }, selectedProvider);
    if (token !== usageToken || key !== routeKey() || node !== $("#context-usage") || composition) return;
    const percent = usage ? ((usage.inputTokens + usage.outputTokens) / usage.windowTokens * 100).toFixed(1) : null;
    const over = !!usage && usage.inputTokens + usage.outputTokens > usage.windowTokens;
    usageDetails = usage;
    node.textContent = percent === null ? "—" : `${percent}%`;
    node.title = percent === null ? "配置模型后显示上下文用量" : `上下文 ${percent}% · 点按查看详情`;
    node.setAttribute("aria-label", node.title);
    node.classList.toggle("error", over);
    $("#budget-warning").hidden = !over;
  } finally { usageRunning = false; if (usagePending) { usagePending = false; scheduleUsage(); } }
}
function onAgent(e) {
  if (e.type === "error") toast(e.message);
  if (e.type === "delta") {
    if (!deltaTimer) deltaTimer = setTimeout(() => { deltaTimer = null; renderLive(); scheduleUsage(); }, 50);
  } else if (e.novelId === route.bookId) void act(updateConversation)();
}
function documentTree() {
  const tree = { files: [], directories: new Map() };
  for (const doc of book.documents) {
    const parts = doc.path.split("/"); parts.pop(); let node = tree;
    for (const part of parts) { if (!node.directories.has(part)) node.directories.set(part, { files: [], directories: new Map() }); node = node.directories.get(part); }
    node.files.push(doc);
  }
  const closed = directoryStates.get(book.id) || new Set();
  const list = (node, parent = "") => [...node.directories].map(([name, child]) => {
    const path = parent + name + "/";
    return `<details class="file-directory" data-owner="${book.id}" data-directory="${escape(path)}" ${closed.has(path) ? "" : "open"}><summary><span class="directory-chevron" aria-hidden="true">▾</span>${escape(name)}</summary><div class="directory-children">${list(child, path)}</div></details>`;
  }).join("") + node.files.map(d => `<button class="file-row ${d.id === route.docId ? "selected" : ""}" data-action="select-document" data-id="${d.id}" ${d.id === route.docId ? 'aria-current="true"' : ""}><span class="file-icon" aria-hidden="true">${icon("file")}</span><span class="grow">${escape(d.title)}<small>${(d.contentLength ?? d.content?.length ?? 0).toLocaleString()} 字符</small></span>${d.id === route.docId ? '<span aria-hidden="true">✓</span>' : ""}</button>`).join("");
  return list(tree);
}
function navigationContent() {
  const chat = route.tab === "chat";
  const label = chat ? "对话列表" : "文稿目录";
  return { label, html: `<header class="navigation-heading row"><div class="grow"><small>${escape(book.title)}</small><h2>${chat ? "对话" : "文稿目录"}</h2></div><button data-action="close-navigation" aria-label="收起侧栏">×</button></header><div class="navigation-create row">${chat ? '<button class="primary grow" data-action="new-session">＋ 新建对话</button>' : '<button class="primary grow" data-action="new-chapter">＋ 新建章节</button><button class="outline" data-action="new-file">新建文件</button>'}</div><nav class="navigation-list" aria-label="${label}">${chat ? book.sessions.map(s => `<div class="navigation-session ${s.id === route.sessionId ? "selected" : ""}"><button class="grow" data-action="select-session" data-id="${s.id}" ${s.id === route.sessionId ? 'aria-current="true"' : ""}><strong>${escape(s.title)}${s.engine !== "pi" ? " · 已封存" : ""}</strong>${s.id === route.sessionId ? '<small>当前对话</small>' : ""}</button><button data-action="session-menu" data-id="${s.id}" aria-label="${escape(s.title)}的操作">•••</button></div>`).join("") : documentTree() || '<p class="muted">还没有文稿</p>'}</nav><footer class="navigation-footer row between"><button data-action="library">‹ 作品库</button><button data-action="settings">设置</button></footer>` };
}
function renderFiles() {
  shell(book.title, route.selectContext ? "选择参考文稿" : "文稿目录", `<main class="content">${documentTree()}<button class="outline" data-action="new-chapter" style="margin-top:20px">＋ 新建章节</button><button data-action="new-file">＋ 新建文件</button></main>`);
}
async function renderEditor() {
  const key = routeKey();
  const d = book.documents.find((d) => d.id === route.docId);
  if (!d) throw new Error("文稿不存在");
  const draft = await repo.get("drafts", "document:" + d.id);
  if (key !== routeKey()) return;
  editor = draft || {
    id: d.id,
    content: d.content,
    baseRevision: d.revision,
    novelId: book.id,
    title: d.title,
  };
  shell(
    d.title,
    "编辑文稿",
    `<textarea class="editor" id="editor" aria-label="文稿正文" maxlength="200000">${escape(editor.content)}</textarea>`,
    `<footer class="savebar row"><span class="grow ${editor.baseRevision !== d.revision ? "error" : ""}" id="save-status">${editor.baseRevision !== d.revision ? "文稿已有新版本，草稿仍保留" : draft ? "草稿已恢复" : "尚未修改"}</span><button data-action="editor-options">更多</button><button class="primary" data-action="save-document">保存</button></footer>`,
  );
  bindDraft($("#editor"));
}
function resizePrompt() {
  const node = $("#prompt");
  if (!node) return;
  node.style.height = "auto";
  node.style.height = Math.min(120, Math.max(32, node.scrollHeight)) + "px";
}
function bindDraft(node) {
  node.addEventListener("compositionstart", () => { composition = true; clearTimeout(draftTimer); clearTimeout(usageTimer); ++usageToken; });
  node.addEventListener("compositionend", () => {
    composition = false;
    scheduleDraft();
  });
  node.addEventListener("input", scheduleDraft);
}
function scheduleDraft() {
  if (!editor) resizePrompt();
  if (editor) editor.content = $("#editor").value;
  if (composition) return;
  scheduleUsage();
  clearTimeout(draftTimer);
  if ($("#save-status")) $("#save-status").textContent = "保存中…";
  draftTimer = setTimeout(() => void act(persistDraft)(), 500);
}
function renderHistory() {
  shell(
    book.title,
    "版本记录",
    `<main class="content">${book.history.map((h) => `<section class="history-item"><p>${escape(h.title)}</p><small>${escape(h.timestamp)} · v.${h.version}</small><div class="row"><button data-action="preview-history" data-id="${h.id}">查看</button><button data-action="restore-history" data-id="${h.id}">恢复此版本之前的文稿</button></div></section>`).join("") || '<p class="empty">还没有修改记录</p>'}</main>`,
  );
}
async function loadProviders() {
  providersList = (await repo.driver.query({ table: "providers" })).map(
    (r) => r.value,
  );
  const choice = await repo.get("ui_state", "selectedProvider");
  selectedProvider =
    providersList.find((p) => p.id === choice?.id) || providersList[0] || null;
}
async function renderSettings() {
  const key = routeKey();
  await loadProviders();
  if (key !== routeKey()) return;
  shell(
    "设置",
    "模型与本地数据",
    `<main class="content"><div class="settings-card"><h2>模型服务</h2><p>作品保存在手机。发送消息时，相关内容会发给你选择的模型服务商。</p>${providersList.map((p) => `<div class="row"><button class="grow" data-action="select-provider" data-id="${p.id}">${escape(p.name)} ${selectedProvider?.id === p.id ? "✓" : ""}<small style="display:block">${escape(p.model)}</small></button><button data-action="edit-provider" data-id="${p.id}">编辑</button><button data-action="delete-provider" data-id="${p.id}" aria-label="删除配置">×</button></div>`).join("")}<button class="primary" data-action="add-provider">添加模型</button></div><div class="settings-card"><h2>外观</h2><label>主题<select id="theme"><option value="dark">深色</option><option value="light">浅色</option><option value="system">跟随系统</option></select></label><button data-action="reset-appearance">恢复默认主题</button></div><div class="settings-card"><h2>本地保存</h2><p>请定期导出完整作品包。首版不会自动同步到电脑，也不会在锁屏后持续生成。卸载应用会删除本机作品；Android 系统自动备份已关闭。</p><p>Imagine Android ${appPackage.version} · ${isNative ? "本机应用" : "浏览器交互预览"}</p></div></main>`,
  );
  $("#theme").value = appearance.get().theme;
  $("#theme").onchange = e => appearance.update({ theme: e.target.value });

}
function providerForm(old) {
  if (agent.active) throw new Error("请先停止生成，再修改模型配置");
  const p = old || { ...providerConfig.presets.DeepSeek, limitMode: "auto" };
  modal("模型与 API", `<div class="presets">${Object.keys(providerConfig.presets).map(name => `<button type="button" data-preset="${name}" aria-pressed="false">${name}</button>`).join("")}</div><form id="provider-form">
    <label>名称<input name="name" required maxlength="80" value="${escape(p.name)}"></label>
    <label>API 地址<input name="baseUrl" required type="url" value="${escape(p.baseUrl)}" autocapitalize="off" spellcheck="false"></label>
    <label>协议<select name="protocol"><option value="openai">OpenAI compatible</option><option value="anthropic" ${p.protocol === "anthropic" ? "selected" : ""}>Anthropic</option></select></label>
    <label>模型<input name="model" list="model-options" required maxlength="150" value="${escape(p.model)}" autocapitalize="off" spellcheck="false"><datalist id="model-options"></datalist></label>
    <label>API Key<input name="apiKey" type="password" required autocomplete="off" placeholder="${old ? "重新填写密钥以保存配置" : "服务商提供的密钥"}"></label>
    <button type="button" id="fetch-models" class="outline">获取模型列表</button><small id="models-status" role="status"></small>
    <label>Token 参数<select name="limitMode"><option value="auto">按模型自动匹配</option><option value="manual">手动填写</option></select></label><small id="limits-help"></small>
    <label>最大输出<input name="maxTokens" type="number" min="256" max="1048576" required value="${p.maxTokens}"></label>
    <label>上下文窗口<input name="contextTokens" type="number" min="4096" max="2097152" required value="${p.contextTokens ?? 512000}"></label>
    <label class="check"><input name="thinkingEnabled" type="checkbox" ${p.thinkingEnabled ? "checked" : ""}>思考模式</label><small id="thinking-help"></small>
    <label id="effort-field" hidden>思考强度<select name="reasoningEffort"><option value="low">低</option><option value="high">高</option><option value="max">最高</option></select></label>
    <small>保存并测试会发送一条简短请求，可能产生少量费用。自动参数与桌面版使用同一份型号配置。</small>
    <div class="row"><button class="outline" type="submit" value="test">保存并测试</button><button class="primary" type="submit" value="save">保存并使用</button></div></form>`);
  const form = $("#provider-form"), controls = form.elements;
  controls.limitMode.value = p.limitMode || "manual"; controls.reasoningEffort.value = p.reasoningEffort || "max";
  const values = () => ({ ...Object.fromEntries(new FormData(form)), thinkingEnabled: controls.thinkingEnabled.checked, limitMode: controls.limitMode.value, maxTokens: controls.maxTokens.value, contextTokens: controls.contextTokens.value });
  const identity = () => JSON.stringify([controls.baseUrl.value, controls.protocol.value, controls.apiKey.value]);
  let discovery = 0, fetchedIdentity, fetched = [], fetchController;
  const update = () => {
    const v = values(), limits = providerConfig.limitsFor(v), features = providerConfig.capabilities(v);
    if (fetchedIdentity !== identity()) { fetched = []; fetchedIdentity = null; $("#models-status").textContent = ""; fetchController?.abort(); }
    $("#model-options").innerHTML = [...new Set([...providerConfig.modelOptionsFor(v), ...fetched])].map(id => `<option value="${escape(id)}"></option>`).join("");
    if (!limits && controls.limitMode.value === "auto") controls.limitMode.value = "manual";
    controls.limitMode.querySelector('[value="auto"]').disabled = !limits;
    const auto = controls.limitMode.value === "auto";
    controls.maxTokens.disabled = controls.contextTokens.disabled = auto;
    if (auto) { controls.maxTokens.value = limits.maxTokens; controls.contextTokens.value = limits.contextTokens; }
    $("#limits-help").textContent = auto ? "自动匹配窗口，并按剩余上下文调整本轮输出。" + (limits.note || "") : "手动预算须与服务商实际能力一致；不会静默截断历史。";
    controls.thinkingEnabled.disabled = features.thinking !== "toggle";
    if (features.thinking !== "toggle") controls.thinkingEnabled.checked = features.thinking === "always";
    $("#thinking-help").textContent = features.thinking === "always" ? "该型号固定使用思考模式" : features.thinking === "toggle" ? "可展开查看思考内容" : "该地址和型号未配置思考参数";
    $("#effort-field").hidden = !features.reasoningEfforts?.length;
    controls.reasoningEffort.disabled = !features.reasoningEfforts?.length;
    document.querySelectorAll("[data-preset]").forEach(b => b.setAttribute("aria-pressed", String(providerConfig.vendorFor(v) === b.dataset.preset)));
  };
  for (const name of ["baseUrl", "protocol", "model", "apiKey", "limitMode"]) controls[name].addEventListener("input", update);
  document.querySelectorAll("[data-preset]").forEach(b => b.onclick = () => {
    const preset = providerConfig.presets[b.dataset.preset];
    for (const name of ["name", "baseUrl", "protocol", "model", "maxTokens", "contextTokens"]) controls[name].value = preset[name] ?? (name === "contextTokens" ? 512000 : "");
    controls.apiKey.value = ""; controls.thinkingEnabled.checked = !!preset.thinkingEnabled;
    controls.limitMode.value = providerConfig.limitsFor(preset) ? "auto" : "manual"; update();
  });
  $("#fetch-models").onclick = act(async () => {
    if (!isNative) throw new Error("模型列表需要安装原生 App");
    const v = values(), target = identity(), request = ++discovery, button = $("#fetch-models");
    if (!v.apiKey && !old) throw new Error("请先填写 API Key");
    fetchController?.abort(); fetchController = new AbortController(); const controller = fetchController;
    const timer = setTimeout(() => controller.abort(), 15000); button.disabled = true; $("#models-status").textContent = "正在获取…";
    try {
      const config = { ...v, id: old?.id };
      const models = await modelDiscovery.fetchModels(config, null, { signal: controller.signal, fetchImpl: transport.fetchFor(config, crypto.randomUUID(), v.apiKey) });
      if (request !== discovery || target !== identity() || !form.isConnected || controller.signal.aborted) return;
      fetchedIdentity = target; fetched = models; update(); $("#models-status").textContent = `已获取 ${models.length} 个模型，也可以手动填写 ID`;
    } catch (e) { if (request === discovery && target === identity() && form.isConnected) $("#models-status").textContent = e.message; }
    finally { clearTimeout(timer); if (request === discovery) button.disabled = false; }
  });
  form.onsubmit = act(async e => {
    e.preventDefault();
    if (!isNative) throw new Error("保存模型配置需要安装原生 App");
    if (busy) return; busy = true;
    const buttons = [...form.querySelectorAll('[type="submit"]')]; buttons.forEach(b => b.disabled = true);
    try {
      if (old && agent.active?.provider.id === old.id) throw new Error("这个模型正在生成，请先停止或等待完成再修改配置");
      const v = values(), config = agentModule.validateProvider(v);
      await Native.saveCredential({ provider: config, apiKey: v.apiKey }); controls.apiKey.value = "";
      try {
        // Provider and selected ID are published together; keep the prior
        // credential until this transaction succeeds.
        await repo.serial(() => repo.driver.commit({ ops: [
          { table: "providers", id: config.id, owner: "", position: 0, value: config },
          { table: "ui_state", id: "selectedProvider", owner: "", position: 0, value: { id: config.id } },
          ...(old ? [{ table: "providers", id: old.id, delete: true }] : []),
        ] }));
      } catch (error) { await Native.deleteCredential({ providerId: config.id }); throw error; }
      if (old) await Native.deleteCredential({ providerId: old.id });
      dialog.close(); await loadProviders(); await render();
      if (e.submitter?.value !== "test") { toast("模型配置已保存"); return; }
      toast("配置已保存，正在测试…");
      const controller = new AbortController(), timer = setTimeout(() => controller.abort(), 30000);
      try {
        const testProvider = { ...config, limitMode: "manual", maxTokens: config.thinkingEnabled ? 4096 : 256 };
        const context = { system: "Reply OK. Do not call tools.", messages: [{ role: "user", content: "Reply OK." }], tools: [] };
        const { statelessBudget } = await import('../shared/mobile-pi-runtime.mjs');
        await providers.generate(testProvider, null, context,
          { signal: controller.signal, budget: statelessBudget(testProvider, context), fetchImpl: transport.fetchFor(config, crypto.randomUUID()) });
        toast("模型连接成功");
      } finally { clearTimeout(timer); }
    } finally { busy = false; buttons.forEach(b => b.disabled = false); }
  });
  update();
}
async function saveExport(bytes, name) {
  if (!isNative) {
    const url = URL.createObjectURL(new Blob([bytes]));
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return;
  }
  let binary = "";
  for (let i = 0; i < bytes.length; i += 32768)
    binary += String.fromCharCode(...bytes.subarray(i, i + 32768));
  const path = "exports/" + Date.now() + "-" + name;
  const file = await Filesystem.writeFile({
    path,
    directory: Directory.Cache,
    data: btoa(binary),
    recursive: true,
  });
  await Share.share({
    title: name,
    url: file.uri,
    dialogTitle: "保存或分享作品",
  });
}
async function importFile() {
  if (agent.active) throw new Error("请先停止生成，再导入");
  let bytes;
  if (isNative) {
    const result = await Native.pickFile();
    if (result.cancelled) return;
    bytes = Uint8Array.from(atob(result.data), (c) => c.charCodeAt(0));
  } else {
    bytes = await new Promise((resolve) => {
      const input = document.createElement("input");
      input.type = "file";
      input.accept = ".zip";
      input.onchange = async () =>
        resolve(
          input.files[0]
            ? new Uint8Array(await input.files[0].arrayBuffer())
            : null,
        );
      input.oncancel = () => resolve(null);
      input.click();
    });
  }
  if (!bytes) return;
  const b = await importProject(bytes);
  await repo.importBook(b);
  toast("作品已作为独立副本导入");
  await navigate({
    page: "work",
    bookId: b.id,
    sessionId: b.activeSessionId,
    tab: "chat",
  });
}
async function send(retryMessageId) {
  if (isArchived()) throw new Error("这段旧对话已封存，请新建对话继续创作");
  if (busy || agent.active || agent.starting) return;
  busy = true;
  const target = { ...route }, text = $("#prompt")?.value || "", editMessageId = editingMessageId, provider = selectedProvider;
  try {
  await persistDraft();
  if (!provider) {
    await navigate({ page: "settings" });
    toast("先配置模型，再开始对话");
    return;
  }
  if (!isNative) throw new Error("请在原生 App 中调用模型");
  const credential = await Native.hasCredential({
    providerId: provider.id,
  });
  if (!credential.hasKey) throw new Error("密钥不可用，请在设置中重新填写");
  await agent.start(
    {
      novelId: target.bookId,
      sessionId: target.sessionId,
      documentId: target.contextNone ? null : target.docId,
      text,
      retryMessageId,
      editMessageId: retryMessageId ? undefined : editMessageId,
    },
    provider,
  );
  if (!retryMessageId) {
    if (route.sessionId === target.sessionId) {
    editingMessageId = null;
    if ($("#edit-banner")) $("#edit-banner").hidden = true;
    if ($("#prompt")) { $("#prompt").value = ""; resizePrompt(); }
    }
    await repo.set("drafts", "session:" + target.sessionId, { content: "", novelId: target.bookId, sessionId: target.sessionId });
  }
  } finally { busy = false; }
  await updateConversation();
}
const actions = {
  close: () => { closeModelMenu(); dialog.close(); },
  usage: () => {
    const u = usageDetails, total = u?.totals;
    const row = (label, value) => `<div><dt>${label}</dt><dd>${value == null ? "未知" : value.toLocaleString()}</dd></div>`;
    modal("上下文与用量", u ? `<dl class="usage-details">${row("输入估算", u.inputTokens)}${row("输出预算", u.outputTokens)}${row("模型窗口", u.windowTokens)}${row("累计 tokens", total?.total)}${row("累计输入", total?.input)}${row("累计输出", total?.output)}${row("缓存读取", total?.cacheRead)}${row("缓存写入", total?.cacheWrite)}</dl><p class="muted">上下文使用 Pi 文本估算及供应商返回用量。累计包括历史分支，不含连接测试与命名。</p>${u.incompleteResponses ? `<p class="error">${u.incompleteResponses} 次响应未返回完整用量，累计可能不完整。</p>` : ''}` : '<p class="muted">配置模型后显示上下文用量。</p>');
  },
  "open-navigation": () => { closeModelMenu(); navigation.open(); },
  "close-navigation": () => navigation.close(),
  library: () => navigate({ page: "library" }),
  trash: () => navigate({ page: "library", trash: true }),
  settings: () => navigate({ page: "settings", returnTo: route.page === "settings" ? route.returnTo : { ...route } }),
  back: async () => {
    if (closeModelMenu({ restoreFocus: true })) return;
    if (dialog.open) {
      dialog.close();
      return;
    }
    if (navigation.close()) return;
    if (keyboardVisible && isNative) {
      await Keyboard.hide();
      return;
    }
    if (route.page === "settings" && route.returnTo) return navigate(route.returnTo);
    if (["edit", "files", "history"].includes(route.page))
      return navigate({
        ...route,
        page: "work",
        tab:
          route.page === "files" && route.selectContext ? "chat" : "document",
      });
    if (route.page !== "library") return navigate({ page: "library" });
    if (isNative) await App.exitApp();
  },
  "new-book": () =>
    inputDialog(
      "新的故事",
      [
        { name: "title", label: "作品名称", required: true },
        { name: "idea", label: "可选简介", multiline: true },
      ],
      async (v) => {
        const id = await repo.create(v);
        route = { page: "work", bookId: id, tab: "chat" };
      },
    ),
  "open-book": async (id) => {
    const b = await repo.view(id, null, null, false);
    return navigate({
      page: "work",
      bookId: id,
      sessionId: b.activeSessionId,
      tab: "chat",
    });
  },
  "book-menu": (id) =>
    menu("作品操作", [
      ["rename-book", "重命名", id],
      ["delete-book", "移入回收站", id],
    ]),
  "rename-book": async (id) => {
    const b = await repo.get("novels", id);
    return inputDialog(
      "重命名作品",
      [{ name: "title", label: "名称", value: b.title, required: true }],
      (v) => repo.invoke(id, "renameNovel", { novelId: id, ...v }),
    );
  },
  "delete-book": async (id) => {
    if (agent.active?.novelId === id) throw new Error("请先停止这部作品的生成");
    await repo.invoke(id, "deleteNovel", id);
    dialog.close();
    await render();
  },
  "restore-book": async (id) => {
    await repo.invoke(id, "restoreNovel", id);
    await render();
  },
  chat: () => navigate({ ...route, page: "work", tab: "chat", selectContext: false }),
  document: () => navigate({ ...route, page: "work", tab: "document", selectContext: false }),
  files: async () => {
    dialog.close();
    await navigate({ ...route, page: "work", tab: "document", selectContext: false });
    navigation.open();
  },
  "select-document": (id) =>
    navigate({
      ...route,
      page: "work",
      docId: id,
      contextNone: false,
      tab: route.selectContext ? "chat" : "document",
      selectContext: false,
    }),
  "new-chapter": () =>
    inputDialog(
      "新建章节",
      [{ name: "title", label: "章节标题", required: true, max: 100 }],
      async (v) => {
        route.docId = await repo.invoke(book.id, "createChapter", {
          novelId: book.id,
          ...v,
        });
        route.page = "work";
        route.tab = "document";
        route.selectContext = false;
      },
    ),
  sessions: () => navigation.open(),
  "session-menu": id => menu("对话操作", [...(book.sessions.find(s => s.id === id)?.engine === "pi" ? [["rename-session", "重命名", id]] : []), ["delete-session", "删除对话", id]]),
  "select-session": async (id) => {
    navigation.close({ restoreFocus: false });
    await repo.invoke(book.id, "selectSession", {
      novelId: book.id,
      sessionId: id,
    });
    dialog.close();
    await navigate({ ...route, page: "work", tab: "chat", sessionId: id });
  },
  "new-session": async () => {
    navigation.close({ restoreFocus: false });
    await persistDraft();
    const sessionId = await repo.invoke(book.id, "createSession", { novelId: book.id });
    await repo.invoke(book.id, "selectSession", { novelId: book.id, sessionId });
    await navigate({ ...route, page: "work", tab: "chat", sessionId, selectContext: false });
    $("#prompt")?.focus();
  },
  "delete-session": id => modal("删除这段对话？", `<p>对话及执行记录将被删除。文稿和历史版本仍保留。</p><button class="danger" data-action="confirm-delete-session" data-id="${id}">删除对话</button>`),
  "confirm-delete-session": async id => {
    if (agent.active?.sessionId === id) throw new Error("请先停止这段对话的生成");
    agent.titleJobs.get(book.id + ":" + id)?.abort();
    await persistDraft();
    const fallback = await repo.invoke(book.id, "deleteSession", { novelId: book.id, sessionId: id });
    const sessionId = id === route.sessionId ? fallback : route.sessionId;
    await repo.invoke(book.id, "selectSession", { novelId: book.id, sessionId });
    dialog.close();
    // Clear the old composer before navigation so its deleted draft is not recreated.
    if ($("#prompt")) $("#prompt").remove();
    await navigate({ ...route, sessionId });
  },
  "edit-message": async id => {
    if (isArchived()) throw new Error("旧对话已封存");
    if (agent.active) throw new Error("请先停止生成");
    const m = conversationRows.find(r => r.value.id === id)?.value;
    if (!m) throw new Error("消息已不存在");
    editingMessageId = id; $("#prompt").value = m.text; $("#edit-banner").hidden = false;
    $("#prompt").focus(); await persistDraft(); scheduleUsage();
  },
  "cancel-edit": async () => { editingMessageId = null; $("#prompt").value = ""; $("#edit-banner").hidden = true; await persistDraft(); scheduleUsage(); },
  "choose-provider": (_id, event) => toggleModelMenu(event),
  "reset-appearance": () => { appearance.reset(); return renderSettings(); },
  "new-file": () => inputDialog("新建文稿", [{ name: "path", label: "文件路径，例如 style.md 或 设定/人物.md", required: true, max: 200 }], async values => {
    route.docId = await repo.invoke(book.id, "createFile", { novelId: book.id, ...values }); route.page = "edit"; route.selectContext = false;
  }),
  "style-guide": async () => {
    let doc = book.documents.find(d => d.path === "style.md");
    const id = doc?.id || await repo.invoke(book.id, "createFile", { novelId: book.id, path: "style.md" });
    dialog.close(); await navigate({ ...route, docId: id, page: "edit" });
    toast("风格指引在新会话首次发送时固定，已有会话保留原指引");
  },
  "rename-session": (id) =>
    inputDialog(
      "对话名称",
      [
        {
          name: "title",
          label: "名称",
          value: book.sessions.find((s) => s.id === id).title,
          required: true,
        },
      ],
      (v) =>
        repo.invoke(book.id, "renameSession", {
          novelId: book.id,
          sessionId: id,
          ...v,
        }),
    ),
  "work-menu": () =>
    menu(book.title, [
      ["files", "文稿目录"],
      ["style-guide", "风格指引"],
      ["history", "版本记录"],
      ["export-package", "导出完整作品包"],
      ["export-markdown", "导出 Markdown"],
      ["settings", "模型设置"],
    ]),
  history: () => {
    dialog.close();
    return navigate({ ...route, page: "history" });
  },
  edit: () => navigate({ ...route, page: "edit" }),
  "save-document": async () => {
    await persistDraft();
    await repo.invoke(book.id, "editDocument", {
      novelId: book.id,
      documentId: editor.id,
      content: editor.content,
      expectedRevision: editor.baseRevision,
    });
    await repo.remove("drafts", "document:" + editor.id);
    editor = null;
    await navigate({ ...route, page: "work", tab: "document" });
    toast("文稿已保存");
  },
  "editor-options": () =>
    menu("草稿操作", [
      ["copy-draft", "全选草稿，便于复制"],
      ["save-copy", "另存为新章节"],
      ["discard-draft", "放弃草稿并读取最新文稿"],
    ]),
  "copy-draft": () => {
    dialog.close();
    $("#editor").focus();
    $("#editor").select();
  },
  "save-copy": () =>
    inputDialog(
      "另存章节",
      [
        {
          name: "title",
          label: "新章节标题",
          required: true,
          value: editor.title + " · 草稿",
        },
      ],
      async (v) => {
        const id = await repo.invoke(book.id, "createChapter", {
          novelId: book.id,
          ...v,
        });
        const b = await repo.view(book.id, id);
        await repo.invoke(book.id, "editDocument", {
          novelId: book.id,
          documentId: id,
          content: editor.content,
          expectedRevision: b.documents.find((d) => d.id === id).revision,
        });
        await repo.remove("drafts", "document:" + editor.id);
        editor = null;
        route.docId = id;
        route.page = "work";
        route.tab = "document";
      },
    ),
  "discard-draft": () =>
    modal(
      "放弃这份草稿？",
      '<p>正式文稿不会改变。此操作会删除未提交的草稿。</p><button class="danger" data-action="confirm-discard">放弃草稿</button>',
    ),
  "confirm-discard": async () => {
    clearTimeout(draftTimer);
    await repo.remove("drafts", "document:" + editor.id);
    editor = null;
    dialog.close();
    await render();
  },
  "view-change": async (id) => {
    const h = await repo.get("revisions", id);
    if (!h) throw new Error("版本记录已过期");
    modal(
      h.title,
      h.changes
        .map(
          (c) =>
            `<h3>${escape(c.after?.title || c.before?.title)}</h3><details><summary>修改前</summary><pre style="white-space:pre-wrap">${escape(c.before?.content || "（新文稿）")}</pre></details><details open><summary>修改后</summary><pre style="white-space:pre-wrap">${escape(c.after?.content || "（已移除）")}</pre></details><button data-action="open-change-document" data-id="${c.documentId}">打开文稿</button>`,
        )
        .join(""),
    );
  },
  "open-change-document": async (id) => {
    dialog.close();
    await navigate({ ...route, tab: "document", docId: id });
  },
  "preview-document": async id => {
    const doc = await repo.get("documents", id);
    if (!doc || !book.documents.some(d => d.id === id)) throw new Error("文稿已不存在");
    modal(doc.path, `<article class="document document-preview">${markdown(doc.content || "这份文稿还是空白。")}</article>`);
  },
  "load-activity": async (id) => {
    const key = routeKey();
    const run = await repo.run(id, { transcript: false });
    if (key !== routeKey()) return;
    detailsCache.set(id, run);
    if (detailsCache.size > 8) detailsCache.delete(detailsCache.keys().next().value);
    messageCache.delete(run.messageId);
    for (const { value: message } of conversationRows) if (message.agentMessageId === run.messageId) messageCache.delete(message.id);
    const button = [
      ...document.querySelectorAll('[data-action="load-activity"]'),
    ].find((b) => b.dataset.id === id);
    if (button) { button.parentElement.outerHTML = activity(run); const record = document.querySelector(`[data-run-id="${run.id || run.messageId}"]`); if (record?.tagName === "DETAILS") record.open = true; }
  },
  rollback: async (id) => {
    await repo.invoke(book.id, "rollback", { novelId: book.id, changeId: id });
    await updateConversation();
    toast("本次修改已回滚");
  },
  "preview-history": async (id) => {
    const h = await repo.get("revisions", id);
    h.snapshot=(await repo.get("revision_snapshots",id))?.snapshot||[];
    modal(
      h.title,
      `<p>以下为该次修改之前的文稿快照。</p>${h.snapshot.map((d) => `<details><summary>${escape(d.title)}</summary><pre style="white-space:pre-wrap">${escape(d.content)}</pre></details>`).join("")}`,
    );
  },
  "restore-history": (id) =>
    modal(
      "恢复历史文稿？",
      `<p>当前文稿将先保留一个备份版本，对话不会改变。</p><button class="primary" data-action="confirm-restore" data-id="${id}">恢复</button>`,
    ),
  "confirm-restore": async (id) => {
    await repo.invoke(book.id, "restore", { novelId: book.id, historyId: id });
    dialog.close();
    await render();
    toast("历史文稿已恢复");
  },
  send: () => send(),
  continue: (id) => send(id),
  stop: () => agent.cancel(),
  older: async () => {
    visibleMessages += 40;
    await updateConversation();
  },
  bottom: () => {
    $("#scroll").scrollTop = $("#scroll").scrollHeight;
    $(".new-content")?.remove();
    newContent = false;
  },
  "add-provider": () => providerForm(),
  "edit-provider": (id) => providerForm(providersList.find((p) => p.id === id)),
  "select-provider": async (id) => {
    if (agent.active || agent.starting) throw new Error("请先停止生成，再切换模型");
    await persistDraft();
    await repo.set("ui_state", "selectedProvider", { id });
    await loadProviders(); dialog.close();
    const trigger = $("#model-label");
    if (route.page === "work" && route.tab === "chat" && trigger) {
      closeModelMenu({ restoreFocus: !!$("#model-menu")?.contains(document.activeElement) });
      trigger.title = selectedProvider?.name || "选择模型";
      trigger.querySelector('.compose-choice-label').textContent = trigger.title;
      scheduleUsage();
    } else await render();
  },
  "delete-provider": async (id) => {
    if (agent.active) throw new Error("请先停止生成");
    await Native.deleteCredential({ providerId: id });
    await repo.remove("providers", id);
    await render();
  },
  import: () => importFile(),
  "export-package": async () => {
    if (agent.active) throw new Error("请先停止生成，再导出快照");
    await persistDraft();
    book = (await repo.snapshot(route.bookId)).book;
    const drafts = (await repo.driver.query({ table: "drafts" }))
      .filter((r) => r.value.novelId === book.id)
      .map((r) => r.value);
    await saveExport(
      await exportProject(book, drafts),
      book.title.replace(/[\\/:*?"<>|]/g, "_") + ".imagine.zip",
    );
    dialog.close();
  },
  "export-markdown": async () => {
    book = (await repo.snapshot(route.bookId)).book;
    await saveExport(
      new TextEncoder().encode(markdownExport(book)),
      book.title.replace(/[\\/:*?"<>|]/g, "_") + ".md",
    );
    dialog.close();
  },
};
function dismissModelMenuOutside(event) {
  if (!event.target.closest('#model-menu, #model-label')) closeModelMenu();
}
document.addEventListener('pointerdown', dismissModelMenuOutside);
document.addEventListener('focusin', dismissModelMenuOutside);
window.addEventListener('resize', positionModelMenu);
window.visualViewport?.addEventListener('resize', positionModelMenu);
window.visualViewport?.addEventListener('scroll', positionModelMenu);
document.addEventListener('keydown', event => {
  const panel = $('#model-menu'), trigger = $('#model-label');
  if (!panel || !trigger) return;
  if (event.target === trigger && ['ArrowDown', 'ArrowUp'].includes(event.key)) {
    event.preventDefault();
    if (panel.hidden) toggleModelMenu();
    if (panel.hidden) return;
    const items = [...panel.querySelectorAll('button')];
    const item = event.key === 'ArrowUp' ? items.at(-1) : items[0];
    item?.focus({ preventScroll: true });
    revealModelOption(item);
  } else if (!panel.hidden && event.key === 'Escape') {
    event.preventDefault(); event.stopPropagation(); closeModelMenu({ restoreFocus: true });
  } else if (!panel.hidden && panel.contains(event.target)) {
    if (event.key === 'Tab') { closeModelMenu({ restoreFocus: true }); return; }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const items = [...panel.querySelectorAll('button')], index = items.indexOf(document.activeElement);
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
    items[next]?.focus({ preventScroll: true });
    revealModelOption(items[next]);
  }
});
document.addEventListener("toggle", e => {
  const node = e.target;
  if (!node.matches(".file-directory[data-directory]") || !node.isConnected) return;
  const { owner, directory } = node.dataset, closed = directoryStates.get(owner);
  if (!closed || closed.has(directory) === !node.open) return;
  if (node.open) closed.delete(directory); else closed.add(directory);
  const snapshot = { closedDirectories: [...closed] };
  directoryWrite = directoryWrite.then(() => repo.set("ui_state", "navigation:" + owner, snapshot)).catch(e => toast(e.message));
}, true);
document.addEventListener(
  "click",
  act(async (e) => {
    dismissModelMenuOutside(e);
    const button = e.target.closest("[data-action]");
    if (button) {
      e.preventDefault();
      const fn = actions[button.dataset.action];
      if (fn) await fn(button.dataset.id, e);
      return;
    }
    const link = e.target.closest("a[href]");
    if (link) {
      e.preventDefault();
      const url = new URL(link.href);
      if (["https:", "http:"].includes(url.protocol)) {
        if (isNative) await Native.openLink({ url: url.href });
        else window.open(url.href, "_blank", "noopener");
      }
    }
  }),
);
document.addEventListener("visibilitychange", () => {
  if (document.hidden) {
    for (const job of agent.titleJobs.values()) job.abort();
    void agent.cancel("interrupted");
    void act(persistDraft)();
  }
});
async function boot() {
  await repo.open();
  await loadProviders();
  const saved = await repo.get("ui_state", "route");
  const font = await repo.get("ui_state", "font");
  if (font) await repo.remove("ui_state", "font");
  if (saved) {
    route = saved;
    try {
      if (route.bookId && !await repo.get("novels", route.bookId)) throw new Error("作品不存在");
    } catch {
      route = { page: "library" };
    }
  }
  if (isNative) {
    await App.addListener("appStateChange", (s) => {
      if (!s.isActive) {
        for (const job of agent.titleJobs.values()) job.abort();
    void agent.cancel("interrupted");
        void act(persistDraft)();
      }
    });
    await App.addListener("backButton", () => void act(actions.back)());
    await Keyboard.addListener(
      "keyboardDidShow",
      () => (keyboardVisible = true),
    );
    await Keyboard.addListener(
      "keyboardDidHide",
      () => (keyboardVisible = false),
    );
  }
  await render();
}
boot().catch((e) => {
  app.innerHTML = `<main class="content"><h1>无法打开作品库</h1><p class="error">${escape(e.message)}</p><p>原有数据未被清空。请保留应用，排查后再重试。</p></main>`;
});
