import type { AgentUsageRow, OrchestratorEvent, TokenUsage } from '@orchestrator/core';

const keys = ['input', 'output', 'cacheRead', 'cacheWrite', 'reasoning', 'total'] as const;
const count = (v: unknown): number | undefined => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : undefined;
const obj = (v: unknown): Record<string, unknown> => v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {};
const sum = (parts: (number | undefined)[]) => parts.every(v => v !== undefined)
  ? count(parts.reduce<number>((n,v) => n + v!, 0)) : undefined;

export function cleanTokens(data: TokenUsage): TokenUsage {
  return Object.fromEntries(keys.flatMap(k => count(data[k]) === undefined ? [] : [[k, data[k]]]));
}

/** Fields reflect transport semantics. Cache and reasoning are breakdowns, not extra tokens to add again. */
export function openCodeTokens(raw: unknown): TokenUsage {
  const t = obj(raw), cache = obj(t.cache);
  const cacheRead = count(cache.read), cacheWrite = count(cache.write), reasoning = count(t.reasoning);
  const input = sum([count(t.input), cacheRead, cacheWrite]);
  const output = sum([count(t.output), reasoning]);
  return cleanTokens({ input, output, cacheRead, cacheWrite, reasoning, total: count(t.total) ?? sum([input, output]) });
}

export function codeBuddyTokens(raw: unknown): TokenUsage {
  const t = obj(raw);
  return cleanTokens({ input: count(t.input_tokens), output: count(t.output_tokens), total: count(t.total_tokens),
    cacheRead: count(t.cache_read_input_tokens), cacheWrite: count(t.cache_creation_input_tokens) });
}

/** Gemini CLI result.stats is already aggregated across models. Do not add models or cache again. */
export function geminiCliTokens(raw: unknown): TokenUsage {
  const t = obj(raw);
  return cleanTokens({ input: count(t.input_tokens), output: count(t.output_tokens),
    cacheRead: count(t.cached), total: count(t.total_tokens) });
}

/** DSH SDK reports uncached input; cache fields are separate and reasoning is already in output. */
export function dshSdkTokens(raw: unknown): TokenUsage {
  const t = obj(raw);
  const input = count(t.inputTokens), output = count(t.outputTokens);
  const cacheRead = count(t.cacheReadTokens), cacheWrite = count(t.cacheWriteTokens);
  return cleanTokens({ input: sum([input, cacheRead ?? 0, cacheWrite ?? 0]), output,
    cacheRead, cacheWrite, reasoning: count(t.reasoningTokens), total: count(t.totalTokens) });
}

export function httpTokens(raw: unknown, protocol: 'openai' | 'anthropic'): TokenUsage {
  const t = obj(raw);
  if (protocol === 'anthropic') {
    const cacheRead = count(t.cache_read_input_tokens), cacheWrite = count(t.cache_creation_input_tokens);
    // Anthropic excludes cached tokens from input_tokens; use provider-specific fields only.
    const input = count(t.input_tokens) === undefined ? undefined : sum([count(t.input_tokens), cacheRead ?? 0, cacheWrite ?? 0]);
    const output = count(t.output_tokens);
    return cleanTokens({ input, output, cacheRead, cacheWrite, total: sum([input, output]) });
  }
  const input = count(t.prompt_tokens), output = count(t.completion_tokens);
  return cleanTokens({ input, output, total: count(t.total_tokens) ?? sum([input, output]),
    cacheRead: count(obj(t.prompt_tokens_details).cached_tokens),
    cacheWrite: count(obj(t.prompt_tokens_details).cache_write_tokens),
    reasoning: count(obj(t.completion_tokens_details).reasoning_tokens) });
}

export function collectTokens(parts: TokenUsage[]): TokenUsage {
  return !parts.length ? {} : cleanTokens(Object.fromEntries(keys.map(key => [key, sum(parts.map(part => part[key]))])));
}

