"use strict";
const { normalizePath } = require("./paths.cjs");
function integer(value, fallback, min, max, name) {
  if (value === undefined) return fallback;
  if (!Number.isInteger(value) || value < min || value > max)
    throw new Error(`${name} 必须是 ${min}–${max} 的整数`);
  return value;
}
function readRange(content, input) {
  const start = integer(
    input.start_line,
    1,
    1,
    Number.MAX_SAFE_INTEGER,
    "start_line",
  );
  const limit = integer(input.max_lines, undefined, 1, 2000, "max_lines");
  const lines = content.split(/\r?\n/);
  if (start > lines.length) throw new Error("start_line 超出文件行数");
  const end = Math.min(lines.length, start - 1 + (limit ?? lines.length));
  return {
    content:
      input.start_line === undefined && limit === undefined
        ? content
        : lines.slice(start - 1, end).join("\n"),
    start_line: start,
    end_line: end,
    total_lines: lines.length,
    truncated: end < lines.length,
  };
}
function searchProject(projects, novelId, input) {
  if (
    typeof input.query !== "string" ||
    !input.query.trim() ||
    input.query.length > 1000 ||
    /[\r\n\0]/.test(input.query)
  )
    throw new Error("query 需要非空单行文本，最多 1000 字符");
  if (
    input.case_sensitive !== undefined &&
    typeof input.case_sensitive !== "boolean"
  )
    throw new Error("case_sensitive 必须是布尔值");
  const limit = integer(input.max_results, 20, 1, 100, "max_results");
  const entries = projects.list(novelId).entries;
  let scope = "";
  if (input.path !== undefined) {
    if (typeof input.path !== "string")
      throw new Error("path 必须是项目内相对路径");
    if (input.path !== "" && input.path !== ".")
      scope = normalizePath(input.path.replace(/\/$/, ""));
    if (scope) {
      const target = entries.find((e) => e.path === scope);
      if (!target) throw new Error("搜索路径不存在");
      if (!["directory", "file"].includes(target.type))
        throw new Error("不允许搜索符号链接");
    }
  }
  const candidates = entries.filter(
    (e) =>
      e.type === "file" &&
      (!scope || e.path === scope || e.path.startsWith(scope + "/")),
  );
  const query = input.case_sensitive ? input.query : input.query.toLowerCase();
  const matches = [],
    skipped = [];
  let bytes = 0,
    scanned = 0,
    resultChars = 0,
    truncated = false;
  outer: for (const file of candidates) {
    if (file.bytes > 800000) {
      skipped.push({ path: file.path, reason: "文件超过 800 KB" });
      continue;
    }
    if (bytes + file.bytes > 10000000) {
      truncated = true;
      break;
    }
    bytes += file.bytes;
    let content;
    try {
      content = projects.read(novelId, file.path);
      if (content === null) throw new Error("文件已不存在");
    } catch (e) {
      skipped.push({ path: file.path, reason: e.message });
      continue;
    }
    scanned++;
    const lines = content.split(/\r?\n/);
    for (let index = 0; index < lines.length; index++) {
      const line = lines[index],
        at = (input.case_sensitive ? line : line.toLowerCase()).indexOf(query);
      if (at < 0) continue;
      if (matches.length >= limit) {
        truncated = true;
        break outer;
      }
      const start = Math.max(0, index - 2),
        end = Math.min(lines.length, index + 3);
      const match = {
        path: file.path,
        line: index + 1,
        context: lines.slice(start, end).map((text, i) => {
          const offset = start + i === index ? Math.max(0, at - 150) : 0;
          return {
            line: start + i + 1,
            text: text.slice(offset, offset + 600),
            truncated: offset > 0 || text.length > offset + 600,
          };
        }),
      };
      const size = JSON.stringify(match).length;
      if (resultChars + size > 24000) {
        truncated = true;
        break outer;
      }
      resultChars += size;
      matches.push(match);
    }
  }
  return {
    success: true,
    query: input.query,
    path: scope || ".",
    matches,
    returned_count: matches.length,
    scanned_files: scanned,
    truncated,
    skipped_count: skipped.length,
    skipped_files: skipped.slice(0, 20),
  };
}
module.exports = { searchProject, readRange };
