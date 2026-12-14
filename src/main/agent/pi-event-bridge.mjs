const textOf = (content, type = 'text') => (content || []).filter(c => c.type === type).map(c => c[type]).join('\n');

// SQLite is a disposable UI projection. Never feed these records back into Pi.
export function projectSession(store, novelId, sessionId, manager, { live = false } = {}) {
  const messages = [], runs = [];
  let user, run, outcome;
  const finish = () => {
    if (!user) return;
    if (outcome) { user.status = outcome.status; if (outcome.error) user.error = outcome.error; }
    else { user.status = live ? 'running' : 'interrupted'; if (!live) user.error = '上次生成被中断，文件修改保留。继续时先核对未完成调用，不会自动重放。'; }
    if (user.status === 'done') {
      const step = run.steps.at(-1);
      messages.push({ id: user.id + ':reply', sessionId, role: 'assistant', agentMessageId: user.id, text: step?.text || '任务已完成。', reasoningContent: step?.reasoning || '', timestamp: step?.timestamp || user.timestamp });
    }
  };
  for (const entry of manager.getBranch()) {
    if (entry.type === 'custom' && entry.customType === 'imagine.turn') {
      finish(); outcome = null;
      const data = entry.data;
      user = { id: data.messageId, sessionId, role: 'user', text: data.text, context: data.context, timestamp: entry.timestamp, runId: data.runId, piEntryId: entry.id, status: 'running' };
      run = { engine: 'pi', messageId: user.id, sessionId, protocol: data.protocol, steps: [], receipts: {}, rounds: 0 };
      messages.push(user); runs.push(run);
    } else if (entry.type === 'custom' && entry.customType === 'imagine.attempt' && user) { outcome = null; user.runId = entry.data.runId; }
    else if (entry.type === 'custom' && entry.customType === 'imagine.outcome' && user) outcome = entry.data;
    else if (entry.type === 'message' && run) {
      const m = entry.message;
      if (m.role === 'assistant') {
        const step = { piEntryId: entry.id, text: textOf(m.content), reasoning: textOf(m.content, 'thinking'), timestamp: entry.timestamp,
          calls: m.content.filter(c => c.type === 'toolCall').map(c => ({ id: c.id, name: c.name, arguments: JSON.stringify(c.arguments) })),
          stopReason: m.stopReason };
        run.steps.push(step); run.rounds++;
      } else if (m.role === 'toolResult') {
        run.receipts[m.toolCallId] = { success: !m.isError, error: m.isError ? textOf(m.content) : undefined };
      }
    }
  }
  finish();
  store.transact(state => {
    const b = store.book(state, novelId);
    // If the SDK has not yet accepted an input, keep its local pending/error row.
    const localOnly = b.messages.filter(m => m.sessionId === sessionId && m.role === 'user' && !messages.some(p => p.id === m.id));
    b.messages = [...b.messages.filter(m => m.sessionId !== sessionId), ...messages, ...localOnly];
    b.agentRuns = [...(b.agentRuns || []).filter(r => r.sessionId !== sessionId), ...runs];
  }, { external: true });
}

export function eventBridge({ session, store, run, notify, stop }) {
  let settled = false, timer, completedRound = 0;
  const unsubscribe = session.subscribe(event => {
    if (event.type === 'tool_execution_start' || event.type === 'tool_execution_end') {
      run.activeToolCallId = event.type === 'tool_execution_start' ? event.toolCallId : null;
      notify(event.type === 'tool_execution_start' ? 'tool-start' : 'tool-end', { callId: event.toolCallId });
    }
    if (event.type === 'agent_settled') settled = true;
    if (event.type === 'message_end' && event.message.role === 'assistant') completedRound = run.round;
    if (['message_end', 'tool_execution_end'].includes(event.type)) {
      // Pi's public event precedes its append. This is only an early preview;
      // settlement always projects again from the durable SessionManager.
      if (timer) return;
      timer = setImmediate(() => {
        timer = undefined;
        try {
          projectSession(store, run.novelId, run.sessionId, session.sessionManager, { live: true });
          // An older event may settle after the next request has already begun.
          // Never erase that request's live text or partial reasoning.
          if (completedRound && run.round === completedRound) { run.text = ''; run.reasoning = ''; }
          notify('step');
        }
        catch (error) { stop(error); }
      });
    }
  });
  return { unsubscribe() { if (timer) clearImmediate(timer); unsubscribe(); }, get settled() { return settled; } };
}
