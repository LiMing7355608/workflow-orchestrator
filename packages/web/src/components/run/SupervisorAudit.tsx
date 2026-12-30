import { PendingAmendment } from './PendingAmendment';
import { useLiveRefresh } from '../../lib/use-api';
import { useLiveSnapshot } from '../../lib/use-live-snapshot';
import { commandLabel, readSupervisor, type SupervisorReceipt } from '../../lib/run-supervisor';

export function ReceiptLog({items,limit=20}:{items:SupervisorReceipt[];limit?:number}) {
  return <ol className="mt-2 space-y-2">{items.slice(-limit).reverse().map((r,i)=><li key={r.requestId+':'+i}>
    <strong>{commandLabel[r.kind]??r.kind}</strong>{' · '}{r.actor==='pm'?'PM':r.actor==='user'?'用户':'运行记录'}
    {r.nodeIds?.length?' · '+r.nodeIds.join('、'):''} · 图 v{r.graphVersion}
    {r.reason&&<p className="text-muted">{r.reason}</p>}
  </li>)}</ol>;
}
export function SupervisorAudit({runId,onRunChanged}:{runId:string;onRunChanged?:()=>void}) {
  const snap=useLiveSnapshot(()=>readSupervisor(runId));
  useLiveRefresh(true,snap.refresh,{runId,accepts:({raw})=>!raw?.type||raw.type.startsWith('supervisor.')||raw.type==='orchestrator.message'});
  const data=snap.data;
  if(!data?.enabled)return null;
  return <>{data.pendingAmendment && <PendingAmendment key={data.pendingAmendment.proposalId+':'+data.pendingAmendment.expectedGraphVersion}
    runId={runId} proposal={data.pendingAmendment} version={data.graphVersion} onRefresh={()=>{snap.refresh();onRunChanged?.();}}/>}
    <details className="border-b border-line bg-subtle/30 px-4 py-2 text-xs" data-pm-supervisor-audit="">
    <summary className="cursor-pointer font-medium">受控操作记录 · 图 v{data.graphVersion}{data.adapterStatus==='degraded'?' · PM 暂不可用':''}</summary>
    <div className="max-h-32 overflow-auto py-2">
      {data.adapterStatus==='degraded'&&<p className="text-warning">{data.degradedReason||'当前 PM 不可用。已确认的任务继续执行，需要调整的事项等待编排器恢复。'}</p>}
      {data.holds.length>0&&<p>暂缓：{data.holds.map(h=>h.nodeId+'（'+h.reason+'）').join('、')}</p>}
      {data.awaitingConfirmation&&<p>交付 v{data.deliveryVersion} 待用户确认；PM 不会代为结束运行。</p>}
      {data.receipts?.length?<ReceiptLog items={data.receipts}/>:<p className="text-muted">暂未记录已生效的监督操作。</p>}
    </div>
  </details></>;
}
