import { ArrowUpRight, ClipboardCheck, Files, GitBranch, PackageCheck } from 'lucide-react';
import type { WorkflowRunDetail } from '../../types/workflow';
import { summarizeMonitorFlow } from './monitor-data';
import { buildRunPhases } from './run-phases';

const icons = [GitBranch, Files, ClipboardCheck, PackageCheck] as const;

export function MonitorPhases({ run, onPlan, onNode, onEvents }: {
  run: WorkflowRunDetail; onPlan: () => void; onNode: (id: string) => void; onEvents: () => void;
}) {
  const phases = buildRunPhases(run);
  const { blocked, blockedReason, blockedDependants } = summarizeMonitorFlow(run);
  return <section aria-label="运行进展" className="monitor-phases">
    <div className="monitor-phases-grid">
      {phases.map((phase, index) => {
        const Icon = icons[index]!;
        return <button type="button" className="monitor-phase" data-state={phase.state} key={phase.id}
          onClick={phase.nodeId ? () => onNode(phase.nodeId!) : phase.id === 'plan' ? onPlan : onEvents}>
          <div className="monitor-phase-heading">
            <Icon aria-hidden="true" /><span>{phase.label}</span><ArrowUpRight className="monitor-phase-link" aria-hidden="true" />
          </div>
          <strong>{phase.status}</strong>
          <small>{phase.detail}</small>
        </button>;
      })}
    </div>
    {blocked && <button type="button" className="monitor-phase-gate" onClick={() => onNode(blocked.id)}>
      <span className="monitor-phase-gate-mark" aria-hidden="true" />
      <span><strong>{blocked.title}</strong> · {blockedReason}{blockedDependants > 0 ? ' · ' + blockedDependants + ' 个直接下游等待' : ''}</span>
      <ArrowUpRight aria-hidden="true" />
    </button>}
  </section>;
}
