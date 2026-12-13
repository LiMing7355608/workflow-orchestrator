import { Clock3, FileText } from 'lucide-react';
import { useState } from 'react';
import { modelLabel } from '../agents/AgentModelField';
import { compactOutput, replyFromOutput } from '../../lib/agent-output';
import { fetchAgentActivity } from '../../lib/api';
import { callObservation } from '../../lib/call-observation';
import { phaseLabel, toolDuration } from './event-display';
import { formatDateTime } from '../../lib/format';
import { eventToolLabel } from '../../lib/workflow-meta';
import { useApiResource, useLiveRefresh } from '../../lib/use-api';
import type { AgentInterval } from '../../types/operations';
import type { WorkflowRunDetail } from '../../types/workflow';
import { Button } from '../ui/Button';
import { CollapsibleText } from '../ui/CollapsibleText';
import { evidenceNotice, useCallEvidence } from './CallEvidence';
import { AgentReply } from './AgentReply';

export function scopedCallEvents(run: Pick<WorkflowRunDetail, 'id' | 'events'>, call: AgentInterval) {
  if (run.id !== call.runId) return [];
  return run.events.filter(item => item.kind && (call.nodeId
    ? item.nodeId === call.nodeId && item.callId === call.id && (item.agent === call.agentLabel || item.agent === call.agentId)
    : !item.callId && !item.nodeId && (item.agent === call.agentLabel || item.agent === call.agentId) &&
      item.at >= call.startedAt && (!call.finishedAt || item.at <= call.finishedAt)));
}

