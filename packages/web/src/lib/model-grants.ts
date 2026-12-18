import type { AgentProfile, ModelGrant, ModelGrants } from '../types/agent';
import { canSelectModel } from '../components/agents/AgentModelField';

export type GrantRole = keyof ModelGrants;
export const grantLimit = 8;
export const grantRoles = ['implement', 'review'] as const;
export const grantLabels = { implement: '实现', review: '审查' };

export function grantSlot(role: GrantRole, index: number) {
  return (role === 'implement' ? 'I' : 'R') + (index + 1);
}

export function grantAgents(agents: AgentProfile[], role: GrantRole) {
  return agents.filter(agent => agent.enabled && agent.availability !== 'missing' &&
    agent.transport !== 'http-model' && canSelectModel(agent) &&
    (role === 'review' || agent.capabilities.tools));
}

export function hasGrantDirectory(agent: AgentProfile) {
  return Boolean(agent.cliModelCatalog) || agent.transport === 'acp' || agent.transport === 'pi-rpc' ||
    agent.transport === 'codex-app-server' || agent.transport === 'claude-sdk';
}

export function grantKey(grant: ModelGrant) {
  return JSON.stringify([grant.agentId, grant.model, grant.reasoning ?? '']);
}

export function grantIssue(agent: AgentProfile | undefined, candidate: ModelGrant, existing: ModelGrant[]) {
  if (!agent || agent.id !== candidate.agentId) return '请先选择可用的 CLI。';
  if (existing.length >= grantLimit) return '该角色最多可授权 8 组，请先移除一组。';
  if (!candidate.model || candidate.model.trim() !== candidate.model || candidate.model.length > 512 ||
    /[\u0000-\u001f\u007f]/.test(candidate.model)) return '请指定模型 ID。';
  if (candidate.model.startsWith('-') || ((agent.transport ?? 'cli') === 'cli' &&
      !/^[a-zA-Z0-9][a-zA-Z0-9._:/@+-]{0,240}$/.test(candidate.model)))
    return '请填写客户端支持的模型 ID，不要包含空格或命令行选项。';
  if (!hasGrantDirectory(agent) && candidate.reasoning) return '该客户端不支持指定档位。';
  if (existing.some(entry => grantKey(entry) === grantKey(candidate))) return '这组模型和档位已经在库中。';
  return '';
}

export function grantReadiness(grants: ModelGrants, agents: AgentProfile[]) {
  for (const role of grantRoles) {
    const choices = grantAgents(agents, role);
    const list = grants[role];
    if (!list.length) return '请为' + grantLabels[role] + '加入至少一组 CLI 和模型。';
    for (const [index, grant] of list.entries()) {
      const issue = grantIssue(choices.find(agent => agent.id === grant.agentId), grant, list.slice(0, index));
      if (issue) return grantLabels[role] + ' ' + grantSlot(role, index) + '：' + issue;
    }
  }
  return '';
}

export interface GrantTask { id: string; title: string; type: string; agentId?: string; modelSlot?: string; meetingRoleId?: string }
export function assignedGrant(grants: ModelGrants, node: GrantTask) {
  const role = node.type;
  if ((role !== 'implement' && role !== 'review') || !node.modelSlot) return undefined;
  const candidate = grants[role].find((_, index) => grantSlot(role, index) === node.modelSlot);
  return candidate && candidate.agentId === node.agentId ? candidate : undefined;
}

export function grantMismatch(grants: ModelGrants | undefined, nodes: GrantTask[]) {
  return Boolean(grants && nodes.some(node =>
    (node.type === 'implement' || node.type === 'review') && !assignedGrant(grants, node)));
}
