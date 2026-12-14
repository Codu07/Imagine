import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { AssistantMessageEventStream, InMemoryCredentialStore, getCurrentSystemMessage, getCurrentSystemPrompt } from '@earendil-works/pi-ai';
import providers from '../../shared/providers.cjs';
import config from '../../shared/provider-config.js';
import { contextBudget, estimateMessages, reportedUsage, zeroUsage } from './pi-usage.mjs';

import { wireContext } from '../../shared/pi-wire.mjs';
export { wireContext } from '../../shared/pi-wire.mjs';
const cost = () => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 });

export async function modelAdapter({ provider, key, agentDir, generate = providers.generate, limits, run, notify, signal, onRequest = () => {}, onPartialUsage = () => {}, preview }) {
  const runtime = await ModelRuntime.create({ credentials: new InMemoryCredentialStore(), modelsPath: null, modelsStorePath: agentDir + '/model-catalog.json', refreshOnCreate: false, allowModelNetwork: false });
  const providerId = 'imagine-' + provider.id;
  let rounds = 0;
  const seen = new Set(run?.previousToolIds);
  runtime.registerProvider(providerId, {
    name: provider.name, api: provider.protocol === 'anthropic' ? 'anthropic-messages' : 'openai-completions', baseUrl: provider.baseUrl,
    // The key is held in this per-run closure only; no SDK auth file is written.
    apiKey: 'imagine-transport-owns-auth',
    models: [{ id: provider.model, name: provider.model, reasoning: config.thinkingEnabled(provider), input: ['text'], cost: cost(), contextWindow: provider.contextTokens || providers.DEFAULT_CONTEXT_TOKENS, maxTokens: provider.maxTokens || 8192 }],
    streamSimple(model, context, options = {}) {
      const stream = new AssistantMessageEventStream();
      const message = { role: 'assistant', content: [], api: model.api, provider: providerId, model: model.id,
        usage: zeroUsage(), stopReason: 'stop', timestamp: Date.now() };
      if (preview) {
        // The in-memory preview lets Pi prepare its exact prompt/tool declarations.
        // It never enters the transport, executes tools, or uses credentials.
        preview();
        stream.push({ type: 'done', reason: 'stop', message }); stream.end(message);
        return stream;
      }
      void (async () => {
        const roundSignal = AbortSignal.any([signal, ...(options.signal ? [options.signal] : []), AbortSignal.timeout(limits.roundMs)]);
        let rawUsage = {}, usageFinished = false;
        const finishUsage = () => {
          if (usageFinished) return;
          usageFinished = true;
          run.contextStreaming = false;
          const report = reportedUsage(rawUsage, provider.protocol);
          message.imagineUsage = { complete: report.complete, reported: report.reported };
          // A partial report must not become Pi's context baseline. Keep its
          // known consumption in a separate SDK usage entry instead.
          if (report.complete) message.usage = report.usage;
          else if (report.reported) onPartialUsage(report.usage, model);
        };
        try {
          if (++rounds > limits.maxRounds) throw new Error('达到模型调用轮次上限，可继续执行；已完成修改保留');
          roundSignal.throwIfAborted();
          onRequest();
          run.round = (run.roundBase || 0) + rounds; run.text = ''; run.reasoning = ''; run.phase = '模型生成'; run.contextStreaming = true;
          notify('round', { round: run.round, phase: run.phase });
          const wire = wireContext(context, provider);
          const tokens = run.piSession?.getContextUsage()?.tokens ?? estimateMessages(context.messages);
          const budget = contextBudget(provider, tokens, model);
          const result = await generate(provider, key, wire, { signal: roundSignal, budget,
            onUsage: usage => { rawUsage = usage; },
            onText: delta => { run.text += delta; notify('delta', { delta }); },
            onReasoning: delta => { run.reasoning += delta; notify('reasoning', { delta }); },
          });
          rawUsage = result.usage || rawUsage;
          roundSignal.throwIfAborted();
          const calls = (result.calls || []).map(c => {
            if (!c.id || seen.has(c.id) || ['__proto__', 'constructor', 'prototype'].includes(c.id)) throw new Error('模型返回重复或缺失的工具调用 ID');
            seen.add(c.id);
            return { type: 'toolCall', id: c.id, name: c.name, arguments: JSON.parse(c.arguments) };
          });
          message.content = [...(result.reasoning ? [{ type: 'thinking', thinking: result.reasoning }] : []), ...(result.text ? [{ type: 'text', text: result.text }] : []), ...calls];
          message.stopReason = calls.length ? 'toolUse' : 'stop';
          message.imagineNative = { protocol: provider.protocol, model: provider.model, message: result.assistantMessage };
          finishUsage();
          stream.push({ type: 'done', reason: message.stopReason, message }); stream.end(message);
        } catch (error) {
          message.stopReason = signal.aborted || options.signal?.aborted ? 'aborted' : 'error';
          message.errorMessage = roundSignal.aborted && !signal.aborted && !options.signal?.aborted ? '请求超时。' : error.message || '模型请求失败';
          message.content = [...(run.reasoning ? [{ type: 'thinking', thinking: run.reasoning }] : []), ...(run.text ? [{ type: 'text', text: run.text }] : [])];
          finishUsage();
          stream.push({ type: 'error', reason: message.stopReason, error: message }); stream.end(message);
        }
      })();
      return stream;
    },
  });
  return { modelRuntime: runtime, model: runtime.getModel(providerId, provider.model) };
}
