import { modelLabel } from '../components/agents/AgentModelField';
import type { ModelGrants } from '../types/agent';
import type { ReasoningReceipt } from '../types/operations';
import type { WorkflowNode } from '../types/workflow';
import { assignedGrant, type GrantTask } from './model-grants';

export interface ModelIdentity {
  model?: string;
  reasoning?: ReasoningReceipt;
}

const levels = new Map(Object.entries({
  minimal: '极低', low: '低', medium: '中', high: '高', xhigh: '超高', max: '最高',
  off: '关闭', none: '关闭', on: '开启',
}));

export function nodeModel(node: GrantTask & Pick<WorkflowNode, 'dispatch' | 'executionModel'>, grants?: ModelGrants): ModelIdentity {
  if (!node.agentId || (node.type !== 'implement' && node.type !== 'review')) return {};
  const grant = grants && assignedGrant(grants, node);
  const requested = node.dispatch?.agentId === node.agentId ? node.dispatch.requestedModel : undefined;
  const model = node.executionModel?.model ?? requested ?? grant?.model;
  if (node.executionModel?.reasoning || !grant || model !== grant.model)
    return { model, reasoning: node.executionModel?.reasoning };
  const level = grant.reasoning;
  return { model, reasoning: level ? { mode: 'fixed', level, label: levels.get(level) ?? level }
    : { mode: 'default', label: '客户端默认' } };
}

export function modelSummary({ model, reasoning }: ModelIdentity) {
  if (!model && !reasoning) return '';
  return (model ? modelLabel(model) : '模型未记录') + ' · 思考 ' + (reasoning?.label ?? '未记录');
}
