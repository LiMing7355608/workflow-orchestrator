import { useEffect, useState } from 'react';
import { fetchRunTokenUsage } from '../../lib/api';
import { formatDateTime } from '../../lib/format';
import type { TokenUsagePage } from '../../types/operations';
import { Button } from '../ui/Button';
import { TokenCallEvidence } from './CallEvidence';

type Call = TokenUsagePage['rows'][number];
const states = { pending: '尚未结算', completed: '调用完成', failed: '调用失败', interrupted: '调用已中断' };

export function NodeCallRows({ runId, nodeId, rows, selected, onSelect }: {
  runId: string; nodeId: string; rows: Call[]; selected?: string; onSelect: (id?: string) => void;
}) {
  // The ledger endpoint is scoped, but never render or link an off-scope row.
  const scoped = rows.filter(row => row.nodeId === nodeId);
  if (!scoped.length) return <p className="text-muted">{rows.length ? '无法核对这些调用是否属于本节点。' : '本节点没有已记录的模型调用。'}</p>;
  return <ul className="divide-y divide-line">
    {scoped.map(row => <li key={row.id} data-node-call={row.id} className="space-y-1.5 py-2">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 [overflow-wrap:anywhere]">
        <strong>{row.agentLabel ?? row.agentId}</strong>
        <span className="text-muted">{states[row.status]}{row.attempt ? ' · 第 '+row.attempt+' 轮' : ''}</span>
        <time className="text-muted" dateTime={row.startedAt}>{formatDateTime(row.startedAt)}</time>
      </div>
      {(row.reportedModel || row.requestedModel) && <p className="text-muted [overflow-wrap:anywhere]">
        {row.reportedModel ?? '配置：'+row.requestedModel}
      </p>}
      {row.outputBinding === 'admission-v1' ? <>
        <Button type="button" size="sm" variant="secondary" aria-expanded={selected === row.id}
          onClick={() => onSelect(selected === row.id ? undefined : row.id)}>
          {selected === row.id ? '收起公开输出' : '查看公开输出'}
        </Button>
        {selected === row.id && <TokenCallEvidence key={row.status} runId={runId} nodeId={nodeId} id={row.id} agentId={row.agentId} />}
      </> : <p className="text-muted">历史输出未绑定，不能归入这次调用。</p>}
    </li>)}
  </ul>;
}

export function NodeCallLog({ runId, nodeId, revision }: { runId: string; nodeId: string; revision: string }) {
  const [open, setOpen] = useState(false);
  const [history, setHistory] = useState(['']);
  const cursor = history.at(-1)!;
  const [selected, setSelected] = useState<string>();
  const [reload, setReload] = useState(0);
  const scope = JSON.stringify([runId, nodeId, revision, cursor, reload]);
  const [result, setResult] = useState<{ scope: string; page: TokenUsagePage | null }>();
  useEffect(() => {
    if (!open) return;
    const abort = new AbortController();
    void fetchRunTokenUsage(runId, { nodeId, after: cursor }, abort.signal).then(page => {
      if (!abort.signal.aborted) setResult({ scope, page });
    });
    return () => abort.abort();
  }, [runId, nodeId, cursor, scope, open]);
  const page = result?.scope === scope ? result.page : undefined;
  return <details data-node-call-log className="rounded-xl border border-line bg-surface p-3 text-xs"
    onToggle={event => setOpen(event.currentTarget.open)}>
    <summary className="cursor-pointer font-semibold">模型调用与公开输出</summary>
    {open && <div className="mt-2 space-y-2">
      {page === undefined && <p role="status" className="text-muted">正在读取调用记录…</p>}
      {page === null && <div className="flex items-center gap-2">
        <p role="status" className="text-muted">暂时无法读取调用记录。</p>
        <Button size="sm" variant="secondary" onClick={() => { setHistory(['']); setSelected(undefined); setReload(n => n+1); }}>重新读取</Button>
      </div>}
      {page && <>
        {page.matched > 0 && <p className="text-muted">最近的调用在前 · {page.start}–{page.end} / {page.matched} 次</p>}
        <NodeCallRows runId={runId} nodeId={nodeId} rows={page.rows} selected={selected} onSelect={setSelected} />
        {(history.length > 1 || page.next) && <div className="flex gap-2">
          <Button size="sm" variant="secondary" disabled={history.length < 2} onClick={() => {
            setSelected(undefined); setHistory(old => old.length > 1 ? old.slice(0,-1) : old);
          }}>上一页</Button>
          <Button size="sm" variant="secondary" disabled={!page.next} onClick={() => {
            if (page.next) { setSelected(undefined); setHistory(old => [...old, page.next!]); }
          }}>下一页</Button>
        </div>}
      </>}
    </div>}
  </details>;
}
