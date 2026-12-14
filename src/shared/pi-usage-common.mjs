import providers from './providers.cjs';
export const zeroUsage = () => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } });
const count = value => Number.isSafeInteger(value) && value >= 0 ? value : undefined;

// OpenAI prompt_tokens includes cached input; Anthropic input_tokens excludes it.
// Reasoning tokens are already included in output, never add them a second time.
export function reportedUsage(raw = {}, protocol) {
  const input = count(raw.input ?? raw.prompt_tokens ?? raw.input_tokens);
  const output = count(raw.output ?? raw.completion_tokens ?? raw.output_tokens);
  const cacheRead = count(raw.cacheRead ?? raw.prompt_tokens_details?.cached_tokens ?? raw.prompt_cache_hit_tokens ?? raw.cache_read_input_tokens) ?? 0;
  const cacheWrite = count(raw.cacheWrite ?? raw.cache_creation_input_tokens) ?? 0;
  const usage = { ...zeroUsage(), input: input ?? 0, output: output ?? 0, cacheRead, cacheWrite };
  const validCache = protocol === 'anthropic' || input === undefined || cacheRead + cacheWrite <= input;
  if (protocol !== 'anthropic' && input !== undefined) usage.input = Math.max(0, input - cacheRead - cacheWrite);
  // Invalid counters cannot anchor a context estimate or a billing total.
  if (!validCache) { usage.input = input; usage.cacheRead = 0; usage.cacheWrite = 0; }
  usage.totalTokens = usage.input + usage.output + usage.cacheRead + usage.cacheWrite;
  return { usage, complete: input !== undefined && output !== undefined && validCache,
    reported: input !== undefined || output !== undefined || cacheRead > 0 || cacheWrite > 0 };
}

// Output allocation is an Imagine policy. Token estimation belongs to Pi.
export function contextBudget(provider, tokens, model) {
  const windowTokens = model?.contextWindow ?? provider.contextTokens ?? providers.DEFAULT_CONTEXT_TOKENS;
  const maximum = model?.maxTokens ?? provider.maxTokens ?? 8192;
  return { inputTokens: tokens, windowTokens,
    outputTokens: provider.limitMode === 'auto' && tokens !== null
      ? Math.max(256, Math.min(maximum, windowTokens - tokens - 32)) : maximum };
}

