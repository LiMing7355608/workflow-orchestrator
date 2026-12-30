import {
  AppWindow,
  ArrowLeft,
  Boxes,
  CalendarClock,
  FileText,
  GitCompareArrows,
  LifeBuoy,
  SearchCheck,
  Play,
  Square,
} from 'lucide-react';
import { RunUsage } from './RunUsage';
import { useState } from 'react';
import { useRunRecordsBack } from '../../lib/run-record-return';
import { Link } from 'react-router-dom';
import { cn } from '../../lib/cn';
import { formatRelativeTime } from '../../lib/format';
import { resumeRun, stopRun } from '../../lib/api';
import type { WorkflowRunDetail } from '../../types/workflow';
import { Badge, type BadgeTone } from '../ui/Badge';
import { Button, buttonStyles } from '../ui/Button';
import { Progress } from '../ui/Progress';
import { previousRun } from '../../lib/run-version';
import { RunVersionBadge } from './RunVersionBadge';
import { RunStatusBadge } from './RunStatusBadge';
import { StageProgress } from './StageProgress';
import './run-header.css';

function progressTone(
  status: WorkflowRunDetail['status'],
): 'blue' | 'green' | 'amber' {
  if (status === 'completed') {
    return 'green';
  }
  if (status === 'waiting_for_boss') {
    return 'amber';
  }
  return 'blue';
}

/** 正在进行的那个请求。同时只允许一个，避免「停止」与「继续」互相踩。 */
type PendingAction = 'stop' | 'resume';

interface Notice {
  tone: BadgeTone;
  text: string;
}

