import { Activity, CircleCheck, CirclePause, FilePenLine, Hand, OctagonAlert } from 'lucide-react';
import { cn } from '../../lib/cn';
import type { WorkflowRunSummary } from '../../types/workflow';
import { StatCard } from './StatCard';

const states = [
  ['running', '运行中', Activity],
  ['waiting_for_boss', '待确认', Hand],
  ['failed', '失败', OctagonAlert],
  ['completed', '已完成', CircleCheck],
  ['paused', '已暂停', CirclePause],
  ['draft', '草稿', FilePenLine],
] as const;

export function RunOverview({ runs, className, path = url => url }: {
  runs: WorkflowRunSummary[];
  className?: string;
  path?: (url: string) => string;
}) {
  return (
    <section className={cn('workbench-panel workbench-summary', className)} aria-label="运行概览">
      <h2 className="sr-only">运行概览，共 {runs.length} 次运行</h2>
      <div className="entry-stat-grid">
        {states.map(([key, label, icon]) => (
          <StatCard key={key} status={key} label={label} icon={icon} total={runs.length}
            value={runs.filter(run => run.status === key).length} to={path('/runs?status=' + key)} />
        ))}
      </div>
    </section>
  );
}
