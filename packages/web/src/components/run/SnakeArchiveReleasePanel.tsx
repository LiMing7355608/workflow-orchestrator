import { ShieldCheck } from 'lucide-react';
import { useState } from 'react';
import type { BlackboardView } from '../../types/operations';
import { Button } from '../ui/Button';

type Gate = NonNullable<BlackboardView['releaseGate']>;

export function SnakeArchiveReleasePanel({ runId, gate, reload }: { runId: string; gate: Gate; reload: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const enabled = gate.status !== 'disabled';
  async function apply() {
    setBusy(true);
    setError('');
    try {
      const response = await fetch('/api/runs/' + encodeURIComponent(runId) + '/snake-archive-release', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: enabled ? 'verify' : 'enable' }),
      });
      const data = await response.json().catch(() => null);
      if (!response.ok) throw new Error(data?.message ?? '固定归档核对未完成。');
      reload();
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return <details className="rounded-xl border border-line bg-surface p-3" open={enabled}>
    <summary className="cursor-pointer text-sm font-semibold"><ShieldCheck className="mr-1.5 inline size-4 text-accent" />tcs2 固定归档发布核验</summary>
    <div className="mt-2 space-y-2 text-xs text-muted">
      <p>只接受已通过 Edge 行为检查的原版 tcs2 ZIP。启用后对此运行持续生效：凭据缺失或 ZIP 有改动时，不可在应用内下载。不会执行 ZIP 内代码，不影响 Git 合并或本地文件。</p>
      <p role="status" className={gate.status === 'passed' ? 'font-medium text-emerald-700' : enabled ? 'font-medium text-warning' : ''}>{gate.message}</p>
      {gate.binding && <dl className="grid grid-cols-[auto_1fr] gap-x-2 gap-y-1 break-all">
        <dt>集成提交</dt><dd><code>{gate.binding.commit}</code></dd>
        <dt>交付版本</dt><dd><code>{gate.binding.revision}</code></dd>
        <dt>整包 SHA-256</dt><dd><code>{gate.binding.zipSha256}</code></dd>
      </dl>}
      {gate.checks && <details><summary className="cursor-pointer">原始浏览器证据 · {gate.checks.length} 项通过</summary>
        <ul className="mt-1 list-disc space-y-0.5 pl-5">{gate.checks.map(check => <li key={check}>{check}</li>)}</ul>
        <p className="mt-1 break-all">5 个浏览器输入的指纹：<code>{gate.browserSnapshotSha256}</code></p>
      </details>}
      {error && <p role="alert" className="text-danger">{error}</p>}
      <Button size="sm" variant="secondary" disabled={busy} onClick={() => void apply()}>
        {busy ? '正在处理…' : enabled ? '核对固定证据' : '启用归档下载门槛'}
      </Button>
    </div>
  </details>;
}