export function RunHeader({
  run,
  onRunChanged,
  onInspectFailure,
  allowPreview = false,
  allowCompare = false,
  allowRecovery = false,
  readOnly = false,
  className,
}: {
  run: WorkflowRunDetail;
  /**
   * 操作成功后的刷新钩子。
   *
   * 状态是后端派生出来的，前端不能自己猜下一帧是什么样：点了停止就先把
   * 徽标改成「已暂停」，会在请求失败时留下一个谎。所以一律回读。
   */
  onRunChanged?: () => void;
  onInspectFailure?: (nodeId?: string) => void;
  allowPreview?: boolean;
  allowCompare?: boolean;
  allowRecovery?: boolean;
  readOnly?:boolean;
  className?: string;
}) {
  const recordsBack = useRunRecordsBack();
  const previous = previousRun(run);
  const [pending, setPending] = useState<PendingAction | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);

  // 待人工处理的运行同样允许停止：审批节点在等人，但别的节点可能还在跑。
  // 已完成的运行不给操作按钮——那已经没有「正在跑的东西」可停了。
  const canStop = !readOnly&&!run.recoveryIssue && ['draft', 'running', 'waiting_for_boss'].includes(run.status);
  const needsInspection = !readOnly&&!run.recoveryIssue && run.status === 'failed' && run.nodes.length > 0;
  // Failed implementations open a read-only inspection rather than a bulk rerun.
  const canResume = !readOnly&&!run.recoveryIssue && (run.status === 'paused' || (run.status === 'failed' && !needsInspection));
  const resumeLabel = run.status === 'failed' ? '重新拆解' : '继续';
  const showRecovery = allowRecovery && !run.recoveryIssue && run.nodes.length > 0 &&
    (['failed', 'paused', 'waiting_for_boss'].includes(run.status) ||
      run.nodes.some(node => ['failed', 'retry', 'waiting_approval'].includes(node.status) ||
        (node.interruptedAt && ['ready', 'pending'].includes(node.status))));

  async function handleStop(): Promise<void> {
    if (pending) {
      return;
    }
    setPending('stop');
    setNotice(null);
    const result = await stopRun(run.id);
    setPending(null);

    if (!result) {
      // 请求本身失败：不能说「已停止」。这时后端可能连中止都没收到。
      setNotice({ tone: 'red', text: '停止请求没有成功，运行可能仍在继续' });
      return;
    }

    setNotice(
      result.cancelledAgents > 0
        ? {
            tone: 'amber',
            text: `已暂停新派发，已请求 ${result.cancelledAgents} 个 Agent 退出；以节点记录为准`,
          }
        : { tone: 'amber', text: '已停止，没有正在执行的 Agent 需要终止' },
    );
    onRunChanged?.();
  }

  async function handleResume(): Promise<void> {
    if (pending) {
      return;
    }
    setPending('resume');
    setNotice(null);

    const result = await resumeRun(run.id);
    setPending(null);

    if (!result) {
      setNotice({
        tone: 'red',
        text: run.status === 'failed' ? '重新拆解请求没有成功' : '继续请求没有成功，运行仍是暂停状态',
      });
      return;
    }

    setNotice({
      tone: 'blue',
      text: run.status === 'failed' ? '已请求重新拆解' : '已继续，编排器正在往下推进',
    });
    onRunChanged?.();
  }

  return (
    <div className={cn('run-header bg-surface', className)}>
      <div className="run-header-identity">
        <Link
          {...recordsBack}
          aria-label="返回运行记录"
          title="返回运行记录"
          className="grid size-8 shrink-0 place-items-center rounded-md text-muted transition-colors hover:bg-subtle hover:text-ink"
        >
          <ArrowLeft className="size-4" strokeWidth={1.8} aria-hidden="true" />
        </Link>

        <div className="run-header-name">
          <RunVersionBadge run={run} />
          <h1 className="run-header-title" title={run.title}>{run.title}</h1>
          <RunStatusBadge
            status={run.status}
            conditional={run.conditionalDelivery}
            awaitingFinal={run.supervisorAwaitingConfirmation}
            recoveryHold={Boolean(run.recoveryIssue)}
            hasGraph={run.nodes.length > 0}
            className="shrink-0 whitespace-nowrap"
          />
        </div>

        <div className="run-header-actions">
          {allowPreview && run.status === 'completed' && !run.recoveryIssue && <Link data-run-preview-entry
            to={'/preview?' + new URLSearchParams({ runId: run.id })}
            className={buttonStyles({ size: 'sm' })}>
            <AppWindow className="size-3.5" aria-hidden="true" />运行与预览
          </Link>}
          {showRecovery && <Link data-run-recovery-entry
            to={'/runs/' + encodeURIComponent(run.id) + '/recovery'}
            className={buttonStyles({ variant: 'secondary', size: 'sm' })}
            title="只读核对当前阻塞和影响范围，不会重跑">
            <LifeBuoy className="size-3.5" aria-hidden="true" />恢复工作台
          </Link>}
          {allowCompare && !run.recoveryIssue && run.nodes.length > 0 && <Link
            data-run-compare-entry
            to={'/runs/' + encodeURIComponent(run.id) + '/compare' + (run.iteration?.parentRunId
              ? '?baseline=' + encodeURIComponent(run.iteration.parentRunId) : '')}
            className={buttonStyles({ variant: 'secondary', size: 'sm' })}
            title="只读对比两次运行的任务结果与交付证据">
            <GitCompareArrows className="size-3.5" aria-hidden="true" />运行对比
          </Link>}
          {canStop ? (
            <Button
              variant="secondary"
              size="sm"
              className="hover:border-danger/25 hover:bg-danger-soft text-danger"
              onClick={() => void handleStop()}
              disabled={pending !== null}
              title="终止正在执行的 Agent 并停止本轮推进"
            >
              <Square className="size-3" strokeWidth={2} aria-hidden="true" />
              {pending === 'stop' ? '停止中…' : '停止'}
            </Button>
          ) : needsInspection && onInspectFailure ? (
            <Button size="sm" title="先查看失败节点和已有产物，再决定是否重跑"
              onClick={() => onInspectFailure(run.nodes.find(node => node.status === 'failed')?.id)}>
              <SearchCheck className="size-3.5" aria-hidden="true" />核对失败节点
            </Button>
          ) : canResume ? (
            <Button
              size="sm"
              onClick={() => void handleResume()}
              disabled={pending !== null}
              title={
                run.status === 'failed'
                  ? '重新生成任务图'
                  : '从中断处继续推进'
              }
            >
              <Play className="size-3" strokeWidth={2} aria-hidden="true" />
              {pending === 'resume' ? '处理中…' : resumeLabel}
            </Button>
          ) : null}
        </div>
      </div>

      <div className="run-header-context">
        <StageProgress compact stage={run.stage} status={run.status} className="run-header-stages" />
        <div className="run-header-progress">
          <Progress
            value={run.progress}
            tone={progressTone(run.status)}
            label="整体运行进度"
            className="h-1 w-14"
          />
          <span className="min-w-[3ch] text-right tabular-nums">{run.progress}%</span>
        </div>
        {previous && <Link className="inline-flex max-w-full shrink-0 items-center gap-1 rounded-md border border-line px-1.5 text-accent hover:bg-subtle" title={previous.version + ' · ' + (previous.title || previous.id)} to={'/runs/' + encodeURIComponent(previous.id)}>
          <CalendarClock className="size-3" aria-hidden="true" /><span className="min-w-0 whitespace-normal [overflow-wrap:anywhere]">承接 {previous.version} · {previous.title || previous.id}</span>
        </Link>}
        <div className="run-header-metadata">
          <RunUsage key={run.id} id={run.id} updated={run.updatedAt} nodes={run.nodes} onNode={onInspectFailure}/>
          <span className="inline-flex items-center gap-1" title="本次运行采用的需求文档版本">
            <FileText className="size-3" strokeWidth={1.8} aria-hidden="true" />
            需求版本 {run.specVersion || '未记录'}
          </span>
          <span className="inline-flex items-center gap-1">
            <Boxes className="size-3" strokeWidth={1.8} aria-hidden="true" />
            {run.nodeCount} 节点
          </span>
          <span className="inline-flex items-center gap-1">
            <CalendarClock className="size-3" strokeWidth={1.8} aria-hidden="true" />
            {formatRelativeTime(run.updatedAt)}
          </span>
        </div>
      </div>

      {notice ? (
        <div className="run-header-notice" role="status">
          <Badge tone={notice.tone} dot>{notice.text}</Badge>
        </div>
      ) : null}
    </div>
  );
}
