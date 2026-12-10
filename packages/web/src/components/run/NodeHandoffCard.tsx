import { GitPullRequestArrow } from 'lucide-react';
import type { ReactNode } from 'react';
import type { WorkflowNode } from '../../types/workflow';

function Entries({ entries, empty }: { entries: readonly string[]; empty: string }) {
  return entries.length ? <ul className="space-y-1">{entries.map((entry,i) =>
    <li key={i} className="break-words [overflow-wrap:anywhere]">{entry}</li>)}</ul> : <p className="text-passive">{empty}</p>;
}

function Field({ title, children }: { title: string; children: ReactNode }) {
  return <div className="min-w-0"><dt className="mb-1 text-[11px] font-medium text-muted">{title}</dt>
    <dd className="text-xs leading-5 text-ink">{children}</dd></div>;
}

export function NodeHandoffCard({ node, dependencies, onSelectNode }: {
  node: WorkflowNode; dependencies: Array<{ id: string; title: string }>; onSelectNode: (id: string) => void;
}) {
  const h = node.handoff;
  if (!h) return <p data-handoff="absent" className="rounded-xl bg-subtle/45 px-3 py-2 text-[11px] text-muted">
    {node.startedAt || node.attempts > 0 ? '本次记录没有交接快照，不能从当前计划反推当时的输入或产物。' : '尚无交接快照；节点启动后可查看本轮约定。'}
  </p>;
  const delivery = h.observed.delivery;
  return <details data-handoff="recorded" className="rounded-xl border border-line bg-surface px-3.5 py-2.5">
    <summary className="cursor-pointer text-xs font-semibold text-ink">
      <GitPullRequestArrow aria-hidden="true" className="mx-1 inline size-3.5 text-accent" /> 节点交接
      <span className="ml-2 font-normal text-muted">{h.consumedInputs.length} 个上游版本 · {delivery ? '有产物记录' : '暂无产物记录'}</span>
    </summary>
    <dl className="mt-3 grid gap-3 border-t border-line pt-3 sm:grid-cols-2">
      <Field title="启动时约定的可写范围"><Entries entries={h.declared.writeFiles} empty="未声明文件范围" /></Field>
      <Field title="预期交付"><Entries entries={h.declared.deliverables.map(d => (d.kind === 'remove' ? '删除 ' : '') + d.path + (d.description ? ' · ' + d.description : ''))} empty="未声明交付项" /></Field>
      <Field title="实际采用的上游版本">{h.consumedInputs.length ? <ul>{h.consumedInputs.map(({nodeId,commit}) =>
        <li key={nodeId} className="break-words"><button type="button" onClick={() => onSelectNode(nodeId)} className="mr-2 text-accent underline">{dependencies.find(n=>n.id===nodeId)?.title ?? nodeId}</button>
          <code className="select-all break-all">{commit}</code></li>)}</ul> : '未记录上游版本'}</Field>
      <Field title="实际交付">{h.observed.publishedCommit && <p className="break-all">发布提交：<code>{h.observed.publishedCommit}</code></p>}
        {delivery ? <><p>产物版本：<code className="break-all">{delivery.revision}</code></p><Entries entries={[...delivery.files.map(f=>f.path+' · '+f.bytes+' B'), ...delivery.removed.map(f=>'已删除 '+f)]} empty="未记录文件变更" /></> : <p>暂无已保存的文件清单</p>}</Field>
      <Field title="验收要求"><Entries entries={h.declared.acceptance} empty="未声明验收标准" /></Field>
      <Field title="验收结果"><p>{node.verification ? '本轮已记录独立检查，适用规则和结果见「交付与验证」。' : '未记录独立测试结果。产物已保存或 Agent 回复均不代表验收通过。'}</p></Field>
    </dl>
  </details>;
}
