import { useEffect, useRef, useState } from 'react';
import { GitCompareArrows } from 'lucide-react';
import { Badge } from '../ui/Badge';
import { Button } from '../ui/Button';

type Observation = { over: boolean; score: string };
type Row = { name: string; expected: Observation; original: Observation; control: Observation | null;
  result: 'unchanged' | 'regressed' | 'unverified' | 'original-failed' };
type Evidence = {
  profile: string; browser: string; source: 'recorded-browser-run'; archiveMatchedAt: string;
  binding: { commit: string; revision: string; zipSha256: string };
  originalSnapshotSha256: string; controlSnapshotSha256: string; rows: Row[];
};

const labels = { unchanged: '均通过', regressed: '退化', unverified: '未验证', 'original-failed': '原版未通过' };
const describe = (value: Observation | null) => value ? `${value.score} 分 · ${value.over ? '已结束' : '未结束'}` : '前置用例失败，未继续执行';

export function FixedBehaviorEvidence({ evidence }: { evidence: Evidence }) {
  return <>
    <ul className="space-y-1.5">
      {evidence.rows.map(row => <li key={row.name}>
        <details className="rounded-lg border border-line px-3 py-2 text-xs">
          <summary className="cursor-pointer">
            {row.name}{' '}
            <Badge tone={row.result === 'regressed' || row.result === 'original-failed' ? 'red' : row.result === 'unverified' ? 'amber' : 'green'}>{labels[row.result]}</Badge>
          </summary>
          <dl className="mt-2 grid gap-1.5 sm:grid-cols-3">
            <div><dt className="text-muted">预期</dt><dd>{describe(row.expected)}</dd></div>
            <div><dt className="text-muted">原版实测</dt><dd>{describe(row.original)}</dd></div>
            <div><dt className="text-muted">故障对照实测</dt><dd>{describe(row.control)}</dd></div>
          </dl>
        </details>
      </li>)}
    </ul>
    <details className="text-xs text-muted">
      <summary className="cursor-pointer">核验依据 · {evidence.browser} · {evidence.profile}</summary>
      <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-2 gap-y-1 [overflow-wrap:anywhere]">
        <dt>行为证据</dt><dd>历史浏览器实测，本次未运行浏览器</dd>
        <dt>原版归档核对时间</dt><dd><time dateTime={evidence.archiveMatchedAt}>{new Date(evidence.archiveMatchedAt).toLocaleString()}</time></dd>
        <dt>集成提交</dt><dd><code>{evidence.binding.commit}</code></dd>
        <dt>原版产物</dt><dd><code>{evidence.binding.revision}</code></dd>
        <dt>原版 ZIP 指纹</dt><dd><code>{evidence.binding.zipSha256}</code></dd>
        <dt>原版浏览器输入</dt><dd><code>{evidence.originalSnapshotSha256}</code></dd>
        <dt>故障对照输入</dt><dd><code>{evidence.controlSnapshotSha256}</code></dd>
      </dl>
    </details>
  </>;
}

export function FixedBehaviorComparison({ runId, revision }: { runId: string; revision: string }) {
  const [state, setState] = useState<'idle' | 'loading' | 'unavailable'>('idle');
  const [evidence, setEvidence] = useState<Evidence>();
  const request = useRef<AbortController>();
  useEffect(() => () => request.current?.abort(), []);
  async function load() {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setState('loading');
    setEvidence(undefined);
    try {
      const response = await fetch('/api/runs/' + encodeURIComponent(runId) +
        '/fixed-behavior-comparison?revision=' + encodeURIComponent(revision), { signal: controller.signal, cache: 'no-store' });
      if (!response.ok) throw new Error('unavailable');
      const result: Evidence = await response.json();
      if (result.source !== 'recorded-browser-run' || result.binding.revision !== revision || !result.rows.length) throw new Error('stale evidence');
      if (controller.signal.aborted) return;
      setEvidence(result);
      setState('idle');
    } catch {
      if (!controller.signal.aborted) setState('unavailable');
    }
  }
  return <section data-fixed-behavior-comparison className="space-y-2 rounded-xl border border-line bg-subtle/60 p-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="text-sm font-semibold"><GitCompareArrows className="mr-1.5 inline size-4 text-accent" aria-hidden="true" />行为回归 · tcs2 固定试点</h3>
      <Button size="sm" variant="secondary" disabled={state === 'loading'} onClick={() => void load()}>
        {state === 'loading' ? '正在核对…' : evidence ? '重新核对原版' : '对照原版与故障版'}
      </Button>
    </div>
    <p className="text-xs text-muted">两组证据来自同一套独立浏览器用例。故障版仅是测试对照，不是已发布版本；点击只核对原版指纹并读取记录，不执行项目代码。</p>
    {state === 'unavailable' && <p role="status" className="text-xs text-warning">未验证：当前 ZIP、交付版本或提交无法匹配固定案例，或服务暂不可用。</p>}
    {evidence && <FixedBehaviorEvidence evidence={evidence}/>}
  </section>;
}
