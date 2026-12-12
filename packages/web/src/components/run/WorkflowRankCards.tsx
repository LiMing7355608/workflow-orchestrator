import { ArrowDown, ArrowRight, Focus, GitBranch, Maximize2, Minimize2, Pause, Play } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { displayNodeStatus, nodeStatusMeta, nodeTypeMeta } from '../../lib/workflow-meta';
import type { WorkflowRunDetail } from '../../types/workflow';
import { Button } from '../ui/Button';
import { layoutTopology, topologyKey } from './workflow-graph-model';

export function WorkflowRankCards({ run, onInspectNode, onCanvas }: {
  run: WorkflowRunDetail; onInspectNode: (id: string) => void; onCanvas: () => void;
}) {
  const [selected, setSelected] = useState<string>();
  const [pause, setPause] = useState(false);
  const [full, setFull] = useState(false);
  const refs = useRef(new Map<string, HTMLButtonElement>());
  const shape = useMemo(() => topologyKey(run.nodes, run.edges), [run.nodes, run.edges]);
  const rankIds = useMemo(() => {
    const ranks = new Map<number, Array<{ id: string; x: number }>>();
    for (const [id, { x, y }] of layoutTopology(shape, {})) {
      const group = ranks.get(y) ?? [];
      group.push({ id, x });
      ranks.set(y, group);
    }
    return [...ranks].sort(([a], [b]) => a - b).map(([, row]) => row.sort((a, b) => a.x - b.x).map(({ id }) => id));
  }, [shape]);
  const nodes = useMemo(() => new Map(run.nodes.map(n => [n.id, n])), [run.nodes]);
  const active = run.nodes.filter(n => n.status === 'running');
  const current = (selected && nodes.get(selected)) || active[0] || run.nodes[0];
  const incoming = new Set(current?.dependsOn ?? []);
  const outgoing = new Set<string>();
  for (const edge of run.edges) {
    if (edge.target === current?.id) incoming.add(edge.source);
    if (edge.source === current?.id) outgoing.add(edge.target);
  }
  for (const node of run.nodes) if (current && node.dependsOn.includes(current.id)) outgoing.add(node.id);
  useEffect(() => {
    if (!full) return;
    const exit = (event: KeyboardEvent) => { if (event.key === 'Escape') setFull(false); };
    window.addEventListener('keydown', exit); return () => window.removeEventListener('keydown', exit);
  }, [full]);
  function go(id: string) {
    const element = refs.current.get(id);
    if (!element) return;
    setSelected(id);
    element.focus({ preventScroll: true });
    element.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
  }
  function renderRelation(id: string) {
    const node = nodes.get(id);
    return <li key={id}>{node ? <button type="button" onClick={() => go(id)} title={node.title}>
      <span>{node.title}</span><ArrowRight size={13} />
    </button> : <span className="text-muted">{id} · 节点未载入</span>}</li>;
  }
  const running = run.status === 'running';
  return <section className={'workflow-rank-board' + (full ? ' workflow-rank-full' : '')}
    aria-label="分层卡片编排图" data-motion={running && !pause ? 'active' : 'paused'}>
    <header className="workflow-graph-header workflow-rank-header">
      <div className="workflow-graph-caption"><span className="workflow-graph-sign"><GitBranch size={15} aria-hidden="true" /></span><strong>任务依赖</strong></div>
      <span className="workflow-rank-count">{run.nodes.length} 项任务 · {rankIds.length} 层</span>
      <div className="workflow-rank-tools">
        {active[0] && <Button size="sm" variant="ghost" onClick={() => go(active[0]!.id)}><Focus size={14} />定位运行中</Button>}
        {active.length > 0 && <Button size="icon" variant="ghost" aria-label="暂停节点动效" aria-pressed={pause}
          onClick={() => setPause(v => !v)}>{pause ? <Play size={15} /> : <Pause size={15} />}</Button>}
        <Button size="icon" variant="ghost" aria-label={full ? '退出全屏卡片' : '全屏卡片'} onClick={() => setFull(v => !v)}>
          {full ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
        </Button>
        <Button size="sm" variant="secondary" onClick={onCanvas}>切换到连线图<ArrowRight size={14} /></Button>
      </div>
    </header>
    <div className="workflow-rank-body">
      <div className="workflow-rank-scroll" aria-label="按依赖层排列的任务" tabIndex={0}>
        {rankIds.map((ids, index) => <section className="workflow-rank-layer" aria-label={'依赖层 ' + (index + 1)} key={index}>
          <header><span>{String(index + 1).padStart(2, '0')}</span><strong>依赖层 {index + 1}</strong>
            {index > 0 && <ArrowDown size={13} aria-hidden="true" />}</header>
          <ul className="workflow-rank-strip" aria-label={'第 ' + (index + 1) + ' 层任务'} tabIndex={0}>
            {ids.map(id => {
              const node = nodes.get(id)!;
              const state = displayNodeStatus(node);
              const meta = nodeStatusMeta[state];
              const type = nodeTypeMeta[node.type];
              const Icon = type.icon;
              const relation = current?.id === id ? 'selected' : incoming.has(id) ? 'upstream' : outgoing.has(id) ? 'downstream' : undefined;
              return <li key={id}><button type="button" ref={el => { if (el) refs.current.set(id, el); else refs.current.delete(id); }}
                className="workflow-rank-card" style={{ '--step-tint': type.color } as CSSProperties} data-state={state}
                data-relation={relation} data-workflow-node-id={id} aria-pressed={current?.id === id} title={node.title}
                onClick={() => setSelected(id)} onDoubleClick={() => onInspectNode(id)}>
                <span className="workflow-rank-card-meta"><span><Icon size={14} />{type.label}</span><span className={meta.text}>{meta.label}</span></span>
                <strong>{node.title}</strong>
                <span className="workflow-rank-card-tail">{relation === 'upstream' ? '直接前置' : relation === 'downstream' ? '直接下游' : node.agent || '未分配'}</span>
              </button></li>;
            })}
          </ul>
        </section>)}
        {!rankIds.length && <p className="p-5 text-sm text-muted">暂无可显示的任务。</p>}
      </div>
      {current && <aside className="workflow-rank-detail" aria-label="当前节点的直接依赖">
        <span className="workflow-rank-detail-label">任务关系</span>
        <h3 title={current.title}>{current.title}</h3>
        <Button size="sm" variant="secondary" onClick={() => onInspectNode(current.id)}>查看任务详情<ArrowRight size={13} /></Button>
        {([['直接前置', incoming], ['直接下游', outgoing]] as const).map(([label, set]) =>
          <section key={current.id + label} aria-label={label}><h4>{label}<span>{set.size}</span></h4>
            {set.size ? <><ul>{[...set].slice(0,4).map(renderRelation)}</ul>
              {set.size > 4 && <details className="workflow-rank-more"><summary>其余 {set.size - 4} 项</summary>
                <ul>{[...set].slice(4).map(renderRelation)}</ul>
              </details>}</> : <p>无</p>}
          </section>)}
      </aside>}
    </div>
  </section>;
}
