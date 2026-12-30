import { Loader2 } from 'lucide-react';
import { eventToolLabel } from '../../lib/tool-evidence';
import type { WorkflowEvent, WorkflowRunDetail } from '../../types/workflow';

export type OrchestratorActivityPhase =
  | 'tool_started'
  | 'tool_completed'
  | 'tool_failed'
  | 'status'
  | 'waiting';

export interface OrchestratorActivityView {
  phase: OrchestratorActivityPhase;
  text: string;
}

type ActivityRun = Pick<WorkflowRunDetail, 'status' | 'nodes' | 'conversation' | 'events'>;

/**
 * 当前这一幕规划/改图里最近一条公开的顶层工具或状态事件。
 *
 * 只看没有 nodeId 的顶层事件：节点自己的执行输出属于节点面板，不能串进
 * PM 的活动条。顶层 stage/system 等边界事件出现后，之前那一轮输出就不再
 * 代表「正在发生的事」，所以从后往前扫到边界就停。
 * 普通正文、结果、用量、会话与 thinking 都不改变工具/状态相位。
 */
export function latestActivityEvent(events: readonly WorkflowEvent[]): WorkflowEvent | undefined {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]!;
    if (event.nodeId) continue;
    if (event.type === 'agent') {
      if (event.kind === 'tool' || event.kind === 'status') return event;
      // agent 输出里的正文/摘要/结果/错误/用量/会话/思考都不算运行相位。
      continue;
    }
    return undefined;
  }
  return undefined;
}

/** 工具名只取经过白名单校验的安全字段，绝不使用 event.message 或原始参数。 */
export function activityViewForEvent(event?: WorkflowEvent): OrchestratorActivityView {
  if (event?.kind === 'tool') {
    const name = eventToolLabel(event);
    if (event.toolPhase === 'tool_completed') {
      return { phase: 'tool_completed', text: '工具已完成：' + name };
    }
    if (event.toolPhase === 'tool_failed') {
      return { phase: 'tool_failed', text: '工具失败：' + name };
    }
    return { phase: 'tool_started', text: '正在调用工具：' + name };
  }
  if (event?.kind === 'status') {
    const text = event.message.trim();
    if (text) return { phase: 'status', text };
  }
  return { phase: 'waiting', text: 'Agent 正在处理，等待公开输出…' };
}

/**
 * 面板是否处于「后台还在拆解/改图」的活跃期。
 *
 * 不用固定超时假装活跃：请求挂起、无图 draft、或者最后一条会话还是用户
 * 发出的指令（后端尚未落回复/改图结论）才算。拿不到信号时宁可保留提示，
 * 由真正的终态（草案就绪、失败、暂停、改图结论）把它收起。
 */
export function resolveOrchestratorActivity(
  run: ActivityRun,
  pending: boolean,
): OrchestratorActivityView | null {
  if (run.status === 'paused' || run.status === 'completed') return null;
  const planning = run.nodes.length === 0 && run.status === 'draft';
  let last=run.conversation.at(-1);
  for(let i=run.conversation.length-2;last?.id.startsWith('notice-flow-')&&i>=0;i--)last=run.conversation[i];
  const awaitingReply = last?.role === 'user' && last.id !== 'conv-goal';
  if (!pending && !planning && !awaitingReply) return null;
  return activityViewForEvent(latestActivityEvent(run.events));
}

/** 常驻在 PM 面板顶部的实时活动条；空闲时完全不占位。 */
export function OrchestratorActivityBar({ run, pending }: { run: ActivityRun; pending: boolean }) {
  const activity = resolveOrchestratorActivity(run, pending);
  if (!activity) return null;
  return (
    <div
      role="status"
      aria-live="polite"
      data-orchestrator-activity={activity.phase}
      className="flex shrink-0 items-center gap-2 border-b border-line bg-accent-soft/40 px-3 py-2 text-xs text-ink sm:px-5"
    >
      <Loader2
        aria-hidden="true"
        className="size-3.5 shrink-0 animate-spin text-accent motion-reduce:animate-none"
        strokeWidth={2}
      />
      <span aria-hidden="true" className="size-1.5 shrink-0 animate-pulse rounded-full bg-accent motion-reduce:animate-none" />
      <span className="min-w-0 flex-1 truncate" title={activity.text}>{activity.text}</span>
    </div>
  );
}
