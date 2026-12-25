import {
  AlertTriangle,
  Brain,
  CornerDownRight,
  Info,
  Play,
  Sparkles,
} from 'lucide-react';
import { useState } from 'react';
import { compactOutput } from '../../lib/agent-output';
import { cn } from '../../lib/cn';
import { formatClock } from '../../lib/format';
import type { ConversationEntry } from '../../types/workflow';
import { AgentReply } from './AgentReply';
import { ChatTurn } from './ChatTurn';
import { ToolEventRow } from './ToolEventRow';

/**
 * 会话气泡的唯一实现：编排器面板与节点面板共用这一份。
 *
 * 为什么要抽出来而不是各写一套：这两处说的是同一种东西（有人说话、有人记账），
 * 视觉语言必须一模一样——人右对齐带气泡、执行者左对齐无气泡、系统行 muted
 * 小字带色调、打断消息带竖条与标签。各写一套的必然结局是「编排器面板里的
 * 打断标记是橙色竖条，节点面板里是灰色小字」，而读者会以为那代表两类不同的事。
 *
 * 参数化只留两处差异，因为它们在两个面板里确实叫法不同：
 * - `interruptLabel`：编排器面板说「打断拆解」，节点面板说「打断执行」。
 * - `outputsLabel`：编排器面板叫「拆解过程」，节点面板叫「本轮输出」。
 */

export interface ConversationEntryItemProps {
  entry: ConversationEntry;
  /** 打断标签的措辞，见文件头 */
  interruptLabel: string;
  /** 系统行里那段执行输出的名字，见文件头 */
  outputsLabel: string;
}

/** 一条会话：按角色分三种画法。 */
export function ConversationEntryItem({
  entry,
  interruptLabel,
  outputsLabel,
}: ConversationEntryItemProps) {
  if (entry.role === 'user') {
    return <HumanEntry entry={entry} interruptLabel={interruptLabel} />;
  }
  if (entry.role === 'orchestrator' || entry.role === 'agent') {
    // 启动回执是宿主确认过的动作，不是模型自述：单独标出来，读者一眼能看见
    // 「这一轮真的开始跑了哪个任务」。
    const dispatch = entry.supervisorAction?.kind === 'dispatch_node' ? entry.supervisorAction : undefined;
    return <ChatTurn kind={entry.role} label={entry.role === 'orchestrator' ? 'PM 编排器' : '任务执行者'} at={entry.at}>
      {dispatch && <span className="mb-1 flex items-center gap-1 text-xs font-medium text-accent" data-dispatch-node={dispatch.nodeId}>
        <Play className="size-3.5 shrink-0" aria-hidden="true" />已派发节点 · {dispatch.nodeId}
      </span>}
      <AgentReply text={entry.text} />
    </ChatTurn>;
  }
  return <SystemEntry entry={entry} outputsLabel={outputsLabel} />;
}

/** 人说的话：右对齐、独立底色气泡。 */
function HumanEntry({
  entry,
  interruptLabel,
}: {
  entry: ConversationEntry;
  interruptLabel: string;
}) {
  return (
    <ChatTurn kind="user" label="你" at={entry.at} interrupted={entry.interrupt}>
      {entry.interrupt && <span className="mb-1 flex items-center gap-1 text-xs font-medium text-warning">
        <CornerDownRight aria-hidden="true" className="size-3.5" />
        {interruptLabel}
      </span>}
      {entry.feedbackNodeId && <p className="mb-1 text-xs font-medium" data-feedback-node={entry.feedbackNodeId}>反馈给编排器 · {entry.feedbackNodeId}</p>}
      <p className="whitespace-pre-wrap">{entry.text}</p>
    </ChatTurn>
  );
}

/**
 * 系统行：阶段变化、改图结果、失败、打断、重置。
 *
 * 它不居中而是左对齐、与发言同一条轴：这些行是行为的注脚，居中会让人以为
 * 它们是「另一列信息」，读的时候要跳着看。
 */
