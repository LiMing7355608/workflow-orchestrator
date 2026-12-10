import { CircleAlert, ClipboardCheck } from 'lucide-react';
import type { PlanDraftView } from '../../types/operations';
import { Badge } from '../ui/Badge';

export function PlanPreflight({plan,onNode}:{plan:PlanDraftView;onNode:(id:string)=>void}){
  const result=plan.preflight;
  const labels=new Map(plan.dag.nodes.map(node=>[node.id,node.title]));
  const blockers=result?.issues.filter(issue=>issue.severity==='block').length??0;
  const warnings=(result?.issues.length??0)-blockers+(result?.additionalOverlaps??0);
  return <section aria-label="开跑前体检" data-plan-preflight className="rounded-xl border border-line bg-surface p-3.5">
    <header className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="flex items-center gap-1.5 text-sm font-semibold"><ClipboardCheck aria-hidden="true" className="size-4 text-accent"/>开跑前体检</h3>
      {result&&<span className="flex gap-1.5">
        {blockers>0&&<Badge tone="red">{blockers} 项阻断</Badge>}
        {warnings>0&&<Badge tone="amber">{warnings} 项提醒</Badge>}
        {!blockers&&!warnings&&<Badge tone="green">未发现结构问题</Badge>}
      </span>}
    </header>
    <p className="mt-1 text-xs text-muted">系统核对文件范围、交付物和验收归属。不判断业务结果，也不等于测试通过。</p>
    {!result&&<p className="mt-2 text-xs text-muted">当前未取得系统体检结果。</p>}
    {!!result?.issues.length&&<ul className="mt-2.5 space-y-1.5">
      {[...result.issues].sort((a,b)=>Number(b.severity==='block')-Number(a.severity==='block')).map((issue,i)=>
        <li data-preflight-code={issue.code} data-preflight-severity={issue.severity} key={issue.code+':'+i}
          className={'rounded-lg px-2.5 py-2 text-xs [overflow-wrap:anywhere] '+(issue.severity==='block'?'bg-danger-soft':'bg-subtle')}>
          <strong className="flex items-center gap-1.5"><CircleAlert className={'size-3.5 shrink-0 '+(issue.severity==='block'?'text-danger':'text-warning')} aria-hidden="true"/>{issue.title}</strong>
          <p className="mt-1 text-muted">{issue.detail}</p>
          {!!issue.nodeIds.length&&<div className="mt-1.5 flex flex-wrap gap-1.5">{issue.nodeIds.map(id=>
            <button type="button" key={id} className="max-w-full break-words rounded-md border border-line bg-surface px-2 py-1 text-accent hover:border-accent"
              aria-label={'定位任务：'+(labels.get(id)??id)} onClick={()=>onNode(id)}>{labels.get(id)??id}</button>)}</div>}
        </li>)}
    </ul>}
    {!!result?.additionalOverlaps&&<p className="mt-2 text-xs text-muted">另有 {result.additionalOverlaps} 对写入范围重叠；列表最多展示 24 对，调度仍按完整范围检查。</p>}
  </section>;
}