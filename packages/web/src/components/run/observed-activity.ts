import type { WorkflowNode, WorkflowEvent } from '../../types/workflow';

// Only the orchestrator's status channel reports liveness; provider prose is not a heartbeat.
export function observedActivity(node: WorkflowNode, events: WorkflowEvent[]) {
  if (node.status !== 'running') return 'inactive';
  let latest = '';
  let mode: 'active' | 'quiet' | 'waiting' = 'active';
  for (const e of events) {
    if (e.nodeId !== node.id || e.at < (node.startedAt ?? '') || e.at < latest) continue;
    const next = e.kind === 'status' ? (
      e.processPhase === 'cli_quiet' ? 'quiet' :
      e.processPhase === 'cli_waiting_result' ? 'waiting' :
      e.processPhase === 'cli_started' || e.processPhase === 'cli_active' ? 'active' :
      // Legacy saved events only. Current runners send a trusted phase enum.
      e.message.startsWith('CLI 进程仍在运行') ? 'quiet' :
      e.message.startsWith('CLI 已有输出') ? 'waiting' :
      /^CLI (?:已恢复输出|子进程已启动)/.test(e.message) ? 'active' : undefined
    ) : ['text','tool','summary','session'].includes(e.kind ?? '') ? 'active' : undefined;
    if (next) { latest = e.at; mode = next; }
  }
  return mode;
}
