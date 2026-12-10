import { useState } from 'react';
import { FileCheck2 } from 'lucide-react';
import { Button } from '../ui/Button';

const statuses = {
  matched: '当前 ZIP 与生成时的指纹一致。',
  mismatch: '当前 ZIP 已和生成时的内容不一致，建议不要使用。',
  unrecorded: '这份旧交付没有生成时的指纹，无法核验；重新集成后会自动记录。',
  unavailable: '暂时无法读取或核对这一版 ZIP。',
  stale: '交付版本已更新，请对新版重新核对。',
  busy: '已有 ZIP 正在核对，请稍后再试。',
} as const;
type State = keyof typeof statuses;
type Display = { status: State; revision?: string; digest?: string; commit?: string; bytes?: number };

export function ArchiveIntegrityPanel({ runId, revision }: { runId: string; revision: string }) {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Display>();
  const [copied, setCopied] = useState(false);
  async function check() {
    setBusy(true);
    setCopied(false);
    setResult(undefined);
    try {
      const response = await fetch('/api/runs/' + encodeURIComponent(runId) + '/output-integrity?revision=' +
        encodeURIComponent(revision), { cache: 'no-store' });
      const value: Display = await response.json();
      if (!value || !Object.hasOwn(statuses, value.status)) throw new Error('unknown status');
      if (value.revision && value.revision !== revision) setResult({ status: 'stale' });
      else setResult(value);
    } catch {
      setResult({ status: 'unavailable' });
    } finally {
      setBusy(false);
    }
  }
  return <section aria-label="ZIP 完整性" data-archive-integrity={result?.status ?? 'unchecked'} className="rounded-xl border border-line bg-surface p-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="flex items-center gap-1.5 text-sm font-semibold"><FileCheck2 className="size-4 text-accent" />ZIP 完整性</h3>
      <div className="flex flex-wrap gap-2">
        <a className="inline-flex items-center rounded-lg border border-line px-2.5 text-xs text-accent hover:bg-subtle focus-visible:outline-accent"
          href={'/api/runs/' + encodeURIComponent(runId) + '/delivery-handoff?revision=' + encodeURIComponent(revision)}>
          导出交付交接单
        </a>
        <Button size="sm" variant="secondary" onClick={() => void check()} disabled={busy}>{busy ? '正在核对…' : '核对 ZIP 指纹'}</Button>
      </div>
    </div>
    <p className="mt-1 text-xs text-muted">比较当前 ZIP 与集成生成时的字节指纹，不解压、不运行代码，也不等同于功能验收。交接单仅导出版本和验收状态，不含对话、账号和本地路径。</p>
    {result && <p className={'mt-2 text-xs ' + (result.status === 'mismatch' ? 'text-danger' : 'text-muted')} role="status">{statuses[result.status]}</p>}
    {result?.status === 'matched' && result.digest && <div className="mt-2 text-xs text-muted">
      <p>集成提交 <code>{result.commit?.slice(0, 12)}</code> · {result.bytes?.toLocaleString()} 字节</p>
      <p className="mt-1 break-all">SHA-256 <code className="select-all">{result.digest}</code></p>
      <button className="mt-1 underline" type="button" onClick={() => void navigator.clipboard?.writeText(result.digest!).then(() => setCopied(true)).catch(() => setCopied(false))}>{copied ? '已复制' : '复制 SHA-256'}</button>
    </div>}
  </section>;
}
