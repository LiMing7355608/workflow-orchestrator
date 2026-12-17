import type { ModelGrants, NodeFacts } from './types.js';

export function modelSlotKey(role: keyof ModelGrants, index: number): string {
  return (role === 'implement' ? 'I' : 'R') + (index + 1);
}

/** Accept a key only with its exact role and agent. No default, case folding or alias lookup. */
export function grantedModel(grants: ModelGrants | undefined, node: Pick<NodeFacts, 'type' | 'agentId' | 'modelSlot'>) {
  const { type, agentId, modelSlot } = node;
  if (!grants || !modelSlot || (type !== 'implement' && type !== 'review')) return undefined;
  return grants[type].find((entry, i) => entry.agentId === agentId && modelSlotKey(type, i) === modelSlot);
}

export function modelGrantPrompt(grants: ModelGrants) {
  const rows = (['implement', 'review'] as const).flatMap(type => grants[type].map((entry, i) => ({
    type, modelSlot: modelSlotKey(type, i), ...entry,
  })));
  return [
    '## 此次运行的模型许可（优先于一般 Agent 目录与示例）',
    '按各任务的技术难度与上下文独立选择。每个 implement 和 review 节点必须同时给出下表同一行的 agentId 和 modelSlot。',
    '实现仅可用 I，审查仅可用 R。不能另填模型、参数、档位；无指定档位即沿用客户端默认。其他节点不填 modelSlot。',
    JSON.stringify(rows),
  ].join('\n');
}
