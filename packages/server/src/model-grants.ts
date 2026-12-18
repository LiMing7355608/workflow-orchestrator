import {
  findAgent, grantedModel, type AgentProfile, type AgentRunRequest, type ModelGrant,
  type ModelGrants, type RunFacts, type RunRole,
} from '@orchestrator/core';
import { z } from 'zod';
import { reasoningIdSchema, type ResolveReasoning } from './reasoning.js';
import { modelIdSchema, supportsModel } from './text-turn.js';

const entries = z.array(z.object({
  agentId: z.string().trim().min(1).max(120),
  model: modelIdSchema,
  reasoning: reasoningIdSchema.optional(),
}).strict()).min(1).max(8);
export const modelGrantsSchema = z.object({ implement: entries, review: entries }).strict();

function hasDirectory(agent: AgentProfile) {
  return Boolean(agent.cliModelCatalog || agent.transport === 'acp' || agent.transport === 'pi-rpc' ||
    agent.transport === 'codex-app-server' || agent.transport === 'claude-sdk');
}

/** SDK and ACP identifiers can be composite JSON values. Shell-facing IDs cannot contain flags or OpenCode's #variant. */
export function validGrantId(agent: AgentProfile, model: string) {
  return !model.startsWith('-') && ((agent.transport ?? 'cli') !== 'cli' ||
    /^[a-zA-Z0-9][a-zA-Z0-9._:/@+-]{0,240}$/.test(model));
}

export function grantError(agent: AgentProfile | undefined, grant: ModelGrant,
  capability: Awaited<ReturnType<ResolveReasoning>>, requireDirectory: boolean) {
  if (!agent?.enabled || agent.availability === 'missing' || !supportsModel(agent) || agent.transport === 'http-model' ||
      agent.id !== grant.agentId || !validGrantId(agent, grant.model)) return '客户端不可用或不支持该模型标识。';
  if ((capability || (requireDirectory && hasDirectory(agent))) && capability?.id !== grant.model)
    return '无法在客户端模型目录中确认精确 ID，请刷新后重新选择。';
  if (grant.reasoning && (!capability?.reasoning?.levels.some(option => option.id === grant.reasoning) ||
      (agent.transport === 'claude-sdk' && !['low','medium','high','xhigh','max'].includes(grant.reasoning))))
    return capability?.reasoning?.levels.length
      ? '客户端当前目录没有指定档位「' + grant.reasoning + '」，不会自动换档。'
      : '客户端已确认模型 ID，但没有发布该模型的思考档位；不会沿用旧值或自动换档。';
  return undefined;
}

export async function validateGrants(grants: ModelGrants, catalog: AgentProfile[], root: string,
  resolve: ResolveReasoning, real: boolean) {
  for (const role of ['implement','review'] as const) {
    const seen = new Set<string>();
    for (const [index, entry] of grants[role].entries()) {
      const prefix = (role === 'implement' ? '实现 I' : '审查 R') + (index + 1) + '：';
      const agent = findAgent(entry.agentId, catalog);
      if (!agent?.enabled || agent.availability === 'missing' || agent.transport === 'http-model' ||
          !validGrantId(agent, entry.model) || !supportsModel(agent)) return prefix + '请选择可指定模型的已启用本地客户端。';
      if (role === 'implement' && !agent.capabilities.tools) return prefix + '实现必须支持工程工具。';
      const key = JSON.stringify([entry.agentId, entry.model, entry.reasoning]);
      if (seen.has(key)) return prefix + '同一角色内不能重复授权相同客户端、模型和档位。';
      seen.add(key);
      // Real clients may launch a catalog process, so probe serially and use the host's bounded cache.
      const option = real && hasDirectory(agent) ? await resolve(agent, entry.model, root) : undefined;
      const error = grantError(agent, entry, option, real);
      if (error) return prefix + error;
    }
  }
}

export function findReviewGrant(grants: ModelGrants, input: {agentId: string; model?: string; modelSlot?: string}) {
  const grant = input.modelSlot
    ? grantedModel(grants, { ...input, type: 'review' })
    : grants.review.find(item => item.agentId === input.agentId && (!input.model || item.model === input.model));
  return grant && (!input.model || input.model === grant.model) ? grant : undefined;
}

/** Select solely from the pinned run. Neither generated model names nor current user preferences are consulted. */
export function resolveWorkerGrant(run: RunFacts, request: AgentRunRequest, role: string, scope?: RunRole) {
  const grants = run.modelGrants;
  if (!grants) return undefined;
  const node = run.nodes[request.dialogueNodeId ?? request.nodeId];
  if (request.dialogueNodeId || role === 'implement' || role === 'review') {
    return node ? grantedModel(grants, node) : undefined;
  }
  if (role === 'check') return findReviewGrant(grants, {
    agentId: request.agentId, model: request.model, modelSlot: request.reviewModelSlot ?? 'R1',
  });
  if (scope === 'engineering') return grants.implement[0];
  if (scope === 'review') return grants.review[0];
  return undefined;
}
