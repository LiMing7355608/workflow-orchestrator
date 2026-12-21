import { FileText } from 'lucide-react';
import { useMemo, useState } from 'react';
import type { WorkflowEvent, WorkflowRunDetail } from '../../types/workflow';
import { pmTimeline } from '../../lib/pm-timeline';
import { formatClock } from '../../lib/format';
import { commandLabel } from '../../lib/run-supervisor';
import { MarkdownText } from '../ui/MarkdownDocument';
import { AgentReply } from './AgentReply';
import { ConversationEntryItem } from './ConversationBubbles';
import { ToolEventRow } from './ToolEventRow';

function Activity({event:e,active}:{event:WorkflowEvent;active:boolean}) {
  if(e.kind==='tool') return <ToolEventRow event={e} bordered/>;
  const receipt=e.supervisorReceipt;
  const reply=e.kind==='text'||e.kind==='summary'||e.kind==='result';
  const label=receipt?'服务端已执行':e.kind==='error'?'调用失败':!reply?'运行状态':
    e.kind==='summary'?'模型公开摘要（非执行回执）':'模型公开输出（非执行回执）';
  return <div>
    <p className="mb-1 text-xs font-semibold text-muted">{label} · <time dateTime={e.at}>{formatClock(e.at)}</time></p>
    {receipt ? <details className="rounded-lg border border-line px-2.5 py-1.5 text-xs">
      <summary>{commandLabel[receipt.kind]??receipt.kind} · 图 v{receipt.graphVersion}
        {receipt.nodeIds.length>0 && ' · '+receipt.nodeIds.join('、')}</summary>
      <p className="mt-1">操作来源：{receipt.actor==='pm'?'PM':'用户'}{receipt.reason&&' · '+receipt.reason}</p>
    </details>
      :reply?<AgentReply text={e.message} active={active}/>:<p className="whitespace-pre-wrap text-xs">{e.message}</p>}
  </div>;
}

export function PmTimeline({run,active=false}:{run:Pick<WorkflowRunDetail,'conversation'|'events'|'supervisorEnabled'>;active?:boolean}) {
  const [briefOpen,setBriefOpen]=useState(false);
  const rows=useMemo(()=>pmTimeline(run.conversation,run.events),[run.conversation,run.events]);
  return <>
    {rows.map((row,index)=>{
      if(row.kind==='activity')return <li key={'event:'+row.event.id} data-pm-row={row.event.kind||'receipt'}><Activity event={row.event} active={active && index===rows.length-1 && row.event.kind==='text'}/></li>;
      const entry=row.entry;
      // Early versions put a model's (sometimes false) success claim above the server's refusal.
      const legacy=entry.role==='orchestrator' && /^主 Agent 建议：([\s\S]*)\n服务端结果：([\s\S]+)$/.exec(entry.text);
      return <li key={'chat:'+entry.id} data-pm-row={entry.role}>{entry.id==='conv-goal'?
        <details className="workflow-chat-brief" data-chat-brief open={briefOpen} onToggle={e=>setBriefOpen(e.currentTarget.open)}>
          <summary><FileText className="mx-1 inline size-4 text-accent" aria-hidden="true"/>查看本次运行规格</summary>
          {briefOpen&&<MarkdownText text={entry.text}/>}
        </details> : <>
          <ConversationEntryItem entry={{...entry,outputs:undefined,...(legacy&&{text:'服务端结果：'+legacy[2]})}}
            interruptLabel="打断拆解 · 按这句重来" outputsLabel="拆解过程"/>
          {legacy && <details className="mt-1 text-xs text-muted"><summary>查看当时的模型建议（非执行回执）</summary><AgentReply text={legacy[1]!}/></details>}
        </>}</li>;
    })}
    {run.supervisorEnabled&&!rows.some(r=>r.kind==='activity'&&r.event.kind==='tool')&&
      <li data-pm-tool-empty className="text-xs text-muted">尚无已记录的 PM 工具调用。模型回复不代表工具执行或任务图已变更。</li>}
  </>;
}
