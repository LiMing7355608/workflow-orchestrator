import type { AgentProfile, AgentRunRequest, ReasoningReceipt } from '@orchestrator/core';
import { z } from 'zod';
import type { ModelOption, ModelReasoning, ReasoningLevel } from './model-providers.js';

export const reasoningIdSchema = z.string().trim().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/);
const labels: Record<string, string> = { minimal: '极低', low: '低', medium: '中', high: '高', xhigh: '超高', max: '最高', none: '关闭', off: '关闭', on: '开启' };
const order = ['off', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];

export type { ReasoningReceipt } from '@orchestrator/core';

export type ResolveReasoning = (agent: AgentProfile, model?: string, workspace?: string, refresh?: boolean) => Promise<ModelOption | undefined>;

export function reasoningOptions(ids: unknown[], defaultId?: string): ModelReasoning | undefined {
  const unique = [...new Set(ids.filter((id): id is string => typeof id === 'string' && id !== 'default' && reasoningIdSchema.safeParse(id).success))];
  if (!unique.length) return undefined;
  const sorted = unique.every((id) => order.includes(id)) ? unique.sort((a, b) => order.indexOf(a) - order.indexOf(b)) : unique;
  return { levels: sorted.map((id) => ({ id, label: labels[id] ?? id })), defaultId };
}

export function chooseReasoning(model: ModelOption | undefined, fixed: string | undefined, short: boolean) {
  const levels = model?.reasoning?.levels ?? [];
  const requested = levels.find(({ id }) => id === fixed);
  const candidates = levels.filter(({ id }) => id !== 'off' && id !== 'none');
  const active = requested ?? (fixed ? undefined : candidates[short ? 0 : Math.floor((candidates.length - 1) / 2)]);
  const next = active && !requested ? candidates[candidates.indexOf(active) + 1] : undefined;
  const receipt: ReasoningReceipt = active
    ? { level: active.id, label: active.label, mode: requested ? 'fixed' : 'automatic' }
    : { label: '客户端默认', mode: 'default', ...(fixed ? { reason: '当前模型未确认所选档位 ' + fixed + '，沿用客户端默认。' } : {}) };
  return { receipt, next };
}

export function raiseReasoning(previous: ReasoningReceipt, level: ReasoningLevel, reason: string): ReasoningReceipt {
  return { level: level.id, label: level.label, mode: 'raised', previous: previous.label, reason };
}

const requestSchema = z.object({ reasoningRequest: z.object({ reason: z.string().trim().min(8).max(360) }) }).strict();

export function reasoningRequest(texts: string[]) {
  for (const text of texts) {
    const trimmed = text.trim();
    const json = /^```(?:json)?\s*([\s\S]*?)```$/i.exec(trimmed)?.[1] ?? trimmed;
    try {
      const parsed = requestSchema.safeParse(JSON.parse(json));
      if (parsed.success) return parsed.data.reasoningRequest;
    } catch { /* Other responses belong to the enclosing task. */ }
  }
  return undefined;
}

export function offerReasoning(prompt: string, next: ReasoningLevel) {
  const instruction = `当前可申请将思考深度升至「${next.label}」一次。请优先作答。若有具体难点需要更深复核，请在调用工具或修改文件前，仅回复 JSON {"reasoningRequest":{"reason":"说明具体待核对的问题及升档收益"}}，等待编排器决定。`;
  const split = prompt.indexOf('\n');
  return split < 0 ? prompt + '\n' + instruction : prompt.slice(0, split + 1) + instruction + '\n' + prompt.slice(split + 1);
}

export function withReasoning(profile: AgentProfile, request: AgentRunRequest, applied: string | undefined): AgentRunRequest {
  if (applied && profile.cliModelCatalog === 'codebuddy') {
    return { ...request, argv: [...request.argv, '--effort', applied], reasoningEffort: applied };
  }
  if (!applied || profile.cliModelCatalog !== 'opencode' || !request.model) return { ...request, reasoningEffort: applied };
  const argv = [...request.argv];
  const modelFlag = argv.findIndex((arg, index) => index > 0 && (arg === '-m' || arg === '--model'));
  if (/^v?1\./.test(profile.version ?? '')) argv.push('--variant', applied);
  else if (modelFlag >= 0) argv[modelFlag + 1] = request.model.split('#')[0] + '#' + applied;
  else argv.push('-m', request.model + '#' + applied);
  return { ...request, argv, reasoningEffort: applied };
}
