import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { startRunIteration } from '../../lib/api';
import type { WorkflowRunDetail } from '../../types/workflow';
import { Button } from '../ui/Button';

export function VersionIteration({ run }: { run: WorkflowRunDetail }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const navigate = useNavigate();
  return <section className="mx-4 my-2 rounded-lg border border-line p-3 text-sm">
    {run.iteration && <p>第 {run.iteration.generation} 代 · <Link className="underline" to={'/runs/' + encodeURIComponent(run.iteration.parentRunId)}>查看上一版</Link> · 基线 {run.iteration.baseCommit.slice(0, 12)}</p>}
    {run.status === 'completed' && <details><summary className="cursor-pointer">基于当前交付开发新版本</summary>
      <form className="mt-2 space-y-2" onSubmit={async e => {
        e.preventDefault(); if (busy || !text.trim()) return;
        setBusy(true); setError('');
        try { const next = await startRunIteration(run.id, text); navigate('/runs/' + encodeURIComponent(next.id)); }
        catch (e) { setError(e instanceof Error ? e.message : '创建迭代失败'); } finally { setBusy(false); }
      }}>
        <p>新运行从当前版本的 Git 交付开始，不修改旧记录；新计划须人工确认。</p>
        <textarea aria-label="新版本需求" required className="block w-full rounded border border-line p-2" value={text} onChange={e => setText(e.target.value)} placeholder="例如：保留已有筛选，在结果表增加 CSV 导出。" />
        {error && <p role="alert">{error}</p>}
        <Button type="submit" disabled={busy || !text.trim()}>{busy ? '正在创建…' : '创建迭代'}</Button>
      </form></details>}
  </section>;
}
