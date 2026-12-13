import { ChevronRight } from 'lucide-react';
import { Link } from 'react-router-dom';
import { runRecordHref } from '../../lib/failure-location';
import { formatRelativeTime } from '../../lib/format';
import type { WorkflowRunSummary } from '../../types/workflow';
import { Progress } from '../ui/Progress';
import { RunStatusBadge } from '../run/RunStatusBadge';

function progressTone(
  status: WorkflowRunSummary['status'],
): 'blue' | 'green' | 'amber' {
  if (status === 'completed') {
    return 'green';
  }
  if (status === 'waiting_for_boss') {
    return 'amber';
  }
  return 'blue';
}

export function RecentRunItem({ run, demo = false }: { run: WorkflowRunSummary; demo?: boolean }) {
  return (
    <Link
      to={runRecordHref(run, demo)}
      data-recent-run={run.id}
    >
      <div className="min-w-0 flex-1">
        <p className="truncate font-medium text-ink" title={run.title}>
          {run.title}
        </p>
      </div>

      <RunStatusBadge status={run.status} hasGraph={run.nodeCount > 0} recoveryHold={Boolean(run.recoveryIssue)} />

      <div className="workbench-progress">
        <Progress
          value={run.progress}
          tone={progressTone(run.status)}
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
        className="h-4 w-4 text-passive transition-colors group-hover:text-ink"
        strokeWidth={1.8}
      />
    </Link>
  );
}
