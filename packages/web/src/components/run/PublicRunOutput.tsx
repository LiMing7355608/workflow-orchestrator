import { useMemo } from 'react';
import type { WorkflowEvent } from '../../types/workflow';
import { compactOutput } from '../../lib/agent-output';
import { formatDateTime } from '../../lib/format';
import { outputTimes } from '../../lib/live-run-output';

export const toolDuration=(e:WorkflowEvent)=> typeof e.toolElapsedMs==='number' ? (e.toolElapsedMs<1000 ? e.toolElapsedMs+' ms' : (e.toolElapsedMs/1000).toFixed(1)+' 秒') : '';
export const phaseLabel=(e:WorkflowEvent)=> e.toolPhase==='tool_completed'?'工具已完成':e.toolPhase==='tool_failed'?'工具失败':e.toolPhase==='tool_started'?'工具开始':'工具调用';
const label=(e:WorkflowEvent)=> e.kind==='summary'?'模型公开摘要':e.kind==='result'?'最终回复':e.kind==='text'?'模型公开输出':e.kind==='error'?'错误':e.kind==='tool'?phaseLabel(e):'运行状态';
export function PublicRunOutput({events,onHistory}:{events:readonly WorkflowEvent[];onHistory?:()=>void}){
  const {rows,first,last}=useMemo(()=>{
    const eligible=events.filter(e=>e.kind && ['text','summary','result','tool','status','error'].includes(e.kind));
    return {rows:compactOutput(eligible,'message').slice(-4),...outputTimes(eligible)};
  },[events]);
  return <section aria-label="实时公开输出" className="rounded-lg border border-line bg-surface px-4 py-3">
    <div className="flex flex-wrap items-baseline justify-between gap-2"><h3 className="text-sm font-semibold text-ink">实时公开输出</h3>
    {onHistory && <button type="button" className="text-xs text-accent" onClick={onHistory}>查看完整记录</button>}</div>
    <p className="my-1 text-[11px] text-muted">首个公开输出：{first?formatDateTime(first):'尚未收到'} · 最近活动：{last?formatDateTime(last):'暂无记录'}</p>
    {!rows.length && <p className="text-xs text-muted">等待客户端上报。没有公开输出不代表任务失败。</p>}
    <ol className="space-y-1">{rows.map(e=><li key={e.id} className="rounded border border-line p-2 text-xs">
      <span className="text-muted">{label(e)} · {e.agent || '运行'} · <time dateTime={e.at}>{formatDateTime(e.at)}</time></span>
      <p className="max-h-32 overflow-y-auto whitespace-pre-wrap break-words text-ink">{e.kind==='tool'?(e.toolName || '未提供工具名称')+(toolDuration(e)?' · '+toolDuration(e):''):e.message.length>2000?'…'+e.message.slice(-2000):e.message}</p></li>)}</ol>
  </section>;
}
