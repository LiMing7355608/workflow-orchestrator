import { useState } from 'react';
import { saveModelPool } from '../../lib/api';
import type { ModelPoolView } from '../../types/operations';
import { Button } from '../ui/Button';

export function ModelPoolPanel({pool, reload}:{pool: ModelPoolView; reload:()=>void}) {
  const [busy,setBusy] = useState(false);
  const [note,setNote] = useState('');
  return <details className="border-b border-line bg-subtle px-4 py-3 text-xs text-muted sm:px-5">
    <summary className="cursor-pointer">
      <strong className="mr-3 text-ink">全局模型并发</strong>
      占用 {pool.busy} / {pool.total}　同一模型上限 {pool.perModel}　等待 {pool.queued}
    </summary>
    <p className="mt-3 leading-5">本机各运行、访谈和会议共用。按客户端与模型 ID 分组，未知型号按客户端默认值分组。降低上限不会中断已有调用。</p>
    <form key={pool.total+'-'+pool.perModel} className="my-3 flex flex-wrap items-end gap-3" onSubmit={async event=>{
      event.preventDefault();
      const data=new FormData(event.currentTarget);
      const total=Number(data.get('total')), perModel=Number(data.get('perModel'));
      if (perModel>total) return setNote('单模型上限不能超过总上限。');
      setBusy(true);
      setNote('');
      try {
        const result=await saveModelPool(total,perModel);
        setNote(result?'已保存，后续调用按新上限派发。':'保存失败，请检查服务连接。');
        if(result) reload();
      } finally {setBusy(false);}
    }}>
      {(['total','perModel'] as const).map(key=><label key={key} className="grid gap-1">
        {key==='total'?'总调用上限':'单模型上限'}
        <input className="studio-control w-28" name={key} type="number" min={1} max={64} required defaultValue={pool[key]}/>
      </label>)}
      <Button size="sm" type="submit" disabled={busy}>{busy?'正在保存':'保存上限'}</Button>
      <span role="status">{note}</span>
    </form>
    {pool.queued>0 && <ul className="max-h-48 divide-y divide-line overflow-auto">
      {pool.waiting.map((t,i)=><li key={t.queuedAt+i} className="flex flex-wrap justify-between gap-1 py-2 [overflow-wrap:anywhere]">
        <span>{t.agentId} · {t.model || '客户端默认'} · {t.nodeId} · {t.runId}</span>
        <span>{t.reason==='model'?'等待单模型名额':'等待总名额'} · {new Date(t.queuedAt).toLocaleTimeString()}</span>
      </li>)}
    </ul>}
  </details>;
}
