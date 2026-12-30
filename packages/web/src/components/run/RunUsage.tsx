import { useEffect, useId, useRef, useState } from 'react';
import { X } from 'lucide-react';
import type { WorkflowNode } from '../../types/workflow';
import { TokenUsageDetails } from '../monitor/TokenUsageDetails';
import { fetchRunTokenUsage } from '../../lib/api';
import { useLiveSnapshot } from '../../lib/use-live-snapshot';
import { TokenUsageMeter, usageMeterSummary } from './TokenUsageMeter';

export function RunUsage({id,updated,nodes=[],onNode}:{id:string;updated:string;nodes?:WorkflowNode[];onNode?:(id:string)=>void}){
  const {data,refresh,loading}=useLiveSnapshot(()=>fetchRunTokenUsage(id,{}));
  const last = useRef(updated);
  useEffect(() => {
    if (last.current === updated) return;
    last.current = updated;
    refresh();
  }, [updated, refresh]);
  const ledgerId=useId();
  const summary=usageMeterSummary(data,loading);
  const [ledger, setLedger] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(()=>{if(ledger && dialog.current && !dialog.current.open)dialog.current.showModal();},[ledger]);
  const close=()=>dialog.current?.close();
  return <><TokenUsageMeter data={data} loading={loading} ledger={{id:ledgerId,open:ledger,show:()=>setLedger(true)}}/>
    {ledger && <dialog id={ledgerId} ref={dialog} className="run-usage-ledger" aria-label="调用明细" onClose={()=>setLedger(false)}
      onClick={e=>{if(e.target===dialog.current)close();}}>
      <div><header><h2>调用明细</h2><button type="button" aria-label="关闭调用明细" onClick={close}><X size={18}/></button></header>
        <dl className="run-usage-ledger-totals" aria-label="Token 用量">
          <div><dt>累计已上报</dt><dd>{summary.exact}</dd></div>
          <div><dt>最近输入</dt><dd>{summary.recentInput?.toLocaleString('en-US')??'—'}</dd></div>
          <div><dt>上报覆盖</dt><dd>{summary.coverageLabel}</dd></div>
        </dl>
        <TokenUsageDetails standalone runId={id} usage={data??undefined} nodes={onNode ? nodes : []} onNode={node=>{close();onNode?.(node);}} reload={refresh} loading={loading}/>
      </div>
    </dialog>}
  </>;
}
