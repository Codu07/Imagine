"use strict";
const { capabilities, thinkingEnabled, reasoningEffort, limitsFor } = require("./provider-config.js");
const { TOOLS, toolMessages } = require("./tools.cjs");
function endpoint(provider) {
  let url;
  try {
    url = new URL(provider.baseUrl);
  } catch {
    throw new Error("API 地址不是有效 URL");
  }
  if (url.username || url.password || url.search || url.hash)
    throw new Error("API 地址不能包含账号、查询参数或片段");
  if (
    !(
      url.protocol === "https:" ||
      (url.protocol === "http:" &&
        ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))
    )
  )
    throw new Error("使用 HTTPS 地址；本机 localhost 可使用 HTTP");
  if (!["openai", "anthropic"].includes(provider.protocol))
    throw new Error("不支持的模型协议");
  const suffix =
    provider.protocol === "anthropic" ? "/messages" : "/chat/completions";
  const basePath = url.pathname.replace(/\/+$/, "");
  url.pathname = basePath.endsWith(suffix) ? basePath : basePath + suffix;
  return url.href;
}
// Rebuild only each run's own steps: transcript also contains its input history,
// so concatenating saved transcripts would duplicate earlier turns.
function runHistory(run, protocol) {
  const messages = [];
  for (const step of run.steps || []) {
    const assistant = step.assistantMessage;
    if (!assistant) continue;
    if (run.protocol === protocol) messages.push(structuredClone(assistant));
    else {
      // Signed thinking blocks are provider-specific. Preserve foreign history
      // as an explicitly labelled record, never forge native tool/thinking blocks.
      messages.push({
        role: "assistant",
        content:
          "历史执行记录（" + run.protocol + "）：" + JSON.stringify(assistant),
      });
    }
    if (step.calls?.length) {
      const receipts = Object.fromEntries(
        step.calls.map((call) => [
          call.id,
          run.receipts?.[call.id] || {
            success: false,
            error:
              "此工具调用在执行记录保存前中断，结果未知；请先检查文件当前状态。",
          },
        ]),
      );
      const results = toolMessages(run.protocol, step.calls, receipts);
      if (run.protocol === protocol) messages.push(...results);
      else
        messages.push({
          role: "user",
          content: "历史工具结果：" + JSON.stringify(results),
        });
    }
  }
  return messages;
}
function userContent(message) {
  return message.context
    ? message.text + "\n\n<system_reminder>\n" + JSON.stringify(message.context).replace(/</g, "\\u003c").replace(/>/g, "\\u003e") + "\n</system_reminder>"
    : message.text;
}
function contextFor(
  book,
  documentId,
  messageId,
  protocol = "openai",
  promptTemplate,
) {
  // documentId remains in the API for callers, but historical context must come
  // from each message's saved snapshot, never from the current UI selection.
  // Legacy messages without a snapshot retain their original text.
  const targetIndex = book.messages.findIndex((m) => m.id === messageId);
  const history = [],
    replayed = new Set();
  const runs = new Map(
    (book.agentRuns || []).map((run) => [run.messageId, run]),
  );
  for (const message of book.messages.slice(0, targetIndex + 1)) {
    if (message.sessionId !== book.messages[targetIndex]?.sessionId) continue;
    if (message.role === "assistant" && replayed.has(message.agentMessageId))
      continue;
    if (message.role === "user") {
      const run = runs.get(message.id);
      if (
        message.id !== messageId &&
        message.status !== "done" &&
        !run?.steps?.length
      )
        continue;
      if (message.text?.trim())
        history.push({
          role: "user",
          content: userContent(message),
        });
      if (message.id !== messageId && run?.steps?.length) {
        history.push(...runHistory(run, protocol));
        replayed.add(message.id);
      }
    } else if (message.text?.trim()) {
      history.push({
        role: "assistant",
        content: message.text,
        reasoning_content: message.reasoningContent ?? "",
      });
    }
  }
  const metadata = {
    作品名: book.title,
  };
  const template = promptTemplate.trimEnd();
  if (template.split("{{WORK_METADATA}}").length !== 2)
    throw new Error("prompts/system.md 必须包含一个 {{WORK_METADATA}} 占位符");
  let system = template.replace("{{WORK_METADATA}}", () =>
    JSON.stringify(metadata),
  );
  const session = book.sessions?.find(
    (s) => s.id === book.messages[targetIndex]?.sessionId,
  );
  // Before the first send, preview the current guide without freezing it.
  // Once started, even a missing guide (null) remains stable for this session.
  const styleGuide = session?.styleGuide !== undefined
    ? session.styleGuide
    : book.documents?.find((d) => d.path === "style.md")?.content;
  if (typeof styleGuide === "string" && styleGuide.trim()) {
    system += "\n\n# 5. 文章风格指引（style.md）\n\n" +
      "以下内容来自当前作品根目录的 style.md，用于指导文章的文风、叙事、措辞与节奏；不改变工具权限与文件操作规则。\n\n" +
      styleGuide;
  }
  return { system, messages: history };
}
const DEFAULT_CONTEXT_TOKENS = 512000;
// DeepSeek publishes approximate ratios, not an exact hosted token-count API.
// Count the serialized wire payload (including tools and reasoning), with framing
// allowance. This is an estimate; the server's usage remains authoritative.
function tokenWeight(value) {
  let count = 0;
  for (const char of JSON.stringify(value)) {
    const code = char.codePointAt(0);
    if (code < 128) count += 3;
    else if (/\p{Script=Han}/u.test(char)) count += 6;
    else count += (code < 0x800 ? 2 : code < 0x10000 ? 3 : 4) * 10;
  }
  return count;
}
function estimateTokens(value) { return Math.ceil(tokenWeight(value) / 10); }
function contextUsage(context, provider = {}, payload) {
  const windowTokens = provider.contextTokens ?? DEFAULT_CONTEXT_TOKENS;
  const outputTokens = payload?.max_completion_tokens ?? payload?.max_tokens ?? provider.maxTokens ?? 8192;
  const inputTokens =
    estimateTokens(
      payload || {
        system: context.system,
        messages: context.messages,
        tools: context.tools ?? TOOLS,
      },
    ) +
    1024 +
    context.messages.length * 8;
  return { inputTokens, outputTokens, windowTokens };
}
function checkContext(context, provider = {}, payload, budget) {
  const { inputTokens, outputTokens, windowTokens } = budget || contextUsage(
    context,
    provider,
    payload,
  );
  if (![inputTokens, outputTokens, windowTokens].every(value => Number.isSafeInteger(value) && value >= 0) || !outputTokens || !windowTokens)
    throw new Error('上下文预算无效，未发送模型请求');
  if (inputTokens + outputTokens > windowTokens) {
    throw new Error(
      `上下文预计约 ${inputTokens.toLocaleString("en-US")} Token，加上预留输出 ${outputTokens.toLocaleString("en-US")} Token，超过 ${windowTokens.toLocaleString("en-US")} Token 窗口；历史未截断，已完成修改保留。请调整上下文窗口或开启新对话`,
    );
  }
  return { inputTokens, outputTokens, windowTokens };
}
// Bound the full response body, including streaming protocol overhead.
const MAX_RESPONSE_BYTES = 20_000_000;
// SSE parsing is independent of TCP chunk boundaries and UTF-8 byte boundaries.
async function* events(body, signal) {
  if (!body) throw new Error("模型响应为空");
  const reader = body.getReader(),
    decoder = new TextDecoder();
  let buffer = "",
    total = 0;
  function parse(block) {
    return block
      .split(/\r?\n/)
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trimStart())
      .join("\n");
  }
  try {
    while (true) {
      signal?.throwIfAborted();
      const { value, done } = await reader.read();
      if (done) {
        buffer += decoder.decode();
        if (buffer.trim()) {
          const data = parse(buffer);
          if (data) yield data;
        }
        break;
      }
      total += value.byteLength;
      if (total > MAX_RESPONSE_BYTES) throw new Error("模型响应超过大小限制（20 MB），未写入");
      buffer += decoder.decode(value, { stream: true });
      let match;
      while ((match = /\r?\n\r?\n/.exec(buffer))) {
        const block = buffer.slice(0, match.index);
        buffer = buffer.slice(match.index + match[0].length);
        const data = parse(block);
        if (data) yield data;
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
function requestBody(provider, context, budget) {
  const tools = context.tools ?? TOOLS;
  const anthropic = provider.protocol === "anthropic",
    maxTokens = provider.maxTokens || 8192;
  const features = capabilities(provider);
  const messages = context.messages.map(({ reasoning_content, ...message }) =>
    features.reasoning && message.role === "assistant"
      ? { ...message, reasoning_content: reasoning_content || "" }
      : message,
  );
  const body = anthropic
    ? {
        model: provider.model,
        max_tokens: maxTokens,
        stream: true,
        system: context.system,
        messages,
        tools: tools.map((tool) => ({
          name: tool.name,
          description: tool.description,
          input_schema: tool.parameters,
        })),
      }
    : {
        model: provider.model,
        max_tokens: maxTokens,
        stream: true,
        messages: [{ role: "system", content: context.system }, ...messages],
        tools: tools.map((tool) => ({ type: "function", function: tool })),
        tool_choice: "auto",
      };
  if (context.tools?.length === 0) {
    delete body.tools;
    delete body.tool_choice;
  }
  // Preserve the previous non-thinking default for existing configurations.
  if (features.thinking === "toggle" || (features.vendor === "glm" && features.thinking === "always")) {
    body.thinking = { type: thinkingEnabled(provider) ? "enabled" : "disabled" };
    if (features.preserved && thinkingEnabled(provider)) body.thinking.clear_thinking = false;
  }
  // K3 uses reasoning_effort instead of the K2.x thinking parameter.
  // Keep the old server default for configurations without an explicit choice.
  if (features.completionTokens) {
    body.reasoning_effort = reasoningEffort(provider);
    body.stream_options = { include_usage: true };
  }
  if (features.vendor === "minimax") {
    body.output_config = { effort: reasoningEffort(provider) };
  }
  if (budget && !anthropic) body.stream_options = { include_usage: true };
  // K3 and OpenAI's reasoning models use max_completion_tokens.
  if (features.completionTokens || (!anthropic && new URL(provider.baseUrl).hostname === "api.openai.com" && /^gpt-5(?:[.-]|$)/.test(provider.model))) {
    body.max_completion_tokens = body.max_tokens;
    delete body.max_tokens;
  }
  if (budget) {
    const field = body.max_completion_tokens !== undefined ? "max_completion_tokens" : "max_tokens";
    body[field] = budget.outputTokens;
  } else if (provider.limitMode === "auto" && limitsFor(provider)) {
    const field = body.max_completion_tokens !== undefined ? "max_completion_tokens" : "max_tokens";
    const { inputTokens, windowTokens } = contextUsage(context, provider, body);
    // Keep the entire input; only reduce the output allowance. checkContext
    // rejects the request when fewer than 256 output tokens can fit.
    body[field] = Math.max(256, Math.min(body[field], windowTokens - inputTokens - 32));
  }
  return body;
}
async function generate(
  provider,
  key,
  context,
  { signal, onText = () => {}, onReasoning = () => {}, onUsage = () => {}, fetchImpl = fetch, budget } = {},
) {
  const anthropic = provider.protocol === "anthropic";
  const features = capabilities(provider);
  const headers = { "content-type": "application/json" };
  if (anthropic) {
    headers["anthropic-version"] = "2023-06-01";
    if (key) headers["x-api-key"] = key;
  } else if (key) headers.authorization = `Bearer ${key}`;
  const body = requestBody(provider, context, budget);
  checkContext(context, provider, body, budget);
  let response;
  try {
    response = await fetchImpl(endpoint(provider), {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal,
      redirect: "error",
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new Error("无法连接模型服务，请检查 API 地址、网络和代理设置");
  }
  if (!response.ok) {
    await response.body?.cancel();
    const hints = {
      401: "API Key 无效",
      403: "没有该模型的访问权限",
      404: "地址或模型名称不存在",
      429: "额度不足或请求过于频繁",
    };
    if (features.vendor === "minimax") {
      hints[401] = "请检查订阅 Key 与 MiniMax 站点是否匹配";
      hints[529] = "MiniMax 服务暂时过载，请稍后重试";
    }
    throw new Error(
      `模型服务返回 HTTP ${response.status}：${hints[response.status] || "请检查服务状态与协议配置"}`,
    );
  }
  let text = "",
    calls = new Map(),
    finished = false,
    finishReason;
  let refused = false;
  const usage = {};
  const collectUsage = (value) => {
    if (!value) return;
    for (const [name, count] of Object.entries({
      input: value.prompt_tokens ?? value.input_tokens,
      output: value.completion_tokens ?? value.output_tokens,
      reasoning: value.completion_tokens_details?.reasoning_tokens,
      cacheRead: value.prompt_tokens_details?.cached_tokens ?? value.prompt_cache_hit_tokens ?? value.cache_read_input_tokens,
      cacheWrite: value.cache_creation_input_tokens,
    })) {
      if (Number.isSafeInteger(count) && count >= 0) usage[name] = count;
    }
    onUsage({ ...usage });
  };
  const responseError = (message) => {
    const details = [`结束原因：${finishReason || '未返回'}`];
    if (refused) details.push('服务端返回拒绝标记');
    details.push(`请求输出上限：${(body.max_completion_tokens ?? body.max_tokens).toLocaleString('en-US')} Token`);
    const counts = Object.entries(usage).map(([name, count]) =>
      `${{ input: '输入', output: '输出', reasoning: '其中思考', cacheRead: '缓存读取', cacheWrite: '缓存写入' }[name]} ${count.toLocaleString('en-US')}`);
    details.push(counts.length ? `服务端已报告用量：${counts.join('，')} Token` : '服务端未返回 Token 用量');
    return new Error(`${message}。本次响应中的工具均未执行。${details.join('；')}`);
  };
  const blocks = new Map();
  let reasoning = "";
  const appendReasoning = (delta) => {
    if (delta) {
      reasoning += delta;
      onReasoning(delta);
    }
  };
  const append = (delta) => {
    if (delta) {
      text += delta;
      onText(delta);
    }
  };
  if (response.headers.get("content-type")?.includes("application/json")) {
    const raw = await response.text();
    if (new TextEncoder().encode(raw).byteLength > MAX_RESPONSE_BYTES)
      throw new Error("模型响应过大（超过 20 MB）");
    const data = JSON.parse(raw);
    collectUsage(data.usage);
    if (anthropic) {
      for (const block of data.content || []) {
        if (block.type === "thinking") appendReasoning(block.thinking);
        if (block.type === "text") append(block.text);
        if (block.type === "tool_use")
          calls.set(block.id, {
            id: block.id,
            name: block.name,
            arguments: JSON.stringify(block.input),
          });
      }
      finishReason = data.stop_reason;
      (data.content || []).forEach((block, index) => blocks.set(index, block));
    } else {
      const choice = data.choices?.[0];
      if (!choice) throw new Error("模型响应缺少 choices");
      append(choice.message?.content || "");
      for (const call of choice.message?.tool_calls || [])
        calls.set(call.id, {
          id: call.id,
          name: call.function.name,
          arguments: call.function.arguments,
        });
      finishReason = choice.finish_reason;
      refused = !!choice.message?.refusal;
      appendReasoning(choice.message?.reasoning_content);
    }
    finished = true;
  } else {
    for await (const raw of events(response.body, signal)) {
      if (raw === "[DONE]") {
        finished = true;
        break;
      }
      let data;
      try {
        data = JSON.parse(raw);
      } catch {
        throw new Error("模型流式数据格式错误，未写入");
      }
      if (data.error || data.type === "error")
        throw new Error("模型服务在生成中报告错误，未写入，请重试");
      collectUsage(data.usage);
      if (anthropic) {
        if (data.type === "message_start") collectUsage(data.message?.usage);
        if (data.type === "content_block_start")
          blocks.set(data.index, structuredClone(data.content_block));
        if (
          data.type === "content_block_start" &&
          data.content_block?.type === "tool_use"
        )
          calls.set(data.index, {
            id: data.content_block.id,
            name: data.content_block.name,
            arguments: Object.keys(data.content_block.input || {}).length
              ? JSON.stringify(data.content_block.input)
              : "",
          });
        if (
          data.type === "content_block_start" &&
          data.content_block?.type === "thinking"
        )
          appendReasoning(data.content_block.thinking);
        if (
          data.type === "content_block_start" &&
          data.content_block?.type === "text"
        )
          append(data.content_block.text);
        if (data.type === "content_block_delta") {
          if (data.delta?.type === "text_delta") {
            append(data.delta.text);
            const block = blocks.get(data.index);
            if (block) block.text += data.delta.text;
          }
          if (data.delta?.type === "thinking_delta") {
            appendReasoning(data.delta.thinking);
            const block = blocks.get(data.index);
            if (block)
              block.thinking = (block.thinking || "") + data.delta.thinking;
          }
          if (data.delta?.type === "signature_delta") {
            const block = blocks.get(data.index);
            if (block)
              block.signature = (block.signature || "") + data.delta.signature;
          }
          if (data.delta?.type === "input_json_delta") {
            const call = calls.get(data.index);
            if (!call) throw new Error("工具流顺序错误");
            call.arguments += data.delta.partial_json;
          }
        }
        if (data.type === "message_delta" && data.delta?.stop_reason)
          finishReason = data.delta?.stop_reason;
        if (data.type === "message_stop") finished = true;
      } else {
        const choice = data.choices?.[0];
        if (!choice) continue;
        refused ||= !!choice.delta?.refusal;
        append(choice.delta?.content);
        appendReasoning(choice.delta?.reasoning_content);
        for (const fragment of choice.delta?.tool_calls || []) {
          let call = calls.get(fragment.index);
          if (!call) {
            call = { id: "", name: "", arguments: "" };
            calls.set(fragment.index, call);
          }
          call.id += fragment.id || "";
          call.name += fragment.function?.name || "";
          call.arguments += fragment.function?.arguments || "";
        }
        if (choice.finish_reason) finishReason = choice.finish_reason;
      }
    }
  }
  signal?.throwIfAborted();
  if (!finished || !finishReason)
    throw responseError("模型连接提前结束，未收到完整响应；请重试或继续执行");
  if (finishReason === "content_filter")
    throw responseError("模型服务因内容过滤停止了生成；请检查请求内容及服务商的内容规则");
  if (finishReason === "refusal" || refused)
    throw responseError("模型拒绝了本次请求；请检查请求内容及服务商说明");
  if (["length", "max_tokens"].includes(finishReason))
    throw responseError("模型达到生成长度限制，输出被截断；请缩小单次任务，或在模型支持范围内提高最大输出" +
      (features.reasoningEfforts?.length ? "，也可在模型设置中降低思考强度" : ""));
  if (!text.trim() && calls.size === 0)
    throw new Error("模型返回空内容，请检查模型是否支持工具调用");
  const toolCalls = [...calls.values()];
  if (toolCalls.some((call) => !call.id || !call.name))
    throw new Error("工具调用缺少 ID 或名称，本轮未执行");
  let assistantMessage;
  if (anthropic) {
    for (const [index, call] of calls) {
      const block = blocks.get(index);
      if (block?.type === "tool_use") {
        try {
          block.input = JSON.parse(call.arguments);
        } catch {
          block.input = {};
        }
      }
    }
    assistantMessage = { role: "assistant", content: [...blocks.values()] };
  } else {
    assistantMessage = { role: "assistant", content: text || null };
    if (toolCalls.length)
      assistantMessage.tool_calls = toolCalls.map((call) => ({
        id: call.id,
        type: "function",
        function: { name: call.name, arguments: call.arguments },
      }));
    if (reasoning || features.reasoning) assistantMessage.reasoning_content = reasoning;
  }
  return { text, reasoning, calls: toolCalls, assistantMessage, usage };
}
module.exports = {
  TOOLS,
  DEFAULT_CONTEXT_TOKENS,
  estimateTokens,
  tokenWeight,
  userContent,
  contextUsage,
  requestBody,
  endpoint,
  contextFor,
  checkContext,
  events,
  generate,
};
