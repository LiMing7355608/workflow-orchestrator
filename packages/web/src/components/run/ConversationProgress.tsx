import { useMemo } from 'react';
import type { WorkflowEvent } from '../../types/workflow';
import type { RunRole } from '../../types/operations';
import { compactOutput } from '../../lib/agent-output';
import { formatClock } from '../../lib/format';
import { AgentReply } from './AgentReply';
import { ToolEventRow } from './ToolEventRow';

export function ConversationProgress({events,scope,limit=8}:{events:readonly WorkflowEvent[];scope:RunRole|'control';limit?:number}){
  const rows=useMemo(()=>compactOutput(events.filter(e=>
    (scope==='control'?!e.nodeId:e.nodeId?.startsWith('role-'+scope+'-')) &&
    (e.kind==='text'||e.kind==='summary'||e.kind==='result'||e.kind==='tool'||e.kind==='status'||e.kind==='error')),'message').slice(-limit),[events,scope,limit]);
  if(!rows.length)return null;
  const replies=rows.filter(e=>e.kind==='text'||e.kind==='summary'||e.kind==='result');
  const details=rows.filter(e=>e.kind==='tool'||e.kind==='status'||e.kind==='error');
  return <section aria-label="近期公开输出" className="space-y-2">
    {replies.map(e=><div key={e.id}>
      <p className="mb-1 text-xs font-semibold text-muted">{e.kind==='summary'?'模型公开摘要':e.kind==='result'?'最终回复':'模型公开输出'} · <time dateTime={e.at}>{formatClock(e.at)}</time></p>
      <AgentReply text={e.message} active={e.kind==='text'}/>
    </div>)}
    {details.length>0 && <details className="text-xs text-muted"><summary className="cursor-pointer">工具和运行状态（{details.length}）</summary>
      <ul>{details.map(e=><li key={e.id}>{e.kind==='tool' ? <ToolEventRow event={e} />
        : <><time dateTime={e.at}>{formatClock(e.at)}</time> · {e.message}</>}</li>)}</ul></details>}
  </section>;
}