export function CallTranscript({ initial, run, onShowAll, allLabel = '编排器全部对话' }: {
  initial: AgentInterval;
  run: WorkflowRunDetail;
  onShowAll: () => void;
  allLabel?: string;
}) {
  const { data, reload, source } = useApiResource(
    () => fetchAgentActivity(run.id), null,
  );
  const call = data?.intervals.find((item) => item.id === initial.id && item.runId === initial.runId && item.nodeId === initial.nodeId && item.agentId === initial.agentId) ?? initial;
  useLiveRefresh(!call.finishedAt && source === 'live', reload, { runId: run.id, refreshIntervalMs: 750 });
  const [fullTrace, setFullTrace] = useState(false);
  const readLedger = !!call.nodeId && !!call.finishedAt && call.runId === run.id;
  const evidence = useCallEvidence(run.id, call.nodeId, call.id, call.agentId, readLedger);
  const output = evidence?.events ?? scopedCallEvents(run, call);
  const observed = callObservation(call, output, source === 'live');
  const reply = replyFromOutput(output);
  const emitted = compactOutput(output, 'message').filter(e => e.kind === 'text');
  const final = output.filter(e => e.kind === 'result').at(-1)?.message;
  const publicUpdates = final ? emitted.filter(e => e.message.trim() !== final.trim()) : [];
  const trace = compactOutput(output.filter((item) => item.kind === 'tool' || item.kind === 'status' || item.kind === 'error' || item.kind === 'summary'), 'message');
  const visible = fullTrace ? trace : trace.slice(-24);

  return <section aria-label="本次 Agent 对话" className="space-y-3">
    <div className="rounded-xl border border-line bg-subtle/35 px-3 py-2.5">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 className="break-words text-sm font-semibold text-ink">{call.title}</h3>
          <p className="text-[11px] text-muted">{call.agentLabel}{call.model && ' · ' + modelLabel(call.model)}</p>
        </div>
        <Button size="sm" variant="secondary" onClick={onShowAll}>{allLabel}</Button>
      </div>
      <p className="mt-2 flex flex-wrap items-center gap-1.5 text-[10px] text-muted">
        <Clock3 className="size-3.5" />
        <time dateTime={call.startedAt}>{formatDateTime(call.startedAt)}</time>
        {call.finishedAt && <>到 <time dateTime={call.finishedAt}>{formatDateTime(call.finishedAt)}</time></>}
      </p>
      <dl className="mt-2 grid gap-x-4 gap-y-1 text-[11px] text-muted md:grid-cols-2" aria-label="调用与进展">
        <div className="flex flex-wrap gap-x-1"><dt>调用</dt><dd className="font-medium text-ink">{observed.status}</dd></div>
        <div className="flex flex-wrap gap-x-1"><dt>最近可见进展</dt><dd>{observed.lastProgress
          ? <time dateTime={observed.lastProgress}>{formatDateTime(observed.lastProgress)}</time>
          : '尚无公开正文或工具事件'}</dd></div>
        {observed.process && <div className="flex flex-wrap gap-x-1"><dt>最近进程报告</dt><dd>{observed.process.label} ·{' '}
          <time dateTime={observed.process.at}>{formatDateTime(observed.process.at)}</time></dd></div>}
      </dl>
      <p className="mt-1.5 text-[11px] text-muted">调用返回不代表产物通过验收。</p>
      <CollapsibleText text={call.role === 'plan' ? run.goal : call.description} lines={3}
        className="mt-2 whitespace-pre-wrap text-xs leading-relaxed text-muted" />
    </div>
    {publicUpdates.length > 0 && <section aria-label="模型公开进展" className="space-y-2 rounded-xl border border-line p-3">
      <h4 className="text-xs font-medium">模型公开进展</h4>
      {publicUpdates.map(e => <div key={e.id}><time className="text-[10px] text-muted">{formatDateTime(e.at)}</time><AgentReply text={e.message} /></div>)}
    </section>}
    {reply && <article className="rounded-xl border border-line px-3 py-2.5">
      <h4 className="flex items-center gap-1.5 text-xs font-medium text-ink"><FileText className="size-3.5 text-accent" /> {final ? '最终回复' : call.finishedAt ? '最后公开输出' : '实时公开输出'}</h4>
      <div className="mt-2"><AgentReply text={reply} active={!call.finishedAt} /></div>
    </article>}
    {trace.length > 0 && <details open className="rounded-xl border border-line px-3 py-2.5">
      <summary className="cursor-pointer text-xs font-medium text-ink">工具与运行状态 · {trace.length} 条</summary>
      <ul className="mt-2 divide-y divide-line">
        {visible.map((item) => <li key={item.id} className="py-1.5">
          <details open={item.kind === 'summary'}>
            <summary className="cursor-pointer text-[11px] text-muted">{item.kind === 'tool'
              ? phaseLabel(item) + ' · ' + eventToolLabel(item) + (toolDuration(item) ? ' · '+toolDuration(item) : '') : item.kind === 'summary' ? '模型公开摘要' : item.kind === 'error' ? '调用错误' : item.kind === 'status' ? '工作流状态' : '过程输出'}
              {' · ' + formatDateTime(item.at)}</summary>
            {item.kind === 'summary' ? <AgentReply text={item.message}/> : <p className="mt-1 whitespace-pre-wrap text-xs leading-relaxed text-ink [overflow-wrap:anywhere]">{item.kind === 'tool' ? eventToolLabel(item) : item.message}</p>}
          </details>
        </li>)}
      </ul>
      {trace.length > 24 && !fullTrace && <Button size="sm" variant="ghost" onClick={() => setFullTrace(true)}>显示更早记录</Button>}
    </details>}
    {!call.nodeId && <p className="text-xs text-muted">按时间范围展示，未精确绑定调用。</p>}
    {readLedger && (!output.length || evidence?.truncated) && <p className="text-xs text-muted">{evidenceNotice(evidence)}</p>}
    {!readLedger && !reply && !trace.length && <p className="py-2 text-xs text-muted">{call.finishedAt ? '本次调用没有上报公开进展或回复。不能从耗时还原模型的处理步骤。' : (call.progress || '正在等 Agent 返回。')}</p>}
  </section>;
}
