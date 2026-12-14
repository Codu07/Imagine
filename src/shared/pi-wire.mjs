import { getCurrentSystemMessage, getCurrentSystemPrompt } from '@earendil-works/pi-ai';
const textOf = content => typeof content === 'string' ? content : (content || []).filter(b => b.type === 'text').map(b => b.text).join('\n');

// A transport adapter, not an agent loop: Pi supplies the authoritative transcript
// and native tool schemas. Existing Imagine transport keeps its byte-counted SSE,
// timeouts, context budget, reasoning settings and provider diagnostics.
export function wireContext(context, provider) {
  const messages = [], anthropic = provider.protocol === 'anthropic';
  for (const m of context.messages) {
    if (m.role === 'system') continue;
    if (m.role === 'user') { messages.push({ role: 'user', content: textOf(m.content) }); continue; }
    if (m.role === 'assistant') {
      if (['error', 'aborted'].includes(m.stopReason)) continue;
      if (m.imagineNative?.protocol === provider.protocol && m.imagineNative.model === provider.model) {
        messages.push(structuredClone(m.imagineNative.message)); continue;
      }
      const calls = m.content.filter(b => b.type === 'toolCall'), text = textOf(m.content);
      if (anthropic) messages.push({ role: 'assistant', content: [
        ...(text ? [{ type: 'text', text }] : []), ...calls.map(c => ({ type: 'tool_use', id: c.id, name: c.name, input: c.arguments })),
      ] });
      else messages.push({ role: 'assistant', content: text || null, ...(calls.length ? { tool_calls: calls.map(c => ({ id: c.id, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.arguments) } })) } : {}) });
      continue;
    }
    if (m.role === 'toolResult') {
      const content = textOf(m.content);
      if (anthropic) {
        const block = { type: 'tool_result', tool_use_id: m.toolCallId, content, is_error: !!m.isError };
        const last = messages.at(-1);
        if (last?.role === 'user' && Array.isArray(last.content) && last.content.every(c => c.type === 'tool_result')) last.content.push(block);
        else messages.push({ role: 'user', content: [block] });
      } else messages.push({ role: 'tool', tool_call_id: m.toolCallId, content });
    }
  }
  const current = getCurrentSystemMessage(context.messages);
  return { system: getCurrentSystemPrompt(context.messages), messages,
    tools: (current?.toolsAdded || context.tools || []).map(t => ({ name: t.name, description: t.description, parameters: t.parameters })) };
}

