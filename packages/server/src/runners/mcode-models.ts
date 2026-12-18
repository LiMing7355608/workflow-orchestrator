import { z } from 'zod';
import type { ClientContext, NewSessionResponse } from '@agentclientprotocol/sdk';
import type { ModelOption } from '../model-providers.js';

// MiniMax publishes this alongside ACP configOptions. Keep opaque IDs intact;
// names, provider defaults and CLI flags are never replacements for a grant.
// https://github.com/MiniMax-AI/minimax-code/tree/main/packages/tui/src/acp
const id = z.string().min(1).max(512);
const roster = z.object({
  models: z.object({
    currentModelId: id,
    availableModels: z.array(z.object({ modelId: id, name: z.string().min(1).max(512) })).min(1).max(4096),
  }),
});
type Config = NewSessionResponse['configOptions'];
export interface McodeCatalog { current: string; entries: ModelOption[] }

export function mcodeSessionModels(raw: unknown): { mcodeModels?: McodeCatalog } {
  const state = roster.safeParse(raw);
  if (!state.success) return {};
  const { currentModelId: current, availableModels } = state.data.models;
  const entries = availableModels.map(({ modelId: id, name }) => ({ id, name }));
  const ids = new Set(entries.map(item => item.id));
  if (!ids.has(current) || ids.size !== entries.length) return {};
  return { mcodeModels: { current, entries } };
}

// Normalize an actual protocol acknowledgement to the read-only form consumed
// by post-effort validation. The synthetic control ID is never sent over ACP.
export function mcodeConfirmedConfig(config: Config, roster: McodeCatalog | undefined): Config {
  if (!roster || config?.some(item => item.category === 'model' || item.id === 'model')) return config;
  return [...(config ?? []), {
    id: 'mcode-confirmed-model', name: 'Model', category: 'model', type: 'select', currentValue: roster.current,
    options: roster.entries.map(({ id: value, name }) => ({ value, name })),
  }];
}

const choice = z.object({ value: id, name: z.string() });
const group = z.object({ group: id, name: z.string(), options: z.array(choice) });
const effort = z.object({
  id, name: z.string(), category: z.literal('thought_level'), type: z.literal('select'),
  currentValue: id, options: z.union([z.array(choice), z.array(group)]),
});
const reply = z.object({ configOptions: z.array(z.unknown()).optional() });

// session/set_model is a MiniMax compatibility extension. Use only when the
// normal ACP model control is absent and the same session published this roster.
export async function selectMcodeModel(agent: ClientContext, sessionId: string, catalog: McodeCatalog, wanted: string, config: Config): Promise<Config> {
  if (!catalog.entries.some(item => item.id === wanted)) {
    throw new Error('MiniMax Code 的当前会话未发布所选的精确模型 ID，请刷新模型目录。');
  }
  if (wanted === catalog.current) return mcodeConfirmedConfig(config, catalog);
  const result = await agent.request('session/set_model', { sessionId, modelId: wanted });
  const confirmed = mcodeSessionModels(result).mcodeModels;
  if (confirmed?.current !== wanted) {
    throw new Error('MiniMax Code 未确认所选的精确模型 ID，未发送任务。');
  }
  // Never carry an effort control over from the PREVIOUS model. Keep only
  // well-formed thought_level controls returned by the current switch.
  const parsed = reply.safeParse(result);
  return mcodeConfirmedConfig(parsed.success ? parsed.data.configOptions?.flatMap(option => {
    const candidate = effort.safeParse(option);
    return candidate.success ? [candidate.data] : [];
  }) : undefined, confirmed);
}
