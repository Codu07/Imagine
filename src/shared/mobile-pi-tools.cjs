'use strict';
const { normalizePath, fileKind } = require('./paths.cjs');
const { string } = require('./domain.cjs');
const clone = require('./clone.cjs');
const str = description => ({ type: 'string', description });
const integer = description => ({ type: 'integer', minimum: 1, description });
const schema = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false });
const declarations = [
  { name: 'read', description: 'Read a UTF-8 manuscript, with 1-based line offset and optional line limit.', parameters: schema({ path: str('Project-relative path'), offset: integer('First line'), limit: integer('Maximum lines') }, ['path']) },
  { name: 'ls', description: 'List files and directories directly inside a project directory.', parameters: schema({ path: str('Directory, default .'), limit: integer('Maximum entries') }) },
  { name: 'find', description: 'Find project files by glob pattern, for example **/*.md.', parameters: schema({ pattern: str('Glob pattern'), path: str('Directory, default .'), limit: integer('Maximum files') }, ['pattern']) },
  { name: 'grep', description: 'Search text in project files. Supports literal text or simple regular expressions (alternation, anchors, character classes; no repetition or lookarounds).', parameters: schema({ pattern: str('Search pattern'), path: str('File or directory, default .'), glob: str('File glob'), ignoreCase: { type: 'boolean' }, literal: { type: 'boolean' }, context: { type: 'integer', minimum: 0, maximum: 10 }, limit: integer('Maximum matches') }, ['pattern']) },
  { name: 'write', description: 'Create or replace a UTF-8 Markdown/txt manuscript. Changes are saved with a recoverable version.', parameters: schema({ path: str('Project-relative path'), content: str('Complete file content') }, ['path','content']) },
  { name: 'edit', description: 'Apply unique, non-overlapping exact replacements against the same original file atomically.', parameters: schema({ path: str('Project-relative path'), edits: { type: 'array', minItems: 1, maxItems: 64, items: schema({ oldText: str('Unique exact original text'), newText: str('Replacement') }, ['oldText','newText']) } }, ['path','edits']) },
];
function safePath(path, directory = false) {
  if (directory && (path === undefined || path === '' || path === '.')) return '';
  const result = normalizePath(directory ? path.replace(/\/$/, '') : path);
  if (result.split('/').some(p => p.startsWith('.'))) throw new Error('不能访问内部或隐藏文件');
  return result;
}
function globMatch(pattern, path) {
  string(pattern, 'glob', 200);
  if ((pattern.match(/\*/g) || []).length > 12) throw new Error('glob 过于复杂');
  let re = '';
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    if (c === '*' && pattern[i + 1] === '*') { i++; if (pattern[i + 1] === '/') { i++; re += '(?:.*/)?'; } else re += '.*'; }
    else if (c === '*') re += '[^/]*';
    else if (c === '?') re += '[^/]';
    else re += c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp('^' + re + '$', 'u').test(path);
}
function output(text, details = {}, isError = false) { return { content: [{ type: 'text', text }], details, isError }; }
function execute(store, novelId, messageId, call) {
  const b = store.book(store.state, novelId), run = b.agentRuns.find(r => r.messageId === messageId);
  if (!run) throw new Error('执行记录不存在');
  if (!call.id || ['__proto__','constructor','prototype'].includes(call.id)) throw new Error('工具调用 ID 无效');
  if (run.receipts[call.id]?.result) return clone(run.receipts[call.id].result);
  let result;
  try {
    const a = call.arguments, name = call.name;
    const path = safePath(a.path, ['ls','find','grep'].includes(name));
    const docs = b.documents.filter(d => !d.path.split('/').some(p => p.startsWith('.')));
    const doc = docs.find(d => d.path === path);
    if (name === 'read') {
      if (!doc) throw new Error('文件不存在');
      const lines = doc.content.split('\n'), start = (a.offset || 1) - 1, limit = Math.min(a.limit || 2000, 2000);
      if (start < 0 || start >= lines.length) throw new Error('读取行号超出文件范围');
      let text = lines.slice(start, start + limit).map((line, i) => `${start + i + 1}: ${line}`).join('\n');
      const cut = text.length > 30000; text = text.slice(0, 30000);
      result = output(text + (cut || start + limit < lines.length ? '\n[内容已截断，请使用 offset / limit 分页读取]' : ''), { path, documentId: doc.id });
    } else if (name === 'ls' || name === 'find' || name === 'grep') {
      const subset = docs.filter(d => !path || d.path === path || d.path.startsWith(path + '/'));
      const limit = Math.min(a.limit || 100, 500), lines = [];
      if (name === 'ls') {
        const entries = new Set();
        for (const d of subset) { const tail = d.path.slice(path ? path.length + 1 : 0).split('/'); entries.add(tail[0] + (tail.length > 1 ? '/' : '')); }
        lines.push(...[...entries].sort());
      } else if (name === 'find') {
        for (const d of subset) if (globMatch(a.pattern, d.path.slice(path ? path.length + 1 : 0))) lines.push(d.path);
      } else {
        string(a.pattern, 'pattern', 300);
        if (!a.pattern) throw new Error('pattern 不能为空');
        // Bounded regex dialect keeps untrusted model patterns off the WebView's
        // catastrophic-backtracking path. Literal search supports any text.
        if (!a.literal && /[()*+?{}]|\\[1-9]/.test(a.pattern)) throw new Error('手机版正则不支持重复、分组或回溯；请改用 literal:true 或简单表达式');
        const match = a.literal ? line => (a.ignoreCase ? line.toLowerCase() : line).includes(a.ignoreCase ? a.pattern.toLowerCase() : a.pattern)
          : ((re) => line => re.test(line))(new RegExp(a.pattern, a.ignoreCase ? 'iu' : 'u'));
        for (const d of subset) {
          if (a.glob && !globMatch(a.glob, d.path) && !globMatch(a.glob, d.path.split('/').at(-1))) continue;
          const content = d.content.split('\n');
          for (let i = 0; i < content.length && lines.length <= limit; i++) if (match(content[i])) {
            const context = Math.min(a.context || 0, 10);
            lines.push(content.slice(Math.max(0, i - context), i + context + 1).map((line, n) => `${d.path}:${Math.max(0, i - context) + n + 1}:${line}`).join('\n'));
          }
          if (lines.length > limit) break;
        }
      }
      result = output((lines.slice(0, limit).join('\n') || '没有匹配结果').slice(0, 30000) + (lines.length > limit ? '\n[结果已截断，请缩小范围]' : ''), { path });
    } else if (name === 'write' || name === 'edit') {
      if (!/\.(md|markdown|txt)$/i.test(path)) throw new Error('仅支持 Markdown / txt 文稿');
      let content;
      if (name === 'write') content = string(a.content, 'content');
      else {
        if (!doc) throw new Error('Edit 目标文件不存在');
        const original = doc.content.replace(/\r\n/g, '\n');
        const matches = a.edits.map(edit => {
          const old = string(edit.oldText, 'oldText').replace(/\r\n/g, '\n');
          string(edit.newText, 'newText');
          if (!old) throw new Error('oldText 不能为空');
          const at = original.indexOf(old);
          if (at < 0) throw new Error('oldText 未匹配，文件未修改');
          if (original.indexOf(old, at + 1) >= 0) throw new Error('oldText 匹配多处，请提供唯一上下文');
          return { at, length: old.length, text: edit.newText.replace(/\r\n/g, '\n') };
        }).sort((x,y) => x.at - y.at);
        if (matches.some((m,i) => i && matches[i-1].at + matches[i-1].length > m.at)) throw new Error('edits 匹配范围重叠，文件未修改');
        content = original;
        for (const m of matches.reverse()) content = content.slice(0,m.at) + m.text + content.slice(m.at+m.length);
        if (doc.content.includes('\r\n')) content = content.replace(/\n/g, '\r\n');
      }
      string(content, '写入内容'); if (content.includes('\0')) throw new Error('只支持 UTF-8 文本');
      let changeId = null, documentId = doc?.id;
      // A savepoint makes validation failure leave both document and versions
      // unchanged. The outer repository transaction also commits the receipt.
      store.transact(state => {
        const book = store.book(state, novelId), before = book.documents.find(d => d.path === path);
        if (before?.content === content) return;
        const after = before ? { ...clone(before), content, revision: book.revision + 1 } : {
          id: globalThis.crypto.randomUUID(), path, title: path.split('/').at(-1).replace(/\.[^.]+$/, ''), kind: fileKind(path), content, revision: book.revision + 1,
        };
        changeId = store.record(book, name + ' · ' + path, [{ documentId: after.id, before: clone(before || null), after }], 'ai').id;
        documentId = after.id;
        if (before) Object.assign(before, after); else book.documents.push(after);
      });
      result = output(changeId ? '已保存 ' + path : '文件内容未变化', { path, documentId, changeId, changed: !!changeId, success: true });
    } else throw new Error('未知工具：' + name);
  } catch (error) { result = output(error.message, { success: false, error: error.message }, true); }
  const message = { role: 'toolResult', toolCallId: call.id, toolName: call.name, ...result, timestamp: Date.now() };
  store.book(store.state, novelId).agentRuns.find(r => r.messageId === messageId).receipts[call.id] = { ...result.details, success: !result.isError, result: message };
  return message;
}
module.exports = { declarations, execute, globMatch };
