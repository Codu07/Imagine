import { estimateTokens } from '@earendil-works/pi-coding-agent';
import { createInitialSystemMessage, getCurrentSystemMessage } from '@earendil-works/pi-ai';
import providers from '../../shared/providers.cjs';

import { contextBudget } from '../../shared/pi-usage-common.mjs';
export { zeroUsage, reportedUsage, contextBudget } from '../../shared/pi-usage-common.mjs';

export function estimateMessages(messages) {
  const system = getCurrentSystemMessage(messages);
  return (system ? estimateTokens(system) : 0) + messages.filter(m => m.role !== 'system').reduce((sum, message) => sum + estimateTokens(message), 0);
}

// Title generation and connection tests have no AgentSession, but use the same
// public SDK estimator and budget policy as the writing agent.
export function statelessBudget(provider, context) {
  return contextBudget(provider, estimateMessages([
    createInitialSystemMessage(context.system, context.tools || []),
    ...context.messages.map(message => ({ ...message, timestamp: 0 })),
  ]));
}

export function sessionUsage(session) {
  const stats = session.getSessionStats();
  const assistants = session.sessionManager.getEntries().filter(e => e.type === 'message' && e.message.role === 'assistant');
  return { tokens: stats.contextUsage?.tokens ?? null, totals: stats.tokens,
    // Older transcripts did not record whether zero meant missing usage.
    incompleteResponses: assistants.filter(e => e.message.imagineUsage?.complete !== true).length };
}

export function pendingTokens({ draft, documentPath, live }) {
  if (live) return live.contextStreaming ? estimateTokens({ role: 'assistant', content: [
    { type: 'text', text: live.text || '' }, { type: 'thinking', thinking: live.reasoning || '' },
  ] }) : 0;
  return String(draft || '').trim() ? estimateTokens({ role: 'user', content: providers.userContent({
    text: String(draft).trim(), context: { 当前文件路径: documentPath || null },
  }) }) : 0;
}
