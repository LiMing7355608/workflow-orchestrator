import { ArrowDown, GitBranch } from 'lucide-react';
import type { WorkflowNode, WorkflowRunDetail } from '../../types/workflow';
import { displayNodeStatus, nodeStatusMeta, nodeTypeMeta } from '../../lib/workflow-meta';
import { Badge } from '../ui/Badge';

export function NodeSubDAG({ node, run, onSelectNode }: {
  node: WorkflowNode; run: WorkflowRunDetail; onSelectNode: (id: string) => void;
}) {
  const incoming = new Set([...node.dependsOn, ...run.edges.filter((edge) => edge.target === node.id).map(({ source }) => source)]);
  const outgoing = new Set(run.edges.filter((edge) => edge.source === node.id).map(({ target }) => target));
  const regions = [
    { label: '上游依赖', nodes: run.nodes.filter((entry) => incoming.has(entry.id)), empty: '无上游依赖' },
    { label: '当前节点', nodes: [node], empty: '' },
    { label: '下游任务', nodes: run.nodes.filter((entry) => outgoing.has(entry.id) || entry.dependsOn.includes(node.id)), empty: '无下游任务' },
  ];

  return <section className="node-dependencies rounded-studio border border-line bg-surface p-3 sm:p-4" aria-label="节点依赖图">
    <h3 className="mb-3 flex items-center gap-2 text-xs font-semibold text-ink">
      <GitBranch aria-hidden="true" className="size-4 text-accent" />节点依赖
    </h3>
    <ol className="node-dependencies-flow">
      {regions.map((region, index) => <li key={region.label} className="node-dependencies-region">
        {index > 0 && <ArrowDown className="node-dependencies-connector" aria-hidden="true" />}
        <h4 className="text-[11px] font-medium text-muted">{region.label}</h4>
        {region.nodes.length ? <ul className="space-y-1.5">
          {region.nodes.map((entry) => {
            const content = <>
              <span className="block font-medium text-ink [overflow-wrap:anywhere]">{entry.title}</span>
              <span className="mt-1 flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] text-muted">{nodeTypeMeta[entry.type].label}</span>
                <Badge tone={entry.status === 'completed' ? 'green' : entry.status === 'failed' ? 'red' :
                  entry.status === 'waiting_approval' ? 'amber' : entry.status === 'running' ? 'blue' : 'neutral'}>
                  {nodeStatusMeta[displayNodeStatus(entry)].label}
                </Badge>
              </span>
            </>;
            return <li key={entry.id} className="min-w-0">
              {entry.id === node.id ? <div className="node-dependencies-card bg-accent-soft" aria-current="true">{content}</div> :
                <button type="button" className="node-dependencies-card hover:bg-accent-soft" onClick={() => onSelectNode(entry.id)}>{content}</button>}
            </li>;
          })}
        </ul> : <p className="node-dependencies-card text-muted">{region.empty}</p>}
      </li>)}
    </ol>
  </section>;
}
