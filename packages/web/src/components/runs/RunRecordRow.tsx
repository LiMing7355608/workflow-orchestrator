import { Boxes, ChevronRight, Clock, Trash2 } from 'lucide-react';
import { Link } from 'react-router-dom';
import { plainClick } from '../../lib/run-record-return';
import { runRecordHref } from '../../lib/failure-location';
import { formatRelativeTime } from '../../lib/format';
import type { RunStage, WorkflowRunSummary } from '../../types/workflow';
import { Progress } from '../ui/Progress';
import { runVersion, runDisplayTitle } from '../../lib/run-version';
import { RunVersionBadge } from '../run/RunVersionBadge';
import { RunStatusBadge } from '../run/RunStatusBadge';

const stageLabels: Record<RunStage, string> = {
  spec: '设计规格',
  decompose: '任务分解',
  orchestrate: '编排生成',
  execute: '执行监控',
};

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

export function RunRecordRow({ recordEntry, onOpen, run, onDelete, deleting, demo = false }: {
  recordEntry?: string;
  onOpen?: (top: number) => void;
  run: WorkflowRunSummary;
  onDelete?: () => void;
  deleting?: boolean;
  demo?: boolean;
}) {
  return (
    <div className="relative">
    <Link
      data-run-record={run.id}
      state={recordEntry ? { recordEntry } : undefined}
      onClick={event => {
        if (plainClick(event)) onOpen?.(event.currentTarget.getBoundingClientRect().top);
      }}
      to={runRecordHref(run, demo)}
      aria-label={run.status === 'failed' && !demo ? runDisplayTitle(run) + ' · 查看失败原因与证据' : undefined}
      className="record-columns group focus:bg-subtle/70 focus:ring-1 focus:ring-inset focus:ring-accent/40 py-3.5 transition-colors duration-150 hover:bg-subtle/50"
    >
      <div className="flex min-w-0 items-center gap-1.5">
        <RunVersionBadge run={run} />
        <p className="truncate text-[13px] font-medium text-ink" title={runDisplayTitle(run) + (runVersion(run) ? ' · ' + run.id : '')}>
          {run.title}
        </p>
      </div>

      <RunStatusBadge conditional={run.conditionalDelivery} status={run.status} className="justify-self-start whitespace-nowrap" hasGraph={run.nodeCount > 0} recoveryHold={Boolean(run.recoveryIssue)} />

      <div className="record-stage">
        <span className="inline-flex items-center rounded-md border border-line bg-subtle/60 px-2 py-0.5 text-[10px] text-muted">
          {stageLabels[run.stage]}
        </span>
      </div>

      <div className="record-progress">
        <div className="flex items-center gap-2">
          <Progress
            value={run.progress}
            tone={progressTone(run.status)}
            label={`${run.title} 运行进度`}
            className="flex-1"
          />
          <span className="min-w-8 text-right text-[10px] tabular-nums text-passive">
            {run.progress}%
          </span>
        </div>
      </div>

      <div className="flex items-center gap-1.5 text-[11px] text-muted record-nodes">
        <Boxes className="h-3.5 w-3.5 text-passive" strokeWidth={1.8} />
        <span className="tabular-nums">{run.nodeCount}</span>
      </div>

      <div className="flex items-center gap-1.5 text-[11px] text-passive record-date">
        <Clock className="h-3.5 w-3.5" strokeWidth={1.8} />
        <span className="truncate">{formatRelativeTime(run.updatedAt)}</span>
      </div>

      <ChevronRight
        className="h-4 w-4 text-passive transition-colors group-hover:text-ink"
        strokeWidth={1.8}
      />
    </Link>
    {onDelete && (
      <button
        type="button"
        className="run-record-delete absolute inset-y-0 right-3 my-auto inline-grid size-8 place-items-center rounded-lg text-muted transition-colors disabled:opacity-50"
        aria-label={'删除运行 ' + runDisplayTitle(run)}
        title={run.status === 'running' ? '先停止运行再删除' : '删除记录和产物'}
        disabled={deleting || run.status === 'running'}
        onClick={onDelete}
      >
        <Trash2 className="h-4 w-4" strokeWidth={1.8} />
      </button>
    )}
    </div>
  );
}
