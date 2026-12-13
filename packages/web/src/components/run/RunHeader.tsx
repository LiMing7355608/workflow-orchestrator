import {
  ArrowLeft,
  Boxes,
  CalendarClock,
  FileText,
  Play,
  Square,
} from 'lucide-react';
import { useState } from 'react';
import { useRunRecordsBack } from '../../lib/run-record-return';
import { Link } from 'react-router-dom';
import { cn } from '../../lib/cn';
import { formatRelativeTime } from '../../lib/format';
import { resumeRun, retryFailedNodes, stopRun } from '../../lib/api';
import type { WorkflowRunDetail } from '../../types/workflow';
import { Badge, type BadgeTone } from '../ui/Badge';
import { Button } from '../ui/Button';
import { Progress } from '../ui/Progress';
import { RunStatusBadge } from './RunStatusBadge';
import { StageProgress } from './StageProgress';
import { RunCompanion } from '../layout/WorkspaceCompanion';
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
  companion,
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
  companion?: { monitor: boolean; onOpen: () => void };
  className?: string;
}) {
  const recordsBack = useRunRecordsBack();
  const [pending, setPending] = useState<PendingAction | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);

  // 待人工处理的运行同样允许停止：审批节点在等人，但别的节点可能还在跑。
  // 已完成的运行不给操作按钮——那已经没有「正在跑的东西」可停了。
  const canStop = !run.recoveryIssue && ['draft', 'running', 'waiting_for_boss'].includes(run.status);
  /**
   * 继续的入口有两种来路，别混成一件事：
   * - `paused`：用户按过停止，图上一切就绪，继续就是接着跑
   * - `failed` 且**已经拆出图**：执行阶段卡死（有节点挂了、也没有就绪节点）。
   *   这时候「继续」的实质是「把挂掉的节点重置后重来」，否则点一万次也没有
   *   任何节点会被调度——原来这里只认「没有图」的失败，导致执行受阻的运行
   *   一颗按钮都没有。
   */
  const canResume = !run.recoveryIssue && (run.status === 'paused' || run.status === 'failed');
  const resumeLabel =
    run.status === 'failed'
      ? run.nodes.length > 0
        ? '重试失败节点'
        : '重新拆解'
      : '继续';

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
            text: `已停止，终止了 ${result.cancelledAgents} 个正在执行的 Agent`,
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

    // 执行受阻的运行：光「继续」没用——没有就绪节点可调度，得先把它挂掉的
    // 节点重置回去。没有图的那种失败才是真的重新拆解。
    const result =
      run.status === 'failed' && run.nodes.length > 0
        ? await retryFailedNodes(run.id)
        : await resumeRun(run.id);
    setPending(null);

    if (!result) {
      setNotice({
        tone: 'red',
        text:
          run.status === 'failed' && run.nodes.length > 0
            ? '重试请求没有成功，失败的节点没有被重置'
            : '继续请求没有成功，运行仍是暂停状态',
      });
      return;
    }

    setNotice({
      tone: 'blue',
      text:
        run.status === 'failed' && run.nodes.length > 0
          ? '已重置失败的节点，编排器正在重新推进'
          : '已继续，编排器正在往下推进',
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
          <h1 className="run-header-title" title={run.title}>{run.title}</h1>
          <RunStatusBadge
            status={run.status}
            recoveryHold={Boolean(run.recoveryIssue)}
            hasGraph={run.nodes.length > 0}
            className="shrink-0 whitespace-nowrap"
          />
        </div>

        <div className="run-header-actions">
          {companion && <RunCompanion run={run} {...companion} />}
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
          ) : canResume ? (
            <Button
              size="sm"
              onClick={() => void handleResume()}
              disabled={pending !== null}
              title={
                run.status === 'failed'
                  ? '把失败的节点重置回去，再推进一次'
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
        <div className="run-header-metadata">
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
