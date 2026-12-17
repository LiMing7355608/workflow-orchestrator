import { useEffect, useRef, useState } from 'react';
import { GitCompareArrows } from 'lucide-react';
import { Badge } from '../ui/Badge';
import { Button } from '../ui/Button';

type Observation = { over: boolean; score: string };
type Row = { name: string; expected: Observation; original: Observation; control: Observation | null;
  result: 'unchanged' | 'regressed' | 'unverified' | 'original-failed' };
type LiveReceipt = {
  schema: 'workflow-browser-evidence/v1';
  source: 'fresh-windows-edge';
  binding: { commit: string; revision: string; zipSha256: string };
  profile: string; finishedAt: string;
  status: 'passed' | 'failed' | 'unavailable';
  observations: Array<{variant: 'original' | 'intentionally-no-wall-end'; snapshotSha256: string;
    status: 'passed' | 'failed' | 'unavailable';
    checks: Array<{name: string; expected: Observation; actual: Observation; status: 'passed' | 'failed'}>}>;
  humanApproval: 'unchanged';
};

type Evidence = {
  profile: string; browser: string; source: 'recorded-browser-run'; archiveMatchedAt: string;
  binding: { commit: string; revision: string; zipSha256: string };
  originalSnapshotSha256: string; controlSnapshotSha256: string; rows: Row[];
  live?: LiveReceipt;
};

const checkNames = ['开始时为 0 分且未结束', '吃到固定食物后得 10 分', '撞墙结束并保留分数',
  '结束后继续推进或按方向键不会改变分数', '重新开始后计分归零'];
const liveLabels = { passed: '原版 5 项通过 · 故障对照正确被拦截', failed: '原版未通过', unavailable: '未取得可验证的行为结果' };

export function LiveBrowserEvidence({ receipt }: { receipt: LiveReceipt }) {
  return <div className="space-y-1.5 rounded-lg border border-line px-3 py-2 text-xs" data-live-browser-evidence={receipt.status}>
    <p role="status"><strong>{receipt.status === 'unavailable' ? '本次浏览器复验' : '本次浏览器实测'}</strong> · {liveLabels[receipt.status]}</p>
    <p className="text-muted">这是固定行为用例的结果，不代表整包功能通过，不替代人工审批。</p>
    <details className="text-muted"><summary className="cursor-pointer">查看实测依据</summary>
      <p>完成时间 <time dateTime={receipt.finishedAt}>{new Date(receipt.finishedAt).toLocaleString()}</time></p>
      <p className="[overflow-wrap:anywhere]">交付版本 <code>{receipt.binding.revision}</code></p>
      <p className="[overflow-wrap:anywhere]">集成提交 <code>{receipt.binding.commit}</code></p>
      <p className="[overflow-wrap:anywhere]">ZIP 指纹 <code>{receipt.binding.zipSha256}</code></p>
      {receipt.observations.map(observation => <div key={observation.variant} className="mt-2">
        <p className="font-medium text-ink">{observation.variant === 'original' ? '原版' : '故障对照'}{observation.status === 'unavailable' ? ' · 未验证' : ''}</p>
        <ul className="space-y-1">
          {checkNames.map((name, index) => {
            const check = observation.checks[index];
            return <li key={name}>{name} · {check ? (check.status === 'passed' ? '通过' : '未通过') +
              ' · 预期 ' + describe(check.expected) + ' · 实测 ' + describe(check.actual) : '未执行'}</li>;
          })}
        </ul>
      </div>)}
    </details>
  </div>;
}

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
  const [live, setLive] = useState<LiveReceipt>();
  const [liveState, setLiveState] = useState<'idle' | 'running' | 'unavailable'>('idle');
  const liveRequest = useRef<AbortController>();
  const request = useRef<AbortController>();
  useEffect(() => () => { request.current?.abort(); liveRequest.current?.abort(); }, []);
  const comparisonUrl = '/api/runs/' + encodeURIComponent(runId) +
    '/fixed-behavior-comparison?revision=' + encodeURIComponent(revision);
  function isCurrentLive(result: LiveReceipt) {
    return result.schema === 'workflow-browser-evidence/v1' && result.source === 'fresh-windows-edge' &&
      result.binding.revision === revision;
  }
  async function runLive() {
    if (liveRequest.current) return;
    const controller = new AbortController();
    liveRequest.current = controller;
    setLiveState('running'); setState('idle'); setLive(undefined); setEvidence(undefined);
    try {
      const response = await fetch(comparisonUrl, { method: 'POST', signal: controller.signal,
        headers: { 'Content-Type': 'application/json' }, body: '{}', cache: 'no-store' });
      if (!response.ok) throw new Error('unavailable');
      const result: LiveReceipt = await response.json();
      if (!isCurrentLive(result)) throw new Error('stale');
      if (!controller.signal.aborted) { setLive(result); setLiveState('idle'); }
    } catch {
      if (!controller.signal.aborted) setLiveState('unavailable');
    } finally {
      if (liveRequest.current === controller) liveRequest.current = undefined;
    }
  }
  async function load() {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setState('loading');
    setEvidence(undefined); setLive(undefined); setLiveState('idle');
    try {
      const response = await fetch(comparisonUrl, { signal: controller.signal, cache: 'no-store' });
      if (!response.ok) throw new Error('unavailable');
      const result: Evidence = await response.json();
      if (result.source !== 'recorded-browser-run' || result.binding.revision !== revision || !result.rows.length) throw new Error('stale evidence');
      if (controller.signal.aborted) return;
      setEvidence(result);
      if (result.live && isCurrentLive(result.live)) setLive(result.live);
      setState('idle');
    } catch {
      if (!controller.signal.aborted) setState('unavailable');
    }
  }
  return <section data-fixed-behavior-comparison className="space-y-2 rounded-xl border border-line bg-subtle/60 p-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="text-sm font-semibold"><GitCompareArrows className="mr-1.5 inline size-4 text-accent" aria-hidden="true" />行为回归 · tcs2 固定试点</h3>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="secondary" disabled={state === 'loading' || liveState === 'running'} onClick={() => void load()}>
          {state === 'loading' ? '正在核对…' : '查看历史对照'}
        </Button>
        <Button size="sm" variant="secondary" disabled={state === 'loading' || liveState === 'running'} onClick={() => void runLive()}>
          {liveState === 'running' ? '浏览器复验中…' : '运行浏览器复验'}
        </Button>
      </div>
    </div>
    <p className="text-xs text-muted">只复验指纹固定的原版 ZIP，使用独立的浏览器配置（Windows Edge 或 macOS Chrome / Edge）。故障对照只在内存中生成；不会执行其他交付物，也不会更改审批。实测记录仅在当前服务进程内保留。</p>
    {state === 'unavailable' && <p role="status" className="text-xs text-warning">未验证：当前 ZIP、交付版本或提交无法匹配固定案例，或服务暂不可用。</p>}
    {liveState === 'running' && <p role="status" className="text-xs text-muted">正在独立运行原版及故障对照…</p>}
    {liveState === 'unavailable' && <p role="status" className="text-xs text-warning">未验证：归档不匹配，或已有复验正在执行。</p>}
    {live && <LiveBrowserEvidence receipt={live} />}
    {evidence && <FixedBehaviorEvidence evidence={evidence}/>}
  </section>;
}
