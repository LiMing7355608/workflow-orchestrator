import { GitCompareArrows } from 'lucide-react';
import { useEffect,useState } from 'react';
import { Link } from 'react-router-dom';
import { fetchRunDetail } from '../../lib/api';
import type { WorkflowRunDetail } from '../../types/workflow';
import { Badge } from '../ui/Badge';
import { Button } from '../ui/Button';
import { compareAcceptance,type ComparisonRow } from './acceptance-comparison';

const changeLabels={improved:'新通过',regressed:'新失败',unverified:'未验证',different:'不可直接比较',unchanged:'无变化'};
const states={passed:'通过',failed:'未通过',unverified:'未验证',missing:'未验证'};
const kindLabels={file:'非空文件',remove:'文件移除',field:'固定字段'};

function Evidence({label,entry}:{label:string; entry?:ComparisonRow['before']}) {
  return <div className="min-w-0 rounded-lg bg-subtle px-2.5 py-2 [overflow-wrap:anywhere]">
    <div className="flex flex-wrap items-center gap-1.5 text-xs">
      <span className="text-muted">{label}</span>
      <strong>{entry?states[entry.result.status]:'缺少一一对应的检查'}</strong>
    </div>
    {entry?.scenario && <div className="text-[11px] text-muted">{entry.scenario} · {entry.blocking===false?'仅记录':'阻断'}</div>}
    {entry?.kind==='field' && <div className="mt-0.5 text-[11px] text-muted">期望 <code>{JSON.stringify(entry.expected)}</code>
      {entry.result.actual!==undefined && <> · 实际 <code>{JSON.stringify(entry.result.actual)}</code></>}</div>}
    {entry?.result.reason && <div className="mt-0.5 text-[11px] text-muted">{entry.result.reason}</div>}
    {entry?.result.commit && <details className="mt-1 text-[11px] text-muted">
      <summary className="cursor-pointer">凭证对应版本</summary>
      提交 <code>{entry.result.commit}</code> · 产物 <code>{entry.result.revision}</code>
    </details>}
  </div>;
}
export function AcceptanceComparison({run}:{run:WorkflowRunDetail}) {
  const parentId=run.iteration?.parentRunId;
  const [open,setOpen]=useState(false),[all,setAll]=useState(false),[reload,setReload]=useState(0);
  const [record,setRecord]=useState<{id:string; data:WorkflowRunDetail|null}>();
  useEffect(()=>{
    if(!open||!parentId)return;
    let live=true;
    void fetchRunDetail(parentId).then(data=>{
      if(live)setRecord({id:parentId,data:data?.id===parentId?data:null});
    },()=>{if(live)setRecord({id:parentId,data:null});});
    return()=>{live=false;};
  },[open,parentId,reload]);
  if(!parentId || parentId===run.id)return null;
  const visibleRecord=record?.id===parentId?record:undefined;
  const previous=visibleRecord?.data;
  const result=previous?compareAcceptance(previous,run):undefined;
  const changes=result?.rows.filter(row=>row.change!=='unchanged')??[];
  const rows=all?result?.rows??[]:changes;
  return <details data-acceptance-comparison className="rounded-2xl border border-line bg-surface p-3.5" onToggle={e=>setOpen(e.currentTarget.open)}>
    <summary className="cursor-pointer rounded text-sm font-semibold text-ink">
      <GitCompareArrows className="mx-1 inline size-4 text-accent" aria-hidden="true" />与上一版比较验收
    </summary>
    {open && <div className="mt-3 space-y-2.5">
      <p className="text-xs text-muted">只比较由系统记录的交付检查，不计入 Agent 自评、人工审批或未执行的业务用例。</p>
      {!visibleRecord && <p role="status" className="text-xs text-muted">正在读取上一版验收凭证…</p>}
      {visibleRecord&&!previous && <div className="flex flex-wrap items-center gap-2">
        <p role="status" className="text-xs text-muted">上一版凭证暂不可读，不生成比较结论。</p>
        <Button size="sm" variant="secondary" onClick={()=>{setRecord(undefined);setReload(x=>x+1);}}>重试读取</Button>
      </div>}
      {result&&previous&&<>
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <span className="text-muted">当前第 {run.iteration?.generation} 代</span>
          <Link className="font-medium text-accent underline" to={'/runs/'+encodeURIComponent(previous.id)+'?view=plan'}>查看上一版记录</Link>
        </div>
        {result.ruleChanged&&<p role="status" className="rounded-lg bg-warning-soft p-2.5 text-xs">两版的交付验证规则不同，不能据此判断质量变好或变差。</p>}
        {!result.rows.length&&<p role="status" className="text-xs text-muted">两版没有可列出的交付检查。未验证不等于通过。</p>}
        {result.rows.length>0&&!changes.length&&<p role="status" className="text-xs text-muted">可对照的检查没有状态变化。</p>}
        {result.rows.length>changes.length&&<Button size="sm" variant="secondary" onClick={()=>setAll(!all)}>{all?'只看变化':'显示全部 '+result.rows.length+' 项'}</Button>}
        <ul className="space-y-2">{rows.map(row=><li key={row.key} data-comparison-change={row.change} className="rounded-xl border border-line p-2.5">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-1.5 text-xs">
            <span className="min-w-0 font-semibold [overflow-wrap:anywhere]">{row.path}{row.field?' · '+row.field:''} <span className="font-normal text-muted">· {kindLabels[row.kind]}</span></span>
            <Badge tone={row.change==='regressed'?'red':row.change==='improved'?'green':row.change==='unchanged'?'neutral':'amber'}>{changeLabels[row.change]}</Badge>
          </div>
          <div className="grid gap-1.5 sm:grid-cols-2"><Evidence label="上一版" entry={row.before}/><Evidence label="当前版" entry={row.after}/></div>
        </li>)}</ul>
      </>}
    </div>}
  </details>;
}