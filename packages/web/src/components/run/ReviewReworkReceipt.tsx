import { useState } from 'react';
import { ClipboardList, MessageSquareText } from 'lucide-react';
import { modelLabel } from '../agents/AgentModelField';
import { TokenCallEvidence } from './CallEvidence';
import { formatDateTime } from '../../lib/format';
import type { WorkflowRunDetail, ReviewReceiptInfo } from '../../types/workflow';

const outcomes={accept:'建议接受',rework:'定点返工',recheck:'重新核验',human:'需人工裁决'} as const;
const labels:Record<string,string>={fix:'修复',recheck:'复验',advisory:'建议项',resolved:'已解决',human:'需人工判断'};

export function ReviewReworkReceipt({run,nodeId,receipt,onNode}:{run:WorkflowRunDetail;nodeId:string;receipt?:ReviewReceiptInfo;onNode:(id:string)=>void}){
  const [showRaw,setRaw]=useState(false);
  const getName=(id:string)=>run.nodes.find(n=>n.id===id)?.title??id;
  const p=receipt?.pm, items=receipt?.issues??[], model=receipt?.reportedModel??receipt?.requestedModel;
  const count=new Set(items.filter(i=>i.confirmedTarget).map(i=>i.nodeId)).size;
  return <section aria-label="返工回执" className="min-w-0 space-y-2.5 rounded-xl border border-warning/25 bg-surface p-3 text-xs leading-5 [overflow-wrap:anywhere]">
    <header className="flex flex-wrap items-center gap-x-2 gap-y-1">
      <ClipboardList aria-hidden="true" className="size-4 shrink-0 text-warning"/><strong>{receipt?.historical?'上次审查回执':'审查回执'}</strong>
      {receipt&&<time className="ml-auto text-[11px] text-muted" dateTime={receipt.at}>{formatDateTime(receipt.at)}</time>}
    </header>
    {receipt&&<p className="text-muted">{run.nodes.find(n=>n.id===nodeId)?.agent??receipt.agentId}
      {model&&<> · {receipt.reportedModel?'回报模型':'调用配置'} {modelLabel(model)}</>}{count>0&&<> · 建议涉及 {count} 个节点</>}</p>}
    {(receipt?.scopeNotes??[]).map(s=><p key={s.nodeId} className="rounded-md border-l-2 border-accent bg-accent-soft/50 px-2 py-1.5">
      <strong>已确认范围 · 图 v{s.graphVersion}</strong><br/>{getName(s.nodeId)} 的截图矩阵仅要求 Edge。以下原文提到的 Chrome 不属于该节点当前截图要求。
    </p>)}
    {items.length===0&&<p className="text-muted">未取得这次审查的具体整改项，目标节点待编排器确定。</p>}
    {!!items.length&&<ol className="divide-y divide-line rounded-lg border border-line">
      {items.map((i,k)=><li key={i.nodeId+':'+k} className="min-w-0 px-2.5 py-1">
        <details className="group/issue"><summary className="cursor-pointer py-1 text-ink"><strong>{i.confirmedTarget?getName(i.nodeId):'目标节点待编排器确定'}</strong>
          <span className="ml-1.5 text-muted">{i.requiredChanges.length?i.requiredChanges.length+' 项建议':''}</span><span className="block truncate pl-3.5 text-muted group-open/issue:hidden">{i.reason}</span></summary>
          <div className="space-y-2 pb-2 pl-1">
            <p className="text-muted">审查提及 <code>{i.nodeId}</code>
              {i.confirmedTarget&&<button type="button" className="ml-2 text-accent hover:underline" onClick={()=>onNode(i.nodeId)}>查看节点</button>}</p>
            <p>{i.reason}</p>
            {!!i.requiredChanges.length&&<div><strong>整改与复验</strong><ol className="list-decimal space-y-1 pl-5">{i.requiredChanges.map((c,n)=><li key={n}>{c}</li>)}</ol></div>}
            {!!i.files.length&&<div><strong>涉及文件与证据</strong><ul className="pl-1 text-muted">{i.files.map((f,n)=><li key={n}><code>{f}</code></li>)}</ul></div>}
            {p?.items.filter(x=>x.index===k).map((x,n)=><p key={n} className="text-muted"><strong>编排器：</strong>{labels[x.disposition]} · {x.basis}</p>)}
          </div>
        </details>
      </li>)}
    </ol>}
    <div className="space-y-1 border-t border-line pt-2">
      <div className="flex flex-wrap items-center gap-1.5"><MessageSquareText aria-hidden="true" className="size-3.5 text-accent"/><strong>编排器</strong>
        <span>{p?.phase==='decided'&&p.action?outcomes[p.action]:p?.phase==='unavailable'?'暂未取得决定':
          p?.phase==='requested'?'正在核对':receipt?.appliedTargets.length?'已安排返工':'尚无已核实的决定'}</span>
        {p?.model&&<span className="text-muted">{modelLabel(p.model)}</span>}</div>
      {p?.reason&&<p>{p.reason}</p>}{p?.quality&&<p><strong>质量影响：</strong>{p.quality}</p>}{p?.cost&&<p><strong>返工代价：</strong>{p.cost}</p>}
      {p?.hostReason&&<p className="text-warning">未执行：{p.hostReason}</p>}
      {Boolean(receipt?.appliedTargets.length)&&<p>实际安排：{receipt!.appliedTargets.map(getName).join('、')}</p>}
    </div>
    {receipt?.bound&&receipt.callId&&receipt.agentId&&<details className="border-t border-line pt-1.5" onToggle={e=>setRaw(e.currentTarget.open)}>
      <summary className="cursor-pointer font-medium text-accent">查看本次公开原文</summary>
      {showRaw&&<TokenCallEvidence runId={run.id} nodeId={nodeId} agentId={receipt.agentId} id={receipt.callId}/>}
    </details>}
  </section>;
}
