'use strict';
const { endpoint } = require('./providers.cjs');

function modelsEndpoint(provider) {
  const url = new URL(endpoint(provider));
  url.pathname = url.pathname.replace(/\/(chat\/completions|messages)$/, '/models');
  return url.href;
}
function concat(chunks, size) { const bytes = new Uint8Array(size); let offset = 0; for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; } return bytes; }
async function readList(response) {
  if (Number(response.headers.get('content-length')) > 2 * 1024 * 1024) {
    await response.body?.cancel(); throw new Error('模型列表响应过大，请手动填写模型 ID');
  }
  const reader = response.body?.getReader();
  if (!reader) throw new Error('服务商未返回模型列表');
  const chunks = []; let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read(); if (done) break;
      size += value.length;
      if (size > 2 * 1024 * 1024) throw new Error('模型列表响应过大，请手动填写模型 ID');
      chunks.push(value);
    }
  } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
  let data;
  try { data = JSON.parse(new TextDecoder().decode(concat(chunks, size))); } catch { throw new Error('服务商返回的模型列表不是有效 JSON'); }
  if (!Array.isArray(data?.data)) throw new Error('服务商返回的模型列表格式不受支持');
  return data;
}
async function fetchModels(provider, key, { fetchImpl = fetch, signal = AbortSignal.timeout(15000) } = {}) {
  const url = new URL(modelsEndpoint(provider));
  const headers = { accept: 'application/json' };
  if (provider.protocol === 'anthropic') {
    headers['anthropic-version'] = '2023-06-01';
    if (key) headers['x-api-key'] = key;
    url.searchParams.set('limit', '1000');
  } else if (key) headers.authorization = 'Bearer ' + key;
  const ids = new Set(), cursors = new Set();
  for (let page = 0; page < 10; page++) {
    let response;
    try { response = await fetchImpl(url.href, { method: 'GET', headers, redirect: 'error', signal }); }
    catch { throw new Error(signal.aborted ? '获取模型列表超时，请重试' : '无法获取模型列表，请检查地址和网络（不支持重定向）'); }
    if (!response.ok) {
      await response.body?.cancel();
      const reason = [401, 403].includes(response.status) ? '请检查 API Key 和访问权限' : [404, 405, 501].includes(response.status) ? '此地址可能不支持模型列表接口，可手动填写模型 ID' : response.status === 429 ? '请求过于频繁，请稍后重试' : '请稍后重试或手动填写模型 ID';
      throw new Error(`获取模型列表失败（HTTP ${response.status}）：${reason}`);
    }
    let data;
    try { data = await readList(response); }
    catch (error) { if (signal.aborted) throw new Error('获取模型列表超时，请重试'); throw error; }
    for (const item of data.data) {
      if (typeof item?.id === 'string' && item.id.trim() && item.id.length <= 150 && !/[\x00-\x1f\x7f]/.test(item.id)) ids.add(item.id.trim());
    }
    if (ids.size > 10000) throw new Error('模型数量过多，请手动填写模型 ID');
    if (data.has_more !== true) {
      if (data.data.length && !ids.size) throw new Error('服务商未返回有效的模型 ID');
      return [...ids].sort((a, b) => a.localeCompare(b));
    }
    if (typeof data.last_id !== 'string' || !data.last_id || data.last_id.length > 200 || cursors.has(data.last_id)) throw new Error('模型列表分页信息无效，请手动填写模型 ID');
    cursors.add(data.last_id); url.searchParams.set('after_id', data.last_id);
  }
  throw new Error('模型列表分页过多，请手动填写模型 ID');
}
module.exports = { modelsEndpoint, fetchModels };
