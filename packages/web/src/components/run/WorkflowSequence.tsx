import {
  Background, BackgroundVariant, Handle, Position, ReactFlow, PanOnScrollMode, useReactFlow,
  type Edge, type Node, type NodeProps, type NodeTypes,
} from '@xyflow/react';
import { ArrowDown, ChevronRight, Focus, GitBranch, ListTree, Maximize2 } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { displayNodeStatus, nodeStatusMeta, nodeTypeMeta } from '../../lib/workflow-meta';
import type { WorkflowNode, WorkflowRunDetail } from '../../types/workflow';
import { Button } from '../ui/Button';
import { canvasTargets, layoutTopology, nextCanvasTarget, topologyKey } from './workflow-graph-model';
import { AgentChip } from '../agents/AgentChip';
import { formatDuration } from '../../lib/format';
import './workflow-sequence.css';

const width = 326;
const height = 95;
type TaskCardData = { task: WorkflowNode; onInspect: (id: string) => void };
type TaskCardNode = Node<TaskCardData, 'taskCard'>;

function TaskCard({ data, selected }: NodeProps<TaskCardNode>) {
  const { task, onInspect } = data;
  const state = displayNodeStatus(task);
  const status = nodeStatusMeta[state];
  const type = nodeTypeMeta[task.type];
  const Icon = type.icon;
  return <article className="workflow-node workflow-sequence-card" data-state={state} data-selected={selected} style={{ '--step-tint': type.color } as CSSProperties}>
    <Handle type="target" position={Position.Top} isConnectable={false} />
    <button type="button" className="workflow-sequence-task nodrag nopan" data-sequence-task={task.id}
      aria-label={task.title + ' · ' + status.label + ' · 查看任务'} title={task.title} onClick={() => onInspect(task.id)}>
      <span className="workflow-sequence-meta"><span className="workflow-step-glyph"><Icon aria-hidden="true" size={13}/></span>
        <span className="workflow-sequence-kind">{type.label}</span>
        <span className={'workflow-sequence-status ' + status.text}>
          <i aria-hidden="true" style={{ backgroundColor: status.color }} />{status.label}
        </span><ChevronRight aria-hidden="true" size={14} />
      </span>
      <strong className="workflow-sequence-title">{task.title}</strong>
      <span className="workflow-sequence-agent"><AgentChip agentId={task.agentId} label={task.type === 'route' ? '编排器' : task.agent}
        className="min-w-0" iconClassName="size-3" />
        {task.durationMs !== undefined && <span>{formatDuration(task.durationMs)}</span>}
      </span>
    </button>
    <Handle type="source" position={Position.Bottom} isConnectable={false} />
  </article>;
}

