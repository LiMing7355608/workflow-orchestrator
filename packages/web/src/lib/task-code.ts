import type { WorkflowRunDetail } from '../types/workflow';

type Target = { runId: string; nodeId: string; section: 'overview' | 'delivery' };
const pattern = /^WO1:([A-Za-z0-9_-]{1,96}):([\p{L}\p{N}_-][\p{L}\p{N}_.-]{0,127}):(overview|delivery)$/u;

export function parseTaskCode(value: string): Target | null {
  const match = pattern.exec(value.trim());
  if (!match) return null;
  return { runId: match[1]!, nodeId: match[2]!, section: match[3] === 'delivery' ? 'delivery' : 'overview' };
}

export function taskCode(runId: string, nodeId: string, section: Target['section']) {
  const code = 'WO1:' + runId + ':' + nodeId + ':' + section;
  return pattern.test(code) ? code : null;
}

export function verifiedTaskRoute(target: Target, detail: WorkflowRunDetail | null) {
  if (!taskCode(target.runId, target.nodeId, target.section) || detail?.id !== target.runId ||
      detail.nodes.filter(node => node.id === target.nodeId).length !== 1) return null;
  return '/runs/' + target.runId + '?' + new URLSearchParams({
    view: 'graph', node: target.nodeId, section: target.section,
  });
}
