"use strict";
const uuid = () => globalThis.crypto.randomUUID();
function normalizePath(value) {
  if (
    typeof value !== "string" ||
    !value ||
    value.length > 500 ||
    /[\\:\x00-\x1f\x7f]/.test(value) ||
    value.startsWith("/")
  )
    throw new Error("路径必须是当前项目内的相对文件路径");
  const parts = value.normalize("NFC").split("/");
  if (
    parts.some(
      (p) =>
        p.toLowerCase() === ".imagine" ||
        !p ||
        p === "." ||
        p === ".." ||
        p.trim() !== p ||
        /[. ]$/.test(p),
    )
  )
    throw new Error("路径不能包含空目录、.. 或不规范的名称");
  return parts.join("/");
}
function docPath(doc) {
  if (doc.path) return normalizePath(doc.path);
  if (doc.kind === "background") return "背景/背景设定.md";
  if (doc.kind === "outline") return "大纲/剧情大纲.md";
  const title =
    doc.title
      .replace(/[\\/:*?"<>|\x00-\x1f]/g, "_")
      .trim()
      .replace(/[. ]+$/, "") || "未命名";
  return `${doc.kind === "manuscript" ? "正文" : "资料"}/${title}-${doc.id.slice(0, 8)}.md`;
}
function fileKind(file) {
  const first = file.split("/")[0].toLowerCase();
  return ["背景", "background"].includes(first)
    ? "background"
    : ["大纲", "outline"].includes(first)
      ? "outline"
      : ["正文", "chapters", "manuscript"].includes(first)
        ? "manuscript"
        : "notes";
}

module.exports = { normalizePath, docPath, fileKind };
