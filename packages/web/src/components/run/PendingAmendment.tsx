import { useRef, useState } from 'react';
import { confirmPmAmendment, humanError, type PmAmendment } from '../../lib/run-supervisor';
import { Button } from '../ui/Button';

export function PendingAmendment({runId,proposal,version,onRefresh}:{runId:string;proposal:PmAmendment;version:number;onRefresh:()=>void}) {
  const lock=useRef(false);
  const [attempt,setAttempt]=useState<'ready'|'sending'|'stopped'>('ready');
  const [outcome,setOutcome]=useState('');
  const stale=proposal.expectedGraphVersion!==version;
  async function confirm(){
    if(lock.current || stale) return;
    lock.current=true;
    setAttempt('sending');
    try {
      await confirmPmAmendment(runId,proposal.proposalId,proposal.expectedGraphVersion);
      setOutcome('服务器已接受确认，正在刷新任务图。');
    } catch(error) { setOutcome(humanError(error)); }
    finally {setAttempt('stopped');onRefresh();}
  }
  return <section aria-label="待确认的改图建议" className="border-b border-line bg-warning-soft/40 px-4 py-2 text-xs">
    <p className="font-semibold">待你确认：任务图尚未修改 · 图 v{proposal.expectedGraphVersion}</p>
    <p className="mt-1">{proposal.command.reason}</p>
    <details className="my-1"><summary>查看这次变更的全部内容（{proposal.command.operations.length} 项）</summary>
      <ol className="max-h-44 overflow-auto pl-4">{proposal.command.operations.map((op,i)=><li key={i} className="mt-2">
        <strong>{op.kind==='add'?'新增节点：'+op.node.title+'（'+op.node.id+'）':(op.kind==='remove'?'删除节点：':'修改节点：')+op.nodeId}</strong>
        <pre className="whitespace-pre-wrap break-all">{JSON.stringify(op.kind==='add'?op.node:op.kind==='update'?op.patch:op.nodeId,null,2)}</pre>
      </li>)}</ol>
    </details>
    <Button size="sm" disabled={stale||attempt!=='ready'} onClick={()=>void confirm()}>{attempt==='sending'?'正在提交确认…':'确认并应用这次改图'}</Button>
    {stale&&<span className="ml-2">图已变化，不能应用旧建议。</span>}
    {outcome&&<p className="mt-1" role="status">{outcome}</p>}
  </section>;
}
