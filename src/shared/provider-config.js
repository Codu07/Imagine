// Shared by the desktop settings UI and request adapters. Keep vendor parameters
// scoped to known official hosts and model families; custom APIs stay generic.
(function (root) {
  'use strict';
  const presets = {
    DeepSeek: { name: 'DeepSeek', protocol: 'openai', baseUrl: 'https://api.deepseek.com', model: 'deepseek-flash', maxTokens: 8192, contextTokens: 512000 },
    Kimi: { name: 'Kimi', protocol: 'openai', baseUrl: 'https://api.moonshot.cn/v1', model: 'kimi-k2.6', maxTokens: 8192, contextTokens: 262144, thinkingEnabled: true },
    GLM: { name: 'GLM', protocol: 'openai', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', model: 'glm-5.3', maxTokens: 8192, contextTokens: 1000000, thinkingEnabled: true },
    OpenAI: { name: 'OpenAI', protocol: 'openai', baseUrl: 'https://api.openai.com/v1', model: '', maxTokens: 8192 },
    Anthropic: { name: 'Anthropic', protocol: 'anthropic', baseUrl: 'https://api.anthropic.com/v1', model: '', maxTokens: 8192 },
  };
  const extraModels = { Kimi: ['kimi-k2.5', 'kimi-k2-thinking'] };
  const aliases = { 'https://api.deepseek.com/v1': 'DeepSeek', 'https://api.moonshot.ai/v1': 'Kimi', 'https://api.z.ai/api/paas/v4': 'GLM' };
  const miniMaxInternational = 'https://api.minimax.io/anthropic/v1';
  // Mobile consumes the same module. Only the desktop main process and renderer
  // opt in to these presets and model capabilities.
  function enableDesktopProviders() {
    if (presets.MiniMax) return;
    const source = 'https://platform.minimax.cn/docs/api-reference/text-chat-anthropic';
    presets.MiniMax = { name: 'MiniMax M Plan', protocol: 'anthropic', baseUrl: 'https://api.minimax.cn/anthropic/v1',
      model: 'MiniMax-M4', limitMode: 'auto', maxTokens: 131072, contextTokens: 1000000, thinkingEnabled: true, reasoningEffort: 'medium' };
    for (const [model, outputLimit] of [['MiniMax-M4', 262144], ['MiniMax-M3.1-Flash', 524288]]) {
      catalog.push({ vendor: 'MiniMax', model, contextTokens: 1000000, maxTokens: 131072, outputLimit, source, checkedAt: '2026-12-14' });
    }
  }
  function vendorFor(provider, includeAliases = true) {
    let url;
    try { url = new URL(provider.baseUrl); } catch { return null; }
    if (url.protocol !== 'https:' || url.port || url.search || url.hash || url.username || url.password) return null;
    const suffix = provider.protocol === 'anthropic' ? /\/messages$/ : /\/chat\/completions$/;
    const base = url.origin + url.pathname.replace(/\/+$/, '').replace(suffix, '');
    if (presets.MiniMax && provider.protocol === 'anthropic' && base === miniMaxInternational) return 'MiniMax';
    const name = Object.keys(presets).find(name => presets[name].baseUrl === base) || (includeAliases && aliases[base]);
    return name && presets[name].protocol === provider.protocol ? name : null;
  }
  function modelOptionsFor(provider) {
    const vendor = vendorFor(provider);
    return vendor ? [...new Set([...catalog.filter(entry => entry.vendor === vendor).map(entry => entry.model), ...(extraModels[vendor] || [])])] : [];
  }
  function capabilities(provider) {
    let host;
    try { host = new URL(provider.baseUrl).hostname; } catch { return { thinking: 'unsupported', reasoning: false }; }
    if (provider.protocol === 'anthropic' && limitsFor(provider)?.vendor === 'MiniMax') {
      // Anthropic carries thinking in content blocks, never in reasoning_content.
      return { vendor: 'minimax', thinking: 'always', reasoning: false,
        reasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max'], defaultEffort: presets.MiniMax.reasoningEffort };
    }
    if (provider.protocol !== 'openai') return { thinking: 'unsupported', reasoning: false };
    const model = (provider.model || '').trim().toLowerCase();
    if (host === 'api.deepseek.com') return { vendor: 'deepseek', thinking: 'toggle', reasoning: true };
    if (['api.moonshot.cn', 'api.moonshot.ai'].includes(host)) {
      const toggle = /^kimi-k2\.[56](?:$|-)/.test(model);
      const fixed = /^kimi-k(?:2-thinking|2\.7-code|3)(?:$|-)/.test(model);
      const k3 = model === 'kimi-k3' && vendorFor(provider) === 'Kimi';
      return { vendor: 'kimi', thinking: toggle ? 'toggle' : fixed ? 'always' : 'unsupported', reasoning: true,
        completionTokens: k3, reasoningEfforts: k3 ? ['low', 'high', 'max'] : [] };
    }
    if (['open.bigmodel.cn', 'api.z.ai'].includes(host)) {
      const fixed = /^glm-5\.3(?:$|-)/.test(model);
      const toggle = /^glm-(?:4\.[567]|5(?:\.[12])?)(?:$|-)/.test(model);
      return { vendor: 'glm', thinking: fixed ? 'always' : toggle ? 'toggle' : 'unsupported', reasoning: true,
        preserved: fixed || /^glm-(?:4\.7|5(?:\.[12])?)(?:$|-)/.test(model) };
    }
    return { thinking: 'unsupported', reasoning: false };
  }
  function thinkingEnabled(provider) {
    const mode = capabilities(provider).thinking;
    return mode === 'always' || (mode === 'toggle' && provider.thinkingEnabled === true);
  }
  function reasoningEffort(provider) {
    const { reasoningEfforts: options, defaultEffort } = capabilities(provider);
    if (!options?.length) return undefined;
    const value = provider.reasoningEffort ?? defaultEffort ?? 'max';
    if (!options.includes(value)) throw new Error('可选的思考强度为 ' + options.join('、'));
    return value;
  }
  // Official documentation snapshot, checked 2026-09-28. See spec/model-limits.md.
  const catalog = [];
  function add(vendor, ids, contextTokens, maxTokens, source, note = '') {
    for (const model of ids.split(' ')) catalog.push({ vendor, model, contextTokens, maxTokens, source, note, checkedAt: '2026-09-28' });
  }
  add('DeepSeek', 'deepseek-flash deepseek-v4-pro', 1048576, 393216, 'https://api-docs.deepseek.com/zh-cn/api/list-models/');
  add('Kimi', 'kimi-k3', 1048576, 1048576, 'https://platform.kimi.com/docs/guide/kimi-k3-quickstart');
  add('Kimi', 'kimi-k2.6 kimi-k2.7-code kimi-k2.7-code-highspeed', 262144, 32768, 'https://platform.kimi.com/docs/guide/kimi-k2-6-quickstart', '输出采用官方示例的 32,768 Token 保守预算，文档未明确这些型号的输出硬上限。');
  add('GLM', 'glm-5.3 glm-5.3-flash glm-5.3-flashx glm-5.2', 1000000, 128000, 'https://docs.bigmodel.cn/cn/guide/start/model-overview');
  add('GLM', 'glm-5.1 glm-5 glm-5-turbo glm-4.7 glm-4.7-flash glm-4.7-flashx glm-4.6', 200000, 128000, 'https://docs.bigmodel.cn/cn/guide/start/model-overview');
  add('GLM', 'glm-4.5-air glm-4.5-airx glm-4.5-flash', 128000, 96000, 'https://docs.bigmodel.cn/cn/guide/start/model-overview');
  for (const model of ['gpt-5.5', 'gpt-5.4']) add('OpenAI', model, 1050000, 128000, 'https://developers.openai.com/api/docs/models/' + model);
  for (const model of ['gpt-5.4-mini', 'gpt-5.4-nano']) add('OpenAI', model, 400000, 128000, 'https://developers.openai.com/api/docs/models/' + model);
  add('OpenAI', 'gpt-4.1', 1047576, 32768, 'https://developers.openai.com/api/docs/models/gpt-4.1');
  add('OpenAI', 'gpt-4o', 128000, 16384, 'https://developers.openai.com/api/docs/models/gpt-4o');
  add('Anthropic', 'claude-fable-5-1 claude-opus-5-5 claude-sonnet-5', 1000000, 128000, 'https://platform.claude.com/docs/en/models/overview');
  add('Anthropic', 'claude-haiku-4-5 claude-haiku-4-5-20251001', 200000, 64000, 'https://platform.claude.com/docs/en/models/overview');
  add('Anthropic', 'claude-sonnet-4-6', 1000000, 128000, 'https://platform.claude.com/docs/en/models/sonnet-4-6/overview');
  function limitsFor(provider) {
    const vendor = vendorFor(provider, false);
    if (!vendor) return null;
    const model = (provider.model || '').trim().toLowerCase();
    return catalog.find(item => item.vendor === vendor && item.model.toLowerCase() === model) || null;
  }
  function providerBudget(input) {
    if (input.limitMode !== undefined && !['auto', 'manual'].includes(input.limitMode)) throw new Error('Token 配置模式不正确');
    const limits = limitsFor(input), automatic = input.limitMode === 'auto';
    if (automatic && !limits) throw new Error('尚未收录此地址与型号的官方参数，请手动填写 Token 预算');
    const maxTokens = automatic ? limits.maxTokens : Number(input.maxTokens ?? 8192);
    const contextTokens = automatic ? limits.contextTokens : Number(input.contextTokens ?? 512000);
    if (!Number.isInteger(maxTokens) || maxTokens < 256 || maxTokens > 1048576) throw new Error('最大输出长度需为 256–1,048,576 的整数');
    if (!Number.isInteger(contextTokens) || contextTokens < 4096 || contextTokens > 2097152 || (!automatic && contextTokens <= maxTokens)) throw new Error('上下文窗口需为 4,096–2,097,152 的整数；手动模式下必须大于最大输出');
    if (limits && (contextTokens > limits.contextTokens || (!limits.note && maxTokens > (limits.outputLimit ?? limits.maxTokens)))) throw new Error('Token 预算超过该型号的官方上限');
    return { maxTokens, contextTokens, limitMode: automatic ? 'auto' : 'manual' };
  }
  const api = { presets, vendorFor, modelOptionsFor, capabilities, thinkingEnabled, reasoningEffort, catalog, limitsFor, providerBudget, enableDesktopProviders };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.ImagineProviders = api;
})(globalThis);
