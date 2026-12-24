import type { AgentRunRequest } from '@orchestrator/core';

/** Keep the startup deadline. Once the native session is usable, explicitly idle-mode
 * implementation calls report silence; ordinary bounded requests retain a hard deadline. */
export function nativeDeadline(request: Pick<AgentRunRequest, 'timeoutMs' | 'timeoutMode' | 'onProcessStatus'>, expire: () => void) {
  let ready = false, quiet = false, closed = false;
  let timer = setTimeout(expire, request.timeoutMs);
  const observe = () => {
    if (closed || !ready || request.timeoutMode !== 'idle') return;
    if (quiet) { quiet = false; request.onProcessStatus?.('cli_active'); }
    clearTimeout(timer);
    timer = setTimeout(() => {
      quiet = true;
      timer = setTimeout(expire, Math.max(30_000, request.timeoutMs));
      timer.unref();
      request.onProcessStatus?.('cli_quiet');
    }, request.timeoutMs);
    timer.unref();
  };
  return {
    ready() { if (!ready) { ready = true; request.onProcessStatus?.('cli_started'); observe(); } },
    observe,
    close() { closed = true; clearTimeout(timer); },
  };
}
export function nativeToolName(value: unknown): string {
  return typeof value === 'string' && /^[\p{L}\p{N}_.:-]{1,80}$/u.test(value) ? value : '工具操作';
}
export function numericUsage(raw: unknown): Record<string, number> | undefined {
  if (!raw || typeof raw !== 'object') return;
  const allowed = new Set(['input', 'inputTokens', 'input_tokens', 'promptTokens', 'prompt_tokens',
    'output', 'outputTokens', 'output_tokens', 'completionTokens', 'completion_tokens',
    'total', 'totalTokens', 'total_tokens', 'cache_read_input_tokens', 'cache_creation_input_tokens']);
  const pairs = Object.entries(raw).filter(([key, value]) => allowed.has(key) &&
    typeof value === 'number' && Number.isFinite(value) && value >= 0);
  return pairs.length ? Object.fromEntries(pairs) : undefined;
}