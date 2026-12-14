'use strict';
(function (root) {
  const create = typeof module === 'object' && module.exports ? require('./vendor/markdown-it.min.js') : root.markdownit;
  const md = create({ html: false, breaks: true, linkify: false, typographer: false });
  // Model content cannot load images, execute HTML or navigate the app.
  md.renderer.rules.image = (tokens, index) => '<span class="markdown-image">[图片：' + md.utils.escapeHtml(tokens[index].content || '未命名') + ']</span>';
  md.renderer.rules.link_open = (tokens, index) => '<span class="markdown-link" title="' + md.utils.escapeHtml(tokens[index].attrGet('href') || '') + '">';
  md.renderer.rules.link_close = () => '</span>';
  const fence = md.renderer.rules.fence;
  md.renderer.rules.fence = (tokens, index, options, env, renderer) => {
    const language = tokens[index].info.trim().split(/\s+/)[0];
    return '<div class="markdown-code"><div class="markdown-code-label">' + md.utils.escapeHtml(language || '纯文本') + '</div>' + fence(tokens, index, options, env, renderer) + '</div>';
  };
  md.renderer.rules.table_open = () => '<div class="markdown-table"><table>';
  md.renderer.rules.table_close = () => '</table></div>';
  const render = text => md.render(String(text ?? ''));
  if (typeof module === 'object' && module.exports) module.exports = { render };
  else root.ImagineMarkdown = { render };
})(globalThis);
