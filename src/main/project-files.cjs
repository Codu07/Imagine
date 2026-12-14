'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { normalizePath, docPath, fileKind } = require('../shared/paths.cjs');
function atomicWrite(file, content) {
  const temp = file + '.imagine-' + randomUUID();
  const fd = fs.openSync(temp, 'wx', 0o600);
  try {
    try { fs.writeFileSync(fd, content); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    fs.renameSync(temp, file);
  } catch (error) { fs.rmSync(temp, { force: true }); throw error; }
}
function readText(target) {
  if (!fs.existsSync(target)) return null;
  if (fs.statSync(target).size > 800000) throw new Error('文件超过 800 KB 限制');
  const data = fs.readFileSync(target); let text;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(data); } catch { throw new Error('目标不是 UTF-8 文本文件'); }
  if (text.includes('\0')) throw new Error('目标不是文本文件');
  return text;
}
class ProjectFiles {
  constructor(directory) { this.roots = new Map(); this.base = path.join(directory, 'projects'); this.safeDirectory(this.base); }
  safeDirectory(dir) {
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const st = fs.lstatSync(dir); if (st.isSymbolicLink() || !st.isDirectory()) throw new Error('项目目录不能是符号链接');
  }
  root(id) {
    if (typeof id !== 'string' || !/^[a-zA-Z0-9-]+$/.test(id)) throw new Error('项目 ID 不合法');
    if (this.roots.has(id)) { const root = this.roots.get(id); const st = fs.lstatSync(root); if (!st.isDirectory() || st.isSymbolicLink()) throw new Error('作品目录不可用，请检查保存位置'); return root; }
    this.safeDirectory(this.base); const root = path.join(this.base, id); this.safeDirectory(root); return root;
  }
  protectMetadata(novelId) {
    const dir = path.join(this.root(novelId), '.imagine');
    this.safeDirectory(dir);
    const ignore = path.join(dir, '.ignore');
    if (fs.existsSync(ignore) && fs.lstatSync(ignore).isSymbolicLink()) throw new Error('作品内部目录包含符号链接');
    if (!fs.existsSync(ignore) || fs.readFileSync(ignore, 'utf8') !== '*\n') atomicWrite(ignore, '*\n');
  }
  relativeToolPath(novelId, input) {
    // Windows shell output and Pi tool results use native backslashes.
    if (typeof input !== 'string' || input.includes('\0') || (path.sep !== '\\' && input.includes('\\')) || input.startsWith('~')) throw new Error('请使用作品内的相对路径');
    const root = this.root(novelId);
    const relative = path.relative(root, path.resolve(root, input)).split(path.sep).join('/');
    if (relative === '..' || relative.startsWith('../') || path.isAbsolute(relative)) throw new Error('不允许访问作品目录之外的路径');
    if (relative.split('/').some(p => p.startsWith('.') || p.includes('.imagine-'))) throw new Error('不允许访问作品的内部数据');
    if (!relative) throw new Error('请选择作品中的文本文件');
    return normalizePath(relative);
  }
  resolveToolFile(novelId, input, writing) {
    const file = this.relativeToolPath(novelId, input);
    if (writing && !/\.(md|markdown|txt)$/i.test(file)) throw new Error('写作工具仅修改 Markdown 或 TXT 文本文件');
    const target = this.resolve(novelId, file);
    if (readText(target)?.length > 200000) throw new Error('文件超过 200000 字符限制');
    return target;
  }
  resolve(id, input, createParents = false) {
    const file = normalizePath(input), parts = file.split('/'); let current = this.root(id);
    for (let i = 0; i < parts.length; i++) {
      if (fs.existsSync(current)) {
        const entries = fs.readdirSync(current), name = parts[i];
        const collision = entries.find(e => e.normalize('NFC').toLowerCase() === name.toLowerCase());
        if (collision && collision.normalize('NFC') !== name) throw new Error('路径与已有文件的大小写冲突');
        if (collision) parts[i] = collision;
      }
      current = path.join(current, parts[i]);
      let stat; try { stat = fs.lstatSync(current); } catch (e) { if (e.code !== 'ENOENT') throw e; }
      if (stat?.isSymbolicLink()) throw new Error('不允许访问项目中的符号链接');
      if (i < parts.length - 1) {
        if (stat && !stat.isDirectory()) throw new Error('父路径不是目录');
        if (!stat && createParents) fs.mkdirSync(current, { mode: 0o700 });
        if (!stat && !createParents) return path.join(current, ...parts.slice(i + 1));
      } else if (stat && !stat.isFile()) throw new Error('目标路径不是普通文件');
    }
    return current;
  }
  read(id, file) { return readText(this.resolve(id, file)); }
  write(id, file, content) { const target = this.resolve(id, file, true); if (content === null) fs.rmSync(target, { force: true }); else atomicWrite(target, content); }
  list(id) {
    const root = this.root(id), entries = []; let count = 0;
    const walk = (dir, prefix = '', depth = 0) => {
      if (depth > 24) throw new Error('项目目录层级超过 24 层');
      for (const item of fs.readdirSync(dir, { withFileTypes: true }).sort((a,b) => a.name.localeCompare(b.name))) {
        if (['.imagine', '.git', '.DS_Store'].includes(item.name) || item.name.includes('.imagine-')) continue;
        if (++count > 3000) throw new Error('项目文件数量超过 3000');
        const relative = prefix + item.name.normalize('NFC');
        if (item.isSymbolicLink()) { entries.push({ path: relative, type: 'symlink', accessible: false }); continue; }
        if (item.isDirectory()) { entries.push({ path: relative, type: 'directory' }); walk(path.join(dir, item.name), relative + '/', depth + 1); }
        else if (item.isFile()) { const stat = fs.statSync(path.join(dir, item.name)); entries.push({ path: relative, type: 'file', bytes: stat.size, mtimeMs: stat.mtimeMs, ctimeMs: stat.ctimeMs, ino: stat.ino }); }
      }
    };
    walk(root);
    return { entries, tree: '.\n' + entries.map(e => '  '.repeat(e.path.split('/').length - 1) + (e.type === 'directory' ? '📁 ' : e.type === 'symlink' ? '↪ ' : '  ') + e.path.split('/').at(-1) + (e.type === 'directory' ? '/' : '')).join('\n') };
  }
}
module.exports = { ProjectFiles, normalizePath, docPath, fileKind, atomicWrite };
