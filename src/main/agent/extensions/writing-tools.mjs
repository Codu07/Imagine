import { SHELL_TOOL, WRITING_TOOLS } from '../writing-resources.mjs';

export function writingToolsExtension({ store, run, limits, stop, notify }) {
  const { novelId } = run;
  return pi => {
    let calls = 0;
    pi.on('tool_call', event => {
      try {
        run.controller.signal.throwIfAborted();
        if (++calls > limits.maxTools) {
          const error = new Error('达到本轮任务工具调用上限，可继续执行');
          stop(error);
          throw error;
        }
        if (!WRITING_TOOLS.includes(event.toolName)) throw new Error('此工具未启用');
        if (event.toolName !== SHELL_TOOL) {
          event.input.path = store.projects.resolveToolFile(novelId, event.input.path, event.toolName !== 'read');
        }
        notify('phase', { phase: '执行 ' + event.toolName, round: run.round });
      } catch (error) {
        return { block: true, reason: error.message };
      }
    });
    pi.on('tool_result', event => {
      if (event.toolName === 'read' || (event.isError && event.toolName !== SHELL_TOOL)) return;
      try {
        // Disk is authoritative, including after a nonzero shell exit.
        store.syncProject(novelId);
        if (event.toolName === SHELL_TOOL) return;
        const file = store.projects.relativeToolPath(novelId, event.input.path);
        const doc = store.book(store.state, novelId).documents.find(d => d.path === file);
        if (!doc) throw new Error('找不到已写入的文稿 ' + file);
        notify('tool', { name: event.toolName, callId: event.toolCallId, success: true, documentId: doc.id });
      } catch (error) {
        const failure = new Error('作品文件同步失败，请核对磁盘内容：' + error.message);
        stop(failure);
        return { isError: true, content: [{ type: 'text', text: failure.message }] };
      }
    });
  };
}