const nodeTypes = { taskCard: TaskCard } satisfies NodeTypes;
const proOptions = { hideAttribution: true };
const targetKinds = ['running', 'waiting_approval', 'failed', 'interrupted'] as const;
export function WorkflowSequence({ run, onInspectNode, onDependencies, pauseMotion }: {
  run: WorkflowRunDetail; onInspectNode: (id: string) => void; onDependencies: () => void; pauseMotion: boolean;
}) {
  const surface = useRef<HTMLDivElement>(null);
  const manual = useRef(false);
  const { setViewport, fitView } = useReactFlow<TaskCardNode, Edge>();
  const shape = useMemo(() => topologyKey(run.nodes, run.edges), [run.nodes, run.edges]);
  const groups = useMemo(() => {
    const ranks = new Map<number, string[]>();
    for (const [id, { y }] of layoutTopology(shape, {})) {
      const rank = ranks.get(y) ?? [];
      rank.push(id);
      ranks.set(y, rank);
    }
    return [...ranks].sort(([a], [b]) => a - b).map(([, ids]) => ids);
  }, [shape]);
  const [target, setTarget] = useState<{ id: string; status: typeof targetKinds[number] }>();
  const { nodes, edges, targets } = useMemo(() => {
    const byId = new Map(run.nodes.map(node => [node.id, node]));
    const nodes = groups.flat().flatMap<TaskCardNode>((id,index) => {
      const task = byId.get(id);
      return task ? [{ id: task.id, type: 'taskCard', position: { x: 0, y: index * (height + 31) }, width, height,
        selected: task.id === target?.id && displayNodeStatus(task) === target.status,
        data: { task, onInspect: onInspectNode }, selectable: false, draggable: false, focusable: false }] : [];
    });
    const edges: Edge[] = nodes.slice(1).map((node,i) => ({
      id: 'sequence-' + i, source: nodes[i]!.id, target: node.id, type: 'straight',
      selectable: false, focusable: false, ariaLabel: '下一张任务卡（浏览顺序，不是依赖）', className: 'workflow-sequence-link',
    }));
    return { nodes, edges, targets: canvasTargets(nodes.map(node => node.data.task)) };
  }, [groups, run.nodes, onInspectNode, target]);
  const current = nodes.find(node => node.selected);

  function locate(y: number) {
    const size = surface.current;
    if (!size?.clientWidth) return;
    const zoom = Math.min(1, (size.clientWidth - 36) / width);
    if (zoom <= 0) return;
    void setViewport({ zoom, x: (size.clientWidth - width * zoom) / 2, y: 22 - y * zoom });
  }
  useEffect(() => {
    const size = surface.current;
    if (!size) return;
    const resize = new ResizeObserver(() => { if (!manual.current) locate(0); });
    resize.observe(size);
    return () => resize.disconnect();
  }, [setViewport]);

  return <section className="workflow-canvas workflow-sequence relative flex h-full min-h-0 w-full flex-col overflow-hidden"
    data-links="sequence" data-motion={!pauseMotion && run.status === 'running' ? 'active' : 'paused'} aria-label="编排图">
    <div className="workflow-graph-header workflow-sequence-header">
      <div className="workflow-graph-caption"><span className="workflow-graph-sign"><ListTree size={15} aria-hidden="true"/></span><strong>流程顺序</strong></div>
      <span className="workflow-sequence-count">{run.nodes.length} 项任务 · {run.nodes.filter(n => n.status === 'completed').length}/{run.nodes.length} 已完成</span>
      <div className="workflow-sequence-tools">
        {targetKinds.map(status => {
          const group = targets[status];
          const next = nextCanvasTarget(group, current?.id ?? null);
          if (!next) return null;
          const index = group.findIndex(task => task.id === current?.id);
          const label = nodeStatusMeta[status].label;
          return <Button key={status} type="button" size="sm" variant="ghost" data-sequence-locate={status}
            title={'仅定位，不执行操作。下一项：' + next.title}
            aria-label={'定位' + label + '节点，共 ' + group.length + ' 项，下一项：' + next.title}
            onClick={() => {
              const row = nodes.find(node => node.id === next.id);
              if (!row) return;
              manual.current = true;
              setTarget({ id: row.id, status });
              locate(row.position.y);
            }}>
            <Focus size={14} aria-hidden="true" />{label}
            <span className="tabular-nums">{index >= 0 && group.length > 1 ? (index + 1) + '/' : ''}{group.length}</span>
          </Button>;
        })}
        <span className="sr-only" role="status">{current && '已定位：' + current.data.task.title}</span>
        <Button size="sm" variant="secondary" aria-label="返回流程图" onClick={onDependencies}><GitBranch size={14} />返回流程图</Button>
      </div>
    </div>
    <div className="workflow-graph-stage relative min-h-0 min-w-0 flex-1" ref={surface}>
      {nodes.length ? <ReactFlow<TaskCardNode, Edge> nodes={nodes} edges={edges} nodeTypes={nodeTypes} onInit={() => locate(0)}
        onMoveStart={event => { if (event) manual.current = true; }}
        panOnScroll panOnScrollMode={PanOnScrollMode.Vertical} zoomOnScroll={false} zoomOnDoubleClick={false}
        nodesDraggable={false} nodesConnectable={false} elementsSelectable={false} minZoom={.12} maxZoom={1.5}
        proOptions={proOptions} onlyRenderVisibleElements={nodes.length > 80}>
        <Background variant={BackgroundVariant.Dots} gap={24} size={.7} color="#c9d3e2" />
      </ReactFlow> : <p className="p-6 text-sm text-muted">暂无流程节点</p>}
    </div>
    <div className="workflow-graph-footer workflow-sequence-footer">
      <div className="workflow-graph-tools" role="group" aria-label="流程画布视图控制">
        <Button size="sm" variant="ghost" onClick={() => { manual.current = false; setTarget(undefined); locate(0); }}>回到起点</Button>
        <Button size="icon" variant="ghost" aria-label="适应流程画布" onClick={() => { manual.current = true; void fitView({ padding: .12 }); }}>
          <Maximize2 size={15} />
        </Button>
      </div>
      <span className="workflow-graph-footnote"><ArrowDown size={12} />向下滚动 · 连线仅表示浏览顺序</span>
    </div>
  </section>;
}
