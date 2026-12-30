import type { AgentUsageReport, AgentUsageRow, TokenUsage } from '@orchestrator/core';
import { cleanTokens, usageView } from './token-usage.js';

export interface MeetingUsageRow extends AgentUsageRow {
  /** Some receipts were absent, unidentifiable or could not be added safely. */
  incomplete?: boolean;
}

export interface MeetingUsageLedger {
  version: 1;
  historyIncomplete: boolean;
  rows: MeetingUsageRow[];
}

export const newMeetingUsage = (historyIncomplete = false): MeetingUsageLedger => ({ version: 1, historyIncomplete, rows: [] });

const sources = new Set<AgentUsageReport['source']>(['opencode', 'codebuddy', 'gemini', 'dsh-sdk', 'claude-sdk', 'http']);
const fields = ['input', 'output', 'cacheRead', 'cacheWrite', 'reasoning', 'total'] as const;
const modelId = (value: unknown): string | undefined =>
  typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.:/@+ -]{0,511}$/.test(value) ? value : undefined;

/** One collector per admitted transport call, never per meeting turn or native session.
 * Adapter keys identify a complete step (OpenCode, DSH) or an updated cumulative
 * receipt (HTTP, Gemini, Claude, CodeBuddy); replaying a key replaces its value.
 * Never infer a token total from the prompt, text, cost or requested model. */
export class MeetingCallReceipts {
  private source?: AgentUsageReport['source'];
  private readonly parts = new Map<string, { tokens: TokenUsage; model?: string }>();
  private incomplete = false;

  add(report: AgentUsageReport): boolean {
    if (!report || !sources.has(report.source) || typeof report.key !== 'string' || !report.key ||
        report.key.length > 512 || !report.tokens || typeof report.tokens !== 'object' ||
        (this.source && this.source !== report.source)) {
      const changed = !this.incomplete;
      this.incomplete = true;
      return changed;
    }
    this.source = report.source;
    // Only step-oriented transports have additive independent receipt keys. All
    // other providers expose one cumulative snapshot for this admitted call.
    const key = report.source === 'opencode' || report.source === 'dsh-sdk' ? report.key : 'snapshot';
    if (!this.parts.has(key) && this.parts.size >= 10_000) {
      const changed = !this.incomplete;
      this.incomplete = true;
      return changed;
    }
    const part = { tokens: cleanTokens(report.tokens), model: modelId(report.model) };
    const prior = this.parts.get(key);
    if (prior && prior.model === part.model && fields.every(key => prior.tokens[key] === part.tokens[key])) return false;
    this.parts.set(key, part);
    return true;
  }

  view(): Pick<MeetingUsageRow, 'source' | 'tokens' | 'reportedModel' | 'incomplete'> {
    const parts = [...this.parts.values()];
    const models = new Set(parts.flatMap(({ model }) => model ? [model] : []));
    let incomplete = this.incomplete || parts.some(part => part.tokens.total === undefined);
    // A partial sum is useful (e.g. a cancelled OpenCode call after known steps),
    // but it must be labelled incomplete instead of being called the full total.
    const tokens: TokenUsage = {};
    for (const key of fields) {
      const values = parts.flatMap(part => part.tokens[key] === undefined ? [] : [part.tokens[key]!]);
      if (!values.length) continue;
      const subtotal = values.reduce((a, b) => a + b, 0);
      if (!Number.isSafeInteger(subtotal)) { incomplete = true; continue; }
      if (key !== 'total' && values.length !== parts.length) continue;
      tokens[key] = subtotal;
    }
    return {
      source: this.source,
      tokens: Object.keys(tokens).length ? tokens : undefined,
      reportedModel: models.size === 1 ? [...models][0] : undefined,
      incomplete: incomplete || undefined,
    };
  }
}

/** Explicit response whitelist: no receipt keys, raw provider data, native sessions or prompts.
 * Aggregate the full meeting; only the most recent 200 admitted calls are shown. */
export function meetingUsageView(ledger: MeetingUsageLedger, storageIncomplete = false) {
  const rows: AgentUsageRow[] = ledger.rows.map(row => ({
    id: row.id, agentId: row.agentId, nodeId: row.nodeId, title: row.title, attempt: row.attempt,
    requestedModel: modelId(row.requestedModel), reportedModel: modelId(row.reportedModel), startedAt: row.startedAt,
    finishedAt: row.finishedAt, status: row.status, source: sources.has(row.source!) ? row.source : undefined,
    tokens: row.tokens ? cleanTokens(row.tokens) : undefined,
  }));
  return { ...usageView(rows, 200), historyIncomplete: ledger.historyIncomplete,
    measurementIncomplete: storageIncomplete || ledger.rows.some(row => row.status !== 'completed' || row.incomplete === true) };
}
