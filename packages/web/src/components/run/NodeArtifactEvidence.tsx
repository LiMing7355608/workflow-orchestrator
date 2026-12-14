import { ClipboardCheck, FileText } from 'lucide-react';
import { checkLabels as operationLabels } from './AcceptanceCaseEditor';
import type { AcceptanceCase, ArtifactExpectation, ArtifactGate, ArtifactVerification, WorkflowNode } from '../../types/workflow';
import { formatDateTime, formatFileSize } from '../../lib/format';
import { Badge, type BadgeTone } from '../ui/Badge';

type State = 'passed' | 'failed' | 'unavailable' | 'unverified' | 'pending' | 'stale';
const labels: Record<State, { text: string; tone: BadgeTone }> = {
  passed: { text: '已通过配置的检查', tone: 'green' },
  failed: { text: '检查未通过', tone: 'red' },
  unavailable: { text: '证据不足', tone: 'amber' },
  unverified: { text: '未验证', tone: 'neutral' },
  pending: { text: '尚无检查结果', tone: 'neutral' },
  stale: { text: '旧版本凭证', tone: 'amber' },
};
const checkLabels = { passed: '通过', failed: '未通过', unavailable: '未能验证' };
const descriptions: Record<State,string> = {
  passed: '仅所列检查已通过。不能据此认定全部业务要求均已满足。',
  failed: '这次交付未满足已配置的规则。请按下方不符项修改并重新检查。',
  unavailable: '本次核对没有得到足够证据，不能据此放行。',
  unverified: '本次没有独立检查凭证。文件已生成或模型回复“通过”，都不代表验收通过。',
  pending: '本次已启用交付检查，但尚未取得凭证。',
  stale: '这份凭证针对其他提交或产物版本，不能作为当前交付的通过依据。',
};
const value = (v: unknown) => JSON.stringify(v);

export function readableReceipt(receipt: ArtifactVerification) {
  return typeof receipt.status === 'string' && Object.hasOwn(checkLabels, receipt.status) && Array.isArray(receipt.checks) &&
    receipt.checks.every(check => check && typeof check.path === 'string' &&
      typeof check.status === 'string' && Object.hasOwn(checkLabels, check.status) &&
      [check.reason, check.field, check.scenario].every(value => value === undefined || typeof value === 'string'));
}

export function matchingFieldCheck(receipt: ArtifactVerification | undefined, rule: AcceptanceCase | ArtifactExpectation) {
  if (!receipt || !readableReceipt(receipt)) return undefined;
  const found = receipt.checks.filter(c => c.path === rule.path && c.field === rule.field &&
    c.check === rule.check && c.expected === rule.equals &&
    c.scenario === ('scenario' in rule ? rule.scenario : undefined) &&
    c.blocking === ('blocking' in rule ? rule.blocking : undefined));
  return found?.length === 1 ? found[0] : undefined;
}

export function artifactEvidenceState(node: WorkflowNode, gate?: ArtifactGate, expectation?: ArtifactExpectation): State {
  const receipt = node.verification;
  const delivery = node.handoff?.observed.delivery ?? node.delivery;
  const commit = node.handoff?.observed.publishedCommit ?? node.publishedCommit;
  const expected = expectation?.nodeId === node.id ? expectation : undefined;
  const stale = Boolean((receipt?.commit && commit && receipt.commit !== commit)
    || (receipt?.revision && delivery && receipt.revision !== delivery.revision));
  if (stale || node.deliveryEvidence === 'stale') return 'stale';
  // The publication index checks all declared outputs and required cases.
  // Its result may veto a partial local pass, never promote a missing receipt.
  if (receipt && (!readableReceipt(receipt) || (receipt.status === 'passed' &&
      node.deliveryEvidence !== undefined && node.deliveryEvidence !== 'passed'))) return 'unavailable';
  // A pass for mere file presence does not cover a frozen business-field expectation.
  const fieldCheck = expected && matchingFieldCheck(receipt, expected);
  const incompletePass = receipt?.status === 'passed' && (node.status !== 'completed' || (gate && gate !== receipt.rule) ||
    !commit || !delivery?.revision || !receipt.commit || !receipt.revision || !receipt.checks.length ||
    receipt.checks.some(check => check.blocking !== false && check.status !== 'passed') ||
    (expected && (fieldCheck?.status !== 'passed' || fieldCheck.actual !== expected.equals)));
  return receipt ? (incompletePass ? 'unavailable' : receipt.status) : gate ? 'pending' : 'unverified';
}

