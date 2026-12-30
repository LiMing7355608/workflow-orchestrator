import { memo, type CSSProperties } from 'react';
import { Handle, Position, type Node, type NodeProps } from '@xyflow/react';
import { ArrowUpRight, ChevronDown, Files } from 'lucide-react';
import { cn } from '../../lib/cn';
import { formatDuration } from '../../lib/format';
import { displayNodeStatus, nodeStatusMeta, nodeTypeMeta } from '../../lib/workflow-meta';
import type { WorkflowNode } from '../../types/workflow';
import { nodeModel, modelSummary } from '../../lib/node-model';
import { ModelMark, ModelDisplay } from '../agents/ModelIdentity';
import { ReasoningStrength } from '../agents/ReasoningBadge';
import type { ModelGrants } from '../../types/agent';
import { AgentChip } from '../agents/AgentChip';
import { NodeTimes } from './TaskBreakdown';

export const NODE_WIDTH = 266;
export const NODE_HEIGHT = 124;
export const EXPANDED_HEIGHT = 258;
export const COMPACT_WIDTH = 234;
export const COMPACT_HEIGHT = 90;
export const PORT_SIZE = 6;
/** Fixed physical ports sit on the non-animated frame. Supply React Flow the
 * same local bounds before first paint and on each controlled drag update;
 * otherwise adopting a new userNode discards both DOM-measured handles. */
export function workflowPorts(width:number,height:number): NonNullable<WorkflowFlowNode['handles']> {
  const half=PORT_SIZE/2, x=width/2-half;
  return [
    {type:'target',position:Position.Top,x,y:-half,width:PORT_SIZE,height:PORT_SIZE},
    {type:'source',position:Position.Bottom,x,y:height-half,width:PORT_SIZE,height:PORT_SIZE},
  ];
}

export interface WorkflowNodeData extends Record<string, unknown> {
  node: WorkflowNode;
  grants?: ModelGrants;
  compact: boolean;
  expanded: boolean;
  onToggle: (id: string) => void;
  onInspect: (id: string) => void;
}

export type WorkflowFlowNode = Node<WorkflowNodeData, 'workflow'>;

export const WorkflowNodeCard = memo(function WorkflowNodeCard({ data, selected }: NodeProps<WorkflowFlowNode>) {
  const { node, compact, expanded, onToggle, onInspect } = data;
  const identity = nodeModel(node, data.grants);
  const summary = modelSummary(identity);
  const typeMeta = nodeTypeMeta[node.type];
  const state = displayNodeStatus(node);
  const statusMeta = nodeStatusMeta[state];
  const Icon = typeMeta.icon;
  const paths = node.delivery?.files.map((file) => file.path) ?? node.deliverables?.map((file) => file.path) ?? [];
  const height = expanded ? EXPANDED_HEIGHT : compact ? COMPACT_HEIGHT : NODE_HEIGHT;
  const width = compact ? COMPACT_WIDTH : NODE_WIDTH;

  return (
    <div data-state={state} data-selected={Boolean(selected)} data-expanded={expanded} data-compact={compact} data-node-type={node.type} className={cn('workflow-node relative rounded-xl border bg-surface shadow-sm transition-colors',
      selected ? 'border-accent ring-2 ring-accent/20' : 'border-line hover:border-line-strong',
      state === 'running' && !selected && 'border-accent/55',
    )} style={{ width, height, '--step-tint': typeMeta.color, '--workflow-port': PORT_SIZE+'px' } as CSSProperties}>
      <Handle type="target" position={Position.Top} className="!size-1.5 !border-0" />
      <div className="workflow-card-body flex h-full min-w-0 overflow-hidden flex-col gap-1 px-3 py-2">
        <div className="workflow-step-heading flex shrink-0 items-center gap-1.5">
          <span className="workflow-step-glyph" aria-hidden="true"><Icon className="size-3.5" /></span>
          <span className="workflow-step-kind text-[10px] font-semibold text-muted">{typeMeta.label}</span>
          <span className={cn('workflow-step-status ml-auto inline-flex shrink-0 items-center gap-1 text-[10px]', statusMeta.text)}>
            <span className={cn('size-1.5 rounded-full motion-reduce:animate-none', statusMeta.dot)} />{node.ownerReviewLabel??statusMeta.label}
          </span>
          <button type="button" onClick={(event) => { event.stopPropagation(); onToggle(node.id); }}
            aria-expanded={expanded} aria-label={expanded ? '收起 ' + node.title : '展开 ' + node.title}
            title={expanded ? '收起任务卡' : '展开任务卡'}
            className="workflow-step-toggle nodrag nopan -mr-1 grid size-6 shrink-0 place-items-center rounded text-muted hover:bg-subtle hover:text-accent focus-visible:ring-1 focus-visible:ring-accent">
            <ChevronDown className={cn('size-3.5 transition-transform motion-reduce:transition-none', !expanded && '-rotate-90')} />
          </button>
        </div>
        <p className={cn('workflow-step-title break-words text-[13px] font-semibold leading-4 text-ink', compact && !expanded ? 'truncate' : 'line-clamp-2')}
          title={node.title}>{node.title}</p>
        {(!compact || expanded) && <div className="graph-secondary flex items-center justify-between gap-2 text-[10px] text-muted">
          <AgentChip agentId={node.agentId} label={node.type === 'route' ? '编排器' : node.agent} className="min-w-0" iconClassName="size-3" />
          {node.durationMs !== undefined && <span className="shrink-0 tabular-nums">{formatDuration(node.durationMs)}</span>}
        </div>}
        {summary && <div className="flex min-w-0 shrink-0 items-center gap-1 rounded bg-accent-soft px-1.5 text-[11px] leading-5 text-accent"
          title={[node.agent, node.modelSlot, identity.model, summary].filter(Boolean).join(' · ')}>
          {identity.model && <ModelMark className="workflow-node-model-mark" raw={identity.model}/>}
          {node.modelSlot && <b className="shrink-0">{node.modelSlot}</b>}
          <span className="truncate font-medium"><ModelDisplay raw={identity.model}/></span>
          <span className="ml-auto inline-flex max-w-[52%] shrink-0 items-center gap-1">
            <ReasoningStrength level={identity.reasoning?.level} />
            <span className="truncate">思考 {identity.reasoning?.label ?? '未记录'}</span>
          </span>
        </div>}
        {expanded && <NodeTimes node={node} />}
        {expanded && <div className="mt-auto flex min-h-0 flex-col gap-1.5 border-t border-line pt-2">
          <p className="line-clamp-2 break-words text-[10px] leading-[13px] text-muted" title={node.failureReason ?? node.description}>{node.failureReason || node.description}</p>
          {paths.length > 0 && <p className="flex min-w-0 items-center gap-1.5 text-[10px] text-muted" title={paths.join(' · ')}>
            <Files className="size-3 shrink-0 text-accent" />
            <span className="truncate">{node.delivery ? '已落盘' : '计划交付'} · {paths[0]}</span>
            {paths.length > 1 && <span className="shrink-0">{paths.length} 项</span>}
          </p>}
          <button type="button" onClick={(event) => { event.stopPropagation(); onInspect(node.id); }}
            className="nodrag nopan flex min-h-6 w-fit shrink-0 items-center gap-1 rounded px-1 text-[11px] font-medium text-accent hover:bg-accent-soft focus-visible:ring-1 focus-visible:ring-accent">
            <ArrowUpRight className="size-3" />查看详情和记录
          </button>
        </div>}
      </div>
      <Handle type="source" position={Position.Bottom} className="!size-1.5 !border-0" />
    </div>
  );
});