type TokenUsageView = ReturnType<typeof usageView>;
const projections = new WeakMap<readonly OrchestratorEvent[], {
  offset: number; calls: Map<string, AgentUsageRow>; view?: TokenUsageView;
}>();

function usageProjection(events: readonly OrchestratorEvent[]) {
  let state = projections.get(events);
  if (!state || state.offset > events.length) {
    state = {offset:0,calls:new Map()};
    projections.set(events,state);
  }
  for (; state.offset < events.length; state.offset++) {
    const e = events[state.offset]!;
    if (e.type !== 'agent.usage' || typeof e.record?.id !== 'string') continue;
    const previous = state.calls.get(e.record.id);
    // Replays replace an existing row, not a delta. A duplicate start cannot overwrite settlement.
    if (!previous?.finishedAt || e.record.finishedAt) {
      state.calls.set(e.record.id,e.record);
      state.view = undefined;
    }
  }
  return state;
}

export function deriveTokenUsage(events: readonly OrchestratorEvent[]) {
  const state = usageProjection(events);
  return state.view ??= usageView([...state.calls.values()].reverse(), 200);
}

export function queryTokenUsage(events: readonly OrchestratorEvent[], query: {
  agentId?: string; nodeId?: string; status?: AgentUsageRow['status']; after?: string; limit: number;
}) {
  const rows = [...usageProjection(events).calls.values()].reverse();
  const agents = new Set<string>();
  const nodes = new Map<string, string>();
  const filtered: AgentUsageRow[] = [];
  for (const row of rows) {
    agents.add(row.agentId);
    if (row.nodeId && !nodes.has(row.nodeId)) nodes.set(row.nodeId,row.title);
    if ((!query.agentId || row.agentId === query.agentId) &&
        (!query.nodeId || row.nodeId === query.nodeId) &&
        (!query.status || row.status === query.status)) filtered.push(row);
  }
  // New records appear above this cursor. They do not shift the next page.
  const after = query.after ? rows.findIndex(row => row.id === query.after) : -1;
  if (query.after && after < 0) return null;
  // The anchor may have changed status while paging; count qualifying entries
  // preceding it in the unfiltered ordering rather than restarting the table.
  const eligible = (row: AgentUsageRow) =>
    (!query.agentId || row.agentId === query.agentId) &&
    (!query.nodeId || row.nodeId === query.nodeId) &&
    (!query.status || row.status === query.status);
  const start = after < 0 ? 0 : rows.slice(0,after+1).filter(eligible).length;
  const page = filtered.slice(start,start+query.limit);
  return { ...usageView(filtered,0), rows:page,
    matched:filtered.length, start:page.length ? start+1 : 0, end:start+page.length,
    next: start+page.length < filtered.length ? page.at(-1)?.id : undefined,
    agents: [...agents], nodes: [...nodes].map(([id,title])=>({id,title})),
  };
}

function usageView(entries: AgentUsageRow[], limit: number) {
  const calls = { completed: 0, failed: 0, interrupted: 0, pending: 0 };
  for (const entry of entries) {
    if (Object.hasOwn(calls,entry.status)) calls[entry.status]++;
  }
  const knownTotals = entries.flatMap(e => {
    const v = count(e.tokens?.total);
    return v === undefined ? [] : [v];
  });
  return {
    calls, tracked: entries.length, reported: entries.filter(e => e.tokens && Object.keys(e.tokens).length).length,
    totalsReported: knownTotals.length, total: knownTotals.length ? sum(knownTotals) : undefined,
    fields: Object.fromEntries(keys.filter(key => key !== 'total').flatMap(key => {
      const observed = entries.flatMap(entry => {
        const value = count(entry.tokens?.[key]);
        return value === undefined ? [] : [value];
      });
      return observed.length ? [[key, { reported: observed.length, subtotal: sum(observed) }]] : [];
    })),
    rows: entries.slice(0, limit),
  };
}
