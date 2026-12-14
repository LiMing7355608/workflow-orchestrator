import { useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { ListChecks } from 'lucide-react';
import type { AcceptanceCase, ArtifactExpectation, ArtifactScalar, WorkflowNode, WorkflowRunDetail } from '../../types/workflow';
import { Badge } from '../ui/Badge';
import { checkLabels } from './AcceptanceCaseEditor';
import { artifactEvidenceState, matchingFieldCheck } from './NodeArtifactEvidence';

type Rule = AcceptanceCase | ArtifactExpectation;
const labels = {
  passed: '本版通过', failed: '本版未通过', rejected: '候选未通过', stale: '凭证已过期',
  unverified: '待核验', unassigned: '未分配', ambiguous: '归属不明',
} as const;
type Result = {
  state: keyof typeof labels;
  owner?: WorkflowNode;
  note: string;
  actual?: ArtifactScalar;
  commit?: string;
  revision?: string;
};

function assess(run: WorkflowRunDetail, rule: Rule): Result {
  // Mirror acceptanceCaseOwners: differently cased declarations and removals
  // also compete for ownership, but only an exact, non-removal can fulfil it.
  const owners = run.nodes.filter(n => n.type === 'implement' && ('nodeId' in rule
    ? n.id === rule.nodeId : n.deliverables?.some(d => d.path.toLowerCase() === rule.path.toLowerCase())));
  if (owners.length > 1) return { state: 'ambiguous', note: '多个节点声明了同一文件，无法唯一定位。' };
  const owner = owners[0];
  if (!owner?.deliverables?.some(d => d.path === rule.path && d.kind !== 'remove'))
    return { state: 'unassigned', note: '没有实现节点声明交付该文件，请核对文件路径与任务分工。' };
  const pending = (note: string): Result => ({ owner, state: 'unverified', note });
  const receipt = owner.verification;
  if (!receipt || !run.artifactGate || receipt.rule !== run.artifactGate)
    return pending('尚无对应规则的检查凭证。');
  const state = artifactEvidenceState(owner, run.artifactGate, run.artifactExpectation);
  if (state === 'stale') return { owner, state: 'stale', note: '提交或产物已变更，请重新核验。' };
  const { commit, revision } = receipt;
  if (!commit || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(commit) || !revision?.trim())
    return pending('缺少可核对的提交或产物版本。');
  const check = matchingFieldCheck(receipt, rule);
  if (!check) return pending('没有唯一匹配的检查记录，请核对规则和预期值。');
  if (check.status === 'unavailable') return pending(check.reason);
  if (owner.status === 'failed' && state === 'failed' && check.status === 'failed')
    return { owner, state: 'rejected', note: '这是未发布的候选结果。' + check.reason, actual: check.actual };
  if (owner.status !== 'completed' || state !== 'passed')
    return pending('尚未取得当前已交付版本的有效凭证。');
  const proof = { owner, commit, revision, actual: check.actual, note: check.reason };
  if (check.status === 'passed' && check.actual === rule.equals) return { ...proof, state: 'passed' };
  if (check.status === 'failed' && check.blocking === false) return { ...proof, state: 'failed' };
  return pending('检查结论与记录不一致，请查看节点凭证。');
}

export function acceptanceMatrix(run: WorkflowRunDetail) {
  const rules: Rule[] = [...(run.acceptanceCases ?? [])];
  if (run.artifactExpectation) rules.push(run.artifactExpectation);
  return rules.map(rule => ({ rule, ...assess(run, rule) }));
}

const filters = ['全部', '必过待处理', '仅记录待查'] as const;
const required = (rule: Rule) => !('blocking' in rule && rule.blocking === false);

export function groupAcceptanceRows(rows: ReturnType<typeof acceptanceMatrix>) {
  const open = rows.filter(row => row.state !== 'passed');
  return {
    全部: rows,
    必过待处理: open.filter(row => required(row.rule)),
    仅记录待查: open.filter(row => !required(row.rule)),
  };
}

export function AcceptanceMatrix({ run }: { run: WorkflowRunDetail }) {
  const [filter, setFilter] = useState<typeof filters[number]>('全部');
  const { state: routeState } = useLocation();
  const rows = acceptanceMatrix(run);
  if (!rows.length) return null;
  const groups = groupAcceptanceRows(rows);
  const visible = groups[filter];
  const passed = rows.filter(r => r.state === 'passed').length;
  return <details data-acceptance-matrix="" data-frozen-acceptance-cases="" className="rounded-xl border border-line bg-surface p-3">
    <summary className="cursor-pointer rounded text-sm font-semibold text-ink">
      <ListChecks className="mx-1 inline size-4 text-accent" aria-hidden="true" />验收用例总览
      <span className="ml-2 text-xs font-normal text-muted">本版通过 {passed} / {rows.length}</span>
    </summary>
    <p className="mt-2 text-xs leading-5 text-muted">按各节点的交付版本核对冻结的 JSON 规则。这里只汇总数据检查，不代表功能测试、整包复验或人工批准。</p>
    <div role="group" aria-label="筛选验收用例" className="mt-3 flex flex-wrap gap-1 text-xs">
      {filters.map(name => <button key={name} type="button" aria-pressed={filter === name}
        onClick={() => setFilter(name)}
        className="rounded-lg border border-transparent px-2 py-1.5 text-muted hover:text-ink aria-pressed:border-line aria-pressed:bg-surface aria-pressed:text-accent">
        {name} · {groups[name].length}
      </button>)}
    </div>
    {!visible.length && <p role="status" className="mt-3 text-xs text-muted">此筛选下暂无用例，选择“全部”查看完整清单。</p>}
    <ul key={filter} className="mt-2 divide-y divide-line text-xs leading-5">
      {visible.map(({ rule, owner, state, note, actual, commit, revision }, index) =>
        <li key={index} data-case-state={state} className="min-w-0 space-y-1 py-2.5 [overflow-wrap:anywhere]">
          <div className="flex flex-wrap items-center gap-2">
            <strong className="text-ink">{'scenario' in rule ? rule.scenario : '固定结果检查'}</strong>
            <span className="text-muted">{required(rule) ? '必过' : '仅记录'}</span>
            <Badge className="ml-auto" tone={state === 'passed' ? 'green' : state === 'failed' || state === 'rejected' ? 'red' : state === 'unverified' ? 'neutral' : 'amber'}>{labels[state]}</Badge>
          </div>
          <p><code>{rule.path}</code> · {rule.check ? checkLabels[rule.check] : '顶层字段'} <code>{rule.field}</code>
            {' · 预期 '}<code>{JSON.stringify(rule.equals)}</code>{actual !== undefined && <> · 实际 <code>{JSON.stringify(actual)}</code></>}</p>
          <div className="flex flex-wrap items-baseline justify-between gap-x-3 text-muted">
            <span>{note}</span>
            {owner && <Link data-case-owner="" className="text-accent underline" replace state={routeState}
              to={'?view=plan&deliveryNode=' + encodeURIComponent(owner.id)}>查看验收 · {owner.title}</Link>}
          </div>
          {commit && <details className="text-muted"><summary className="cursor-pointer">版本凭证 · {commit.slice(0, 8)}</summary>
            <p>提交 <code className="select-all">{commit}</code> · 产物 <code className="select-all">{revision}</code></p>
          </details>}
        </li>)}
    </ul>
  </details>;
}