export function NodeArtifactEvidence({ node, gate, expectation }: {
  node: WorkflowNode; gate?: ArtifactGate; expectation?: ArtifactExpectation;
}) {
  const receipt = node.verification;
  if (node.type !== 'implement' && !receipt) return null;
  const delivery = node.handoff?.observed.delivery ?? node.delivery;
  const expected = expectation?.nodeId === node.id ? expectation : undefined;
  const state = artifactEvidenceState(node, gate, expectation);
  const badge = labels[state];
  return <section aria-label="交付与验证" data-artifact-verification={state}
    className="rounded-xl border border-line bg-surface px-3.5 py-3 text-xs leading-5">
    <header className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="flex items-center gap-1.5 font-semibold text-ink"><ClipboardCheck className="size-4 text-accent" aria-hidden="true"/>交付与验证</h3>
      <Badge tone={badge.tone}>{badge.text}</Badge>
    </header>
    <p className="mt-2 flex items-center gap-1.5 text-muted"><FileText className="size-3.5 shrink-0" aria-hidden="true"/>
      {delivery ? '产物已保存' : node.recovery ? '已保存待验收草稿' : '暂无正式交付记录'}
      {delivery && <span>· {delivery.fileCount} 个文件</span>}
    </p>
    <p className="mt-1 text-ink">{descriptions[state]}</p>
    {expected && <p className="mt-2 break-words text-ink [overflow-wrap:anywhere]">约定结果：<code>{expected.path}</code> 的 <code>{expected.field}</code> 的{expected.check ? operationLabels[expected.check] : '值'}应等于 <code>{value(expected.equals)}</code>。</p>}
    {receipt && readableReceipt(receipt) && <details className="mt-2 border-t border-line pt-2" open={state==='failed' || state==='unavailable' || undefined}>
      <summary className="cursor-pointer font-medium text-accent">查看检查依据（{receipt.checks.length} 项）</summary>
      <div className="mt-2 space-y-2">
        <p className="text-muted">规则：交付凭证 v1{receipt.at && Number.isFinite(Date.parse(receipt.at)) &&
          <> · <time dateTime={receipt.at}>{formatDateTime(receipt.at)}</time></>}</p>
        {(receipt.commit || receipt.revision) && <dl className="grid gap-1 text-muted">
          {receipt.commit && <div><dt className="inline">核对提交：</dt><dd className="inline select-all break-all font-mono">{receipt.commit}</dd></div>}
          {receipt.revision && <div><dt className="inline">核对产物版本：</dt><dd className="inline select-all break-all font-mono">{receipt.revision}</dd></div>}
        </dl>}
        <ul className="space-y-1.5">{receipt.checks.map((c,i)=><li key={i} className="rounded-lg bg-subtle/60 px-2.5 py-1.5 [overflow-wrap:anywhere]">
          <p><strong className={c.status==='failed'?'text-danger':'text-ink'}>{checkLabels[c.status]}</strong>{c.path && <> · <code>{c.path}</code></>}</p>
          {c.scenario && <p>{c.scenario} · {c.blocking===false?'仅记录，不阻断':'未通过时阻断'}</p>}
          {c.field && <p>{c.check ? operationLabels[c.check] : '字段'} <code>{c.field}</code>{c.expected !== undefined && <> · 期望 <code>{value(c.expected)}</code></>}{c.actual !== undefined && <> · 实际 <code>{value(c.actual)}</code></>}</p>}
          <p className="text-muted">{c.reason}{typeof c.bytes === 'number' && <> · {formatFileSize(c.bytes)}</>}</p>
        </li>)}</ul>
      </div>
    </details>}
  </section>;
}