function SystemEntry({
  entry,
  outputsLabel,
}: {
  entry: ConversationEntry;
  outputsLabel: string;
}) {
  const tone = entry.tone ?? 'info';
  const [expanded, setExpanded] = useState(false);
  const outputs = compactOutput((entry.outputs ?? []).filter(e=>!e.kind || ['text','result','summary','status','tool','error','usage'].includes(e.kind)), 'text');
  const hasOutputs = outputs.length > 0;

  return (
    <div className="flex items-start gap-2 pl-1">
      <span aria-hidden="true" className="mt-[3px] shrink-0">
        {tone === 'warning' ? (
          <AlertTriangle className="h-3 w-3 text-warning" strokeWidth={1.8} />
        ) : tone === 'success' ? (
          <Sparkles className="h-3 w-3 text-success" strokeWidth={1.8} />
        ) : (
          <Info className="h-3 w-3 text-passive" strokeWidth={1.8} />
        )}
      </span>
      <div className="min-w-0 flex-1">
        <p
          className={cn(
            'min-w-0 whitespace-pre-wrap break-words text-[11px] leading-5',
            tone === 'warning'
              ? 'text-warning'
              : tone === 'success'
                ? 'text-success'
                : 'text-muted',
          )}
        >
          {entry.text}
        </p>
        {/*
          过程输出默认收起：它可能有几十步，展开就把整段对话冲散了。
          但必须能展开——「它是怎么想出来的」是判断该不该接受它的依据。
        */}
        {hasOutputs ? (
          <button
            type="button"
            aria-expanded={expanded}
            onClick={() => setExpanded((value) => !value)}
            className="mt-0.5 min-h-6 text-xs text-accent hover:underline focus-visible:underline"
          >
            {expanded ? `收起${outputsLabel}` : `展开${outputsLabel}（${outputs.length} 步）`}
          </button>
        ) : null}
        {expanded ? <PlanOutputs outputs={outputs} /> : null}
      </div>
      <MessageTimestamp at={entry.at} />
    </div>
  );
}

/**
 * 一轮执行里的输出。
 *
 * 按类型分级，与节点时间线同一套语言：思考弱化成带竖线的斜体行、工具调用
 * 单行、用量的 passive 小字。这里不追求完整回放，只让人能快速看出「它读了
 * 什么、想了什么、最后交了什么」。
 */
function PlanOutputs({
  outputs,
}: {
  outputs: NonNullable<ConversationEntry['outputs']>;
}) {
  return (
    <ul className="mt-1.5 space-y-1 border-l-2 border-line-strong pl-2.5">
      {outputs.map((output) => {
        if (output.kind === 'thinking') {
          return (
            <li key={output.id} className="flex gap-1.5">
              <Brain
                aria-hidden="true"
                className="mt-[3px] h-3 w-3 shrink-0 text-passive"
                strokeWidth={1.8}
              />
              <span className="min-w-0 whitespace-pre-wrap break-words text-[11px] leading-4 text-passive">
                模型正在处理（不展示内部推理）
              </span>
            </li>
          );
        }
        if (output.kind === 'tool') {
          return <li key={output.id}><ToolEventRow event={output} /></li>;
        }
        if (output.kind === 'usage') {
          return (
            <li key={output.id} className="text-[10px] text-passive">
              {output.text}
            </li>
          );
        }
        if (output.kind === 'error') {
          return (
            <li
              key={output.id}
              className="whitespace-pre-wrap break-words text-[11px] leading-4 text-danger"
            >
              {output.text}
            </li>
          );
        }
        return (
          <li
            key={output.id}
            className="whitespace-pre-wrap break-words text-[11px] leading-4 text-muted"
          >
            {!output.kind || output.kind === 'text' || output.kind === 'summary' || output.kind === 'result'
              ? <AgentReply text={output.text} />
              : output.text}
          </li>
        );
      })}
    </ul>
  );
}

/** 乐观回显：这句话已经发出去了，但还没落库。虚线框说「它还不是事实」。 */
export function QueuedHuman({ text }: { text: string }) {
  return (
    <div className="flex flex-col items-end gap-1">
      <p className="max-w-[min(86%,560px)] whitespace-pre-wrap break-words rounded-xl rounded-br-sm border border-dashed border-line-strong px-3 py-2 text-[13px] leading-5 text-muted">
        {text}
      </p>
      <span className="text-[10px] text-passive">发送中…</span>
    </div>
  );
}

/**
 * 每条消息的时间戳。
 *
 * 精确到秒：一次改图与它的回复常常落在同一分钟里，只到分钟就看不出先后，
 * 而「谁先谁后」正是这段对话唯一的结构。
 */
function MessageTimestamp({ at }: { at: string }) {
  return (
    <time
      dateTime={at}
      className="shrink-0 tabular-nums text-[10px] text-passive"
    >
      {formatClock(at)}
    </time>
  );
}
