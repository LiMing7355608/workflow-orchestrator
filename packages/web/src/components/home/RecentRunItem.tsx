import { ChevronRight } from 'lucide-react';
import { Link } from 'react-router-dom';
import { runRecordHref } from '../../lib/failure-location';
import { formatRelativeTime } from '../../lib/format';
import type { WorkflowRunSummary } from '../../types/workflow';
import { Progress } from '../ui/Progress';
import { RunVersionBadge } from '../run/RunVersionBadge';
import { runDisplayTitle } from '../../lib/run-version';
import { RunStatusBadge } from '../run/RunStatusBadge';

const progressTones = {
  running: 'blue', waiting_for_boss: 'amber', completed: 'green',
  failed: 'red', paused: 'neutral', draft: 'neutral',
} as const satisfies Record<WorkflowRunSummary['status'], string>;

export function RecentRunItem({ run, demo = false }: { run: WorkflowRunSummary; demo?: boolean }) {
  return (
    <Link
      to={runRecordHref(run, demo)}
      data-recent-run={run.id}
    >
      <div className="flex min-w-0 flex-1 items-center gap-1.5">
        <RunVersionBadge run={run} />
        <p className="truncate font-medium text-ink" title={runDisplayTitle(run)}>
          {run.title}
        </p>
      </div>

      <RunStatusBadge conditional={run.conditionalDelivery} status={run.status} hasGraph={run.nodeCount > 0} recoveryHold={Boolean(run.recoveryIssue)} />

      <div className="workbench-progress">
        <Progress
          value={run.progress}
          tone={run.recoveryIssue ? 'amber' : progressTones[run.status]}
          label={`${run.title} 进度`}
          className="flex-1"
        />
        <span className="tabular-nums">
          {run.progress}%
        </span>
      </div>

      <time dateTime={run.updatedAt} title={new Date(run.updatedAt).toLocaleString('zh-CN')}>
        {formatRelativeTime(run.updatedAt)}
      </time>

      <ChevronRight aria-hidden="true"
        className="size-4 text-passive"
        strokeWidth={1.8}
      />
    </Link>
  );
}
