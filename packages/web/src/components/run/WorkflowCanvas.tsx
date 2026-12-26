import {
  Background, BackgroundVariant, BaseEdge, MarkerType, MiniMap, ReactFlow, ReactFlowProvider,
  getNodesBounds, getBezierPath, getSmoothStepPath, getViewportForBounds, useReactFlow, useStore, type Edge, type EdgeProps, type EdgeTypes, type NodeTypes,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import './workflow-motion.css';
import { WorkflowSequence } from './WorkflowSequence';
import { shortcutIds, localChannels } from './workflow-readable-links';
import { ChevronRight, GitBranch, Expand, Focus, Maximize2, Minus, Pause, Play, Plus, Shrink, X } from 'lucide-react';
import { memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { hasActiveModal } from '../../lib/focus-trap';
import { cn } from '../../lib/cn';
import { canvasActivityLabel, canvasTargets, nextCanvasTarget, dependencyState, edgeMeta, prerequisitesFor, layoutTopology, topologyKey, selectionInk, structureInk, type DependencyState } from './workflow-graph-model';
import { bypassDependencyPath, crossingWindow, focusedDependencyPath, focusedRails, forwardDependencyCurve, railY, rankGap, sharedDependencyRails, type SharedRail } from './workflow-edge-geometry';
import { formatClock, formatDateTime } from '../../lib/format';
import { displayNodeStatus, nodeStatusMeta } from '../../lib/workflow-meta';
import type { WorkflowRunDetail } from '../../types/workflow';
import { Button } from '../ui/Button';
import { NodeTimes } from './TaskBreakdown';
import {
  COMPACT_HEIGHT, COMPACT_WIDTH, EXPANDED_HEIGHT, NODE_HEIGHT, NODE_WIDTH, WorkflowNodeCard, type WorkflowFlowNode,
} from './WorkflowNodeCard';

const nodeTypes = { workflow: WorkflowNodeCard } satisfies NodeTypes;
const flowOptions = { hideAttribution: true };
const zoomPercent = (state: { transform: [number, number, number] }) => Math.round(state.transform[2] * 100);
const minimalDetail = (state: { transform: [number, number, number] }) => state.transform[2] < 0.5;
function ZoomReadout({ reset }: { reset: () => void }) {
  const percent = useStore(zoomPercent);
  return <button type="button" onClick={reset} className="workflow-scale" aria-label="画布缩放比例" aria-description={`${percent}%，点击恢复原始大小`} title="恢复 100% 阅读大小">{percent}%</button>;
}
type DependencyEdge = Edge<{ state: DependencyState; ink: string; related: boolean; dim: boolean; moved: boolean; shortcut: boolean; rail?: SharedRail; detour?: { x:number; top:number; bottom:number } }, 'dependency'>;

function WorkflowDependency({ id, sourceX, sourceY, sourcePosition, targetX, targetY, targetPosition, data, markerEnd }: EdgeProps<DependencyEdge>) {
  const clipId = useId();
  const path = data?.moved
    ? getBezierPath({sourceX, sourceY, sourcePosition, targetX, targetY, targetPosition, curvature: .38})[0]
    : data?.detour !== undefined && targetY - sourceY > 54
    ? bypassDependencyPath(sourceX, sourceY, targetX, targetY, data.detour)
    : ((data?.related && sourcePosition === 'bottom' && targetPosition === 'top'
        ? focusedDependencyPath(sourceX, sourceY, targetX, targetY) : undefined)
      ?? forwardDependencyCurve(sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition)
      ?? getSmoothStepPath({ sourceX, sourceY, sourcePosition, targetX, targetY, targetPosition, borderRadius: 12 })[0]);
  const rail = data?.rail;
  const ink = { '--edge': data?.ink } as CSSProperties;
  if (rail) {
    const mid = railY(targetY);
    return <g className="workflow-dependency" style={ink} data-rail="true" data-related={data?.related} data-dim={data?.dim} data-state={data?.state}>
      <title>{data && edgeMeta[data.state].label}</title>
      {rail.span && <path className="workflow-dependency-base workflow-rail-spine" d={`M${sourceX+rail.span[0]},${mid} H${sourceX+rail.span[1]}`} />}
      {rail.from && <path className="workflow-dependency-base workflow-rail-from" d={`M${sourceX},${sourceY} V${mid}`} />}
      {rail.to && <path className="workflow-dependency-base workflow-rail-to" markerEnd={markerEnd} d={`M${targetX},${mid} V${targetY}`} />}
    </g>;
  }
  const crossing = !data?.related && crossingWindow(sourceY, targetY, data?.detour);
  const laneX = data?.detour?.x ?? sourceX;
  const left = Math.min(sourceX, targetX, laneX) - 4;
  const right = Math.max(sourceX, targetX, laneX) + 4;
  return <g className="workflow-dependency" style={ink} data-shortcut={data?.shortcut} data-state={data?.state} data-related={data?.related} data-dim={data?.dim} data-route={data?.detour !== undefined ? 'bypass' : 'adjacent'}>
    {crossing && <>
      <clipPath id={clipId}>
        <rect x={left} y={crossing.top} width={right - left} height={crossing.bottom - crossing.top} />
      </clipPath>
      <path aria-hidden="true" className="workflow-edge-knockout" clipPath={`url(#${clipId})`} d={path} />
    </>}
    {(!data?.related && data?.state === 'running') && <path aria-hidden="true" className="workflow-dependency-halo" d={path} />}
    <BaseEdge id={id} path={path} markerEnd={markerEnd} className="workflow-dependency-base" />
  </g>;
}

const edgeTypes = { dependency: memo(WorkflowDependency) } satisfies EdgeTypes;
const graphZoom = { minimum: 0.12, maximum: 1.7, fitMaximum: 1.1 };

interface WorkflowCanvasProps {
  run: WorkflowRunDetail;
  onInspectNode: (nodeId: string) => void;
  /** Node-scoped idea; never an edit/command endpoint. */
  onDiscuss?: (nodeId: string) => void;
}

export function WorkflowCanvas(props: WorkflowCanvasProps) {
  return <WorkflowView key={props.run.id} {...props} />;
}

function WorkflowView(props: WorkflowCanvasProps) {
  const [dependencies, setDependencies] = useState(true);
  const [pauseMotion, setPauseMotion] = useState(false);
  return dependencies ? <ReactFlowProvider key="dependencies"><Graph {...props} pauseMotion={pauseMotion}
    onToggleMotion={() => setPauseMotion(value => !value)} onSequence={() => setDependencies(false)} /></ReactFlowProvider>
    : <ReactFlowProvider key="sequence"><WorkflowSequence {...props} pauseMotion={pauseMotion}
        onDependencies={() => setDependencies(true)} /></ReactFlowProvider>;
}

function Graph({ run, onInspectNode, onDiscuss, onSequence, pauseMotion, onToggleMotion }: WorkflowCanvasProps & {
  onSequence: () => void; pauseMotion: boolean; onToggleMotion: () => void;
}) {
  const [selected, setSelected] = useState<string | null>(null);
  const [menu,setMenu]=useState<{id:string;x:number;y:number}>();
  const menuRef=useRef<HTMLDivElement>(null);
  useEffect(()=>{if(!menu)return;menuRef.current?.querySelector('button')?.focus();const dismiss=(e:PointerEvent)=>{if(!menuRef.current?.contains(e.target as HTMLElement))setMenu(undefined);};document.addEventListener('pointerdown',dismiss);return()=>document.removeEventListener('pointerdown',dismiss);},[menu]);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [compact, setCompact] = useState(run.nodes.length > 18);
  const [fullscreen, setFullscreen] = useState(false);
  const [moved, setMoved] = useState(new Map<string,{x:number;y:number}>());
  const [allLinks, setAllLinks] = useState(false);
  const [onlyRelated, setOnlyRelated] = useState(false);
  const viewport = useRef<HTMLDivElement>(null);
  const { setViewport, zoomIn, zoomOut, zoomTo, getViewport, getZoom } = useReactFlow<WorkflowFlowNode, DependencyEdge>();
  const minimal = useStore(minimalDetail);
  const [reducedMotion, setReducedMotion] = useState(() => window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  const motionOff = pauseMotion || reducedMotion;
  const manualView = useRef(false);
  const reveal = useRef<'nearest' | 'center'>();
  const inspector = useRef<HTMLElement>(null);
  useEffect(() => {
    const query = window.matchMedia('(prefers-reduced-motion: reduce)');
    const sync = () => setReducedMotion(query.matches);
    sync();
    query.addEventListener('change', sync);
    return () => query.removeEventListener('change', sync);
  }, []);
  useEffect(() => {
    if (!fullscreen) return;
    const exit = (event: KeyboardEvent) => { if (event.key === 'Escape' && !event.isComposing && event.keyCode !== 229 && !event.repeat && !event.defaultPrevented && !hasActiveModal()) setFullscreen(false); };
    window.addEventListener('keydown', exit);
    return () => window.removeEventListener('keydown', exit);
  }, [fullscreen]);


  const current = run.nodes.find((node) => node.id === selected);
  const { running, waiting_approval: waiting, failed, interrupted } = canvasTargets(run.nodes);
  const active = running[0] ?? waiting[0];
  const completed = run.nodes.filter((node) => node.status === 'completed').length;
  const byId = useMemo(() => new Map(run.nodes.map((node) => [node.id, node])), [run.nodes]);
  const neighbours = useMemo(() => {
    if (!current) return undefined;
    const before = new Set(current.dependsOn), after = new Set<string>();
    for (const e of run.edges) {
      if(e.target===current.id) before.add(e.source);
      if(e.source===current.id) after.add(e.target);
    }
    return { before:[...before], after:[...after] };
  }, [current,run.edges]);
  const prerequisites = current && prerequisitesFor(current.id, current.dependsOn, run.edges, byId);
  const shownIds = useMemo(() => {
    if (!onlyRelated || !current) return undefined;
    const ids = new Set([current.id]);
    const incoming = new Map<string, string[]>();
    const outgoing = new Map<string, string[]>();
    for (const { source, target } of run.edges) {
      incoming.set(target, [...(incoming.get(target) ?? []), source]);
      outgoing.set(source, [...(outgoing.get(source) ?? []), target]);
    }
    for (const group of [incoming, outgoing]) {
      const seen = new Set<string>([current.id]);
      const queue = [current.id];
      for (let index = 0; index < queue.length; index += 1) {
        for (const id of group.get(queue[index]!) ?? []) {
          if (seen.has(id)) continue;
          seen.add(id);
          ids.add(id);
          queue.push(id);
        }
      }
    }
    return ids;
  }, [current, onlyRelated, run.edges]);

  const nodes = shownIds ? run.nodes.filter((node) => shownIds.has(node.id)) : run.nodes;
  const edges = shownIds ? run.edges.filter((edge) => shownIds.has(edge.source) && shownIds.has(edge.target)) : run.edges;
  const compactHeight = compact ? COMPACT_HEIGHT : NODE_HEIGHT;
  const width = compact ? COMPACT_WIDTH : NODE_WIDTH;
  const toggle = useCallback((id: string) => {
    reveal.current = 'nearest';
    manualView.current = true;
    setSelected(id);
    setExpanded((previous) => previous === id ? null : id);
  }, []);
  function jumpTo(group: typeof running) {
    const target = nextCanvasTarget(group, selected);
    if (!target) return;
    locate(target.id, true);
  }
  function locate(id: string, restore = false) {
    if (!byId.has(id)) return;
    if (restore) setOnlyRelated(false);
    if (expanded !== id) setExpanded(null);
    manualView.current = true;
    reveal.current = 'center';
    setSelected(id);
    // Locating the only item twice still recentres after a manual pan.
    if (selected === id && !(restore && onlyRelated)) revealSelected();
  }

  const shape = useMemo(() => topologyKey(nodes, edges), [nodes, edges]);
  const shortcuts = useMemo(() => {
    const [ids, pairs] = JSON.parse(shape) as [string[], Array<[string,string]>];
    return shortcutIds(ids,pairs.map(([source,target])=>({ source,target,id:JSON.stringify([source,target]) })));
  }, [shape]);
  const drawable = useMemo(() => allLinks ? edges : edges.filter(e =>
    !shortcuts.has(JSON.stringify([e.source,e.target]))
  ), [allLinks,edges,selected,shortcuts]);
  const layout = useMemo(() => layoutTopology(shape, {
      nodeWidth: width, nodeHeight: compactHeight, horizontalGap: 36, verticalGap: rankGap,
      heightByNode: expanded ? new Map([[expanded, EXPANDED_HEIGHT]]) : undefined,
  }), [shape, width, compactHeight, expanded]);
  const positions = useMemo(()=>new Map([...layout].map(([id,pos])=>[id,moved.get(id)??byId.get(id)?.position??pos])),[layout,byId,moved]);
  const flowNodes = useMemo<WorkflowFlowNode[]>(() => {
    return nodes.map((node) => ({
      id: node.id, type: 'workflow', position: positions.get(node.id) ?? { x: 0, y: 0 },
      width, height: expanded === node.id ? EXPANDED_HEIGHT : compactHeight,
      data: { node, grants: run.modelGrants, compact, expanded: expanded === node.id, onToggle: toggle, onInspect: onInspectNode },
      selected: node.id === selected,
      draggable: true,
      ariaLabel: node.title + ' · ' + nodeStatusMeta[displayNodeStatus(node)].label,
    }));
  }, [nodes, run.modelGrants, positions, width, compactHeight, expanded, compact, selected, toggle, onInspectNode]);

  const currentBounds = useMemo(() => getNodesBounds([...positions].map(([id, position]) => ({
    id, position, width, height: id === expanded ? EXPANDED_HEIGHT : compactHeight, data: {},
  }))), [positions, width, compactHeight, expanded]);
  const outerRoutes = useMemo(() => localChannels(drawable, positions, width, compactHeight, expanded, EXPANDED_HEIGHT),
    [drawable, positions, width, compactHeight, expanded]);
  const fit = useCallback((overview = false) => {
    const panel = viewport.current;
    if (!panel?.clientWidth || !panel.clientHeight || !currentBounds.width || !currentBounds.height) return;
    const bounds = outerRoutes.size ? { ...currentBounds, x: currentBounds.x - 46, width: currentBounds.width + 92 } : currentBounds;
    const transform = getViewportForBounds(bounds, panel.clientWidth, panel.clientHeight,
      graphZoom.minimum, graphZoom.fitMaximum, 0.12);
    const displayWidth = panel.clientWidth - 48;
    const readingZoom = currentBounds.width <= (width * 3 + 100)
      ? Math.min(1, Math.max(.68, displayWidth / bounds.width)) : .92;
    if (!overview && transform.zoom < readingZoom) {
      void setViewport({
        zoom: readingZoom,
        x: panel.clientWidth / 2 - (currentBounds.x + currentBounds.width / 2) * readingZoom,
        y: 24 - currentBounds.y * readingZoom,
      });
    } else void setViewport(transform);
  }, [setViewport, currentBounds, outerRoutes.size, width]);

  const latestFit = useRef(fit);
  useLayoutEffect(() => { latestFit.current = fit; }, [fit]);
  const fitAfterChange = () => { manualView.current = false; requestAnimationFrame(() => latestFit.current()); };
  // Read after the card expansion and the responsive inspector have both
  // settled. Do not follow live updates or undo a user's manual pan.
  function revealSelected() {
    const mode = reveal.current;
    const panel = viewport.current;
    const position = selected && positions.get(selected);
    if (!mode || !panel || !position || !panel.clientWidth || !panel.clientHeight) return;
    reveal.current = undefined;
    const view = getViewport();
    const height = selected === expanded ? EXPANDED_HEIGHT : compactHeight;
    const overlay = inspector.current;
    const inset = overlay && getComputedStyle(overlay).position === 'absolute' ? overlay.offsetWidth + 24 : 0;
    const space = panel.clientWidth - inset;
    const x = position.x * view.zoom + view.x;
    const y = position.y * view.zoom + view.y;
    if (mode === 'nearest' && x >= 8 && y >= 8 && x + width * view.zoom <= space - 8 &&
      y + height * view.zoom <= panel.clientHeight - 8) return;
    const preferred = mode === 'center' ? Math.min(1.2, Math.max(getZoom(), .72)) : view.zoom;
    const zoom = Math.max(graphZoom.minimum, Math.min(preferred, (space - 16) / width, (panel.clientHeight - 16) / height));
    void setViewport({
      zoom, x: space / 2 - (position.x + width / 2) * zoom,
      y: panel.clientHeight / 2 - (position.y + height / 2) * zoom,
    }, {duration: motionOff ? 0 : 170});
  }
  useLayoutEffect(() => { revealSelected(); }, [selected, expanded, onlyRelated, positions]);

  useEffect(() => {
    if (!viewport.current) return;
    const observer = new ResizeObserver(() => { if (!manualView.current) fit(); });
    observer.observe(viewport.current);
    return () => observer.disconnect();
  }, [fit]);

  const flowEdges = useMemo<DependencyEdge[]>(() => {
    const focusId = selected ?? active?.id;
    const logical = drawable.map<DependencyEdge>((edge) => {
    const source = byId.get(edge.source);
    const target = byId.get(edge.target);
    const related = Boolean(focusId && (edge.source === focusId || edge.target === focusId));
    const state = dependencyState(source && displayNodeStatus(source), target && displayNodeStatus(target));
    const ink = related ? selectionInk : allLinks || state === 'running' ? edgeMeta[state].color : structureInk;
    return {
      ...edge, type: 'dependency', data: { state, ink, related, shortcut: shortcuts.has(JSON.stringify([edge.source,edge.target])),
        moved: moved.has(edge.source) || moved.has(edge.target),
        detour: moved.has(edge.source) || moved.has(edge.target) ? undefined : outerRoutes.get(edge.id), dim: Boolean(focusId && !related && state !== 'running' && !onlyRelated) },
      markerEnd: { type: MarkerType.Arrow, color: ink, width: 10, height: 10, markerUnits: 'userSpaceOnUse', strokeWidth: 1.45 },
      ariaLabel: (source?.title ?? edge.source) + ' → ' + (target?.title ?? edge.target) + '：' + edgeMeta[state].label,
      zIndex: related ? 2 : state === 'running' ? 1 : 0, selectable: false,
    };
    });
    // A virtualised off-screen edge cannot own a rail shared by visible siblings.
    if (moved.size || allLinks || run.nodes.length > 80) return logical;
    const focused = focusId
      ? focusedRails(logical.map(e => ({id:e.id, source:e.source, target:e.target, detour:e.data?.detour})), focusId, positions)
      : undefined;
    // A selection should not turn every other fork back into a spray of
    // curves. Keep unrelated ranks bundled, never mix the two ink layers.
    const reserved = new Set(logical.filter(e => e.data?.related && !e.data.detour).map(e => positions.get(e.target)?.y));
    const context = logical.filter(e => !e.data?.related && !e.data?.detour && !reserved.has(positions.get(e.target)?.y));
    const rails = sharedDependencyRails(context.map(e=>({id:e.id, source:e.source, target:e.target, state:e.data!.state})),positions,!allLinks);
    focused?.forEach((rail, id) => rails.set(id, rail));
    return logical.map(e=> e.data?.detour === undefined && rails.has(e.id) ? {...e, data:{...e.data!, rail:rails.get(e.id)}} : e);
  }, [drawable, byId, selected, onlyRelated, positions, active?.id, outerRoutes, allLinks, run.nodes.length, moved, shortcuts]);
  const visibleStates = useMemo(() => new Set(flowEdges.map(e => e.data!.state)), [flowEdges]);

  return <section className={cn('workflow-canvas rounded-2xl border border-line bg-surface relative flex h-full min-h-0 w-full flex-col overflow-hidden', fullscreen && 'fixed inset-0 z-40')} data-fullscreen={fullscreen}
    data-links={allLinks ? 'all' : 'structure'} data-motion={motionOff || run.status !== 'running' ? 'paused' : 'active'} data-detail={minimal ? 'minimal' : 'normal'} aria-label="编排图">
    {menu&&<div ref={menuRef} role="menu" aria-label="节点快捷操作" className="canvas-context-menu" style={{left:Math.max(0,Math.min(menu.x,window.innerWidth-180)),top:Math.max(0,Math.min(menu.y,window.innerHeight-360))}} onKeyDown={e=>{
      if(e.key==='Escape'){e.preventDefault();setMenu(undefined);return;}
      const buttons=[...e.currentTarget.querySelectorAll('button')],idx=buttons.indexOf(document.activeElement as HTMLButtonElement);
      if(e.key==='ArrowDown'||e.key==='ArrowUp'){e.preventDefault();buttons[(idx+(e.key==='ArrowDown'?1:-1)+buttons.length)%buttons.length]?.focus();}
    }}>{onDiscuss && run.status !== 'completed' && <button role="menuitem" type="button" onClick={()=>{onDiscuss(menu.id);setMenu(undefined);}}>向编排器汇报想法</button>}
      <button role="menuitem" onClick={()=>{onInspectNode(menu.id);setMenu(undefined);}}>节点详情</button></div>}
    <div className="workflow-graph-header">
      <div className="workflow-graph-readout" aria-label="任务图状态">
        <div className="workflow-graph-caption"><GitBranch size={15} aria-hidden="true"/><strong>任务依赖图</strong></div>
        <span className="workflow-graph-activity" data-tone={run.status === 'failed' ? 'failed' : run.status === 'paused' ? 'paused' : waiting.length ? 'waiting' : running.length ? 'running' : 'idle'} role="status" aria-live="polite">
          <i aria-hidden="true"/>{canvasActivityLabel(run.status, running.length, waiting.length) ||
            (run.nodes.some(n => n.status === 'failed') ? '存在失败节点' : run.nodes.length === 0 ? '暂无节点' : completed === run.nodes.length ? '已完成' : '等待调度')}
        </span>
        <span className="workflow-graph-count" title="已完成节点数 / 节点总数"><span>已完成</span><b>{completed}/{run.nodes.length}</b></span>
        {run.updatedAt && <time dateTime={run.updatedAt} title={formatDateTime(run.updatedAt)} className="workflow-graph-updated">更新 {formatClock(run.updatedAt)}</time>}
      </div>
      {[...visibleStates].filter(state => state !== 'pending' && state !== 'passed').map(state => (
        <span key={state} data-legend-state={state} className="workflow-graph-legend inline-flex items-center gap-1 whitespace-nowrap text-[10px] text-muted">
          <i aria-hidden="true" className="w-4 border-t-2" style={{ borderColor: edgeMeta[state].color, borderStyle: state === 'running' || state === 'failed' ? 'solid none none' : 'dashed none none' }} />
          {edgeMeta[state].label}
        </span>
      ))}
      <div className="workflow-line-switch" role="group" aria-label="依赖线显示方式">
        <button type="button" aria-label="返回流程顺序" onClick={onSequence}>任务顺序</button>
        <button type="button" aria-pressed={!allLinks} aria-label="显示结构连线" onClick={() => setAllLinks(false)}
          title="显示主流程，隐藏可经其他节点到达的依赖">实线流程</button>
        <button type="button" aria-pressed={allLinks} aria-label="显示全部依赖" onClick={() => setAllLinks(true)} title="叠加跨级依赖虚线">全部依赖 · 虚线</button>
        {moved.size > 0 && <button type="button" onClick={()=>{setMoved(new Map());fitAfterChange();}}>恢复布局</button>}
      </div>
      <span
        className="workflow-link-count"
        title={'当前绘制 ' + drawable.length + ' 条 / 本视图共 ' + edges.length + ' 条依赖线' +
          (drawable.length < edges.length ? '；部分依赖线因简化显示已折叠，切到「全部依赖」可展开' : '')}
      >
        依赖线 {drawable.length}/{edges.length}{drawable.length < edges.length ? '（折叠）' : ''}
      </span>
      {running.length > 0 && <Button type="button" variant="ghost" size="sm" className="h-6 px-1.5 text-accent" onClick={() => jumpTo(running)}
        title={running.length > 1 ? '依次定位 ' + running.length + ' 个运行中节点' : '定位运行中节点'}>
        <Focus className="size-3.5" aria-hidden="true" />定位运行中节点
      </Button>}
      {waiting.length > 0 && <Button type="button" variant="ghost" size="sm" className="h-6 px-1.5 text-amber-800" onClick={() => jumpTo(waiting)}
        title={waiting.length > 1 ? '依次定位各待审批节点，不执行审批' : '仅定位，不执行审批'}>
        <Focus className="size-3.5" aria-hidden="true" />定位待审批节点
      </Button>}
      {failed.length > 0 && <Button type="button" variant="ghost" size="sm" className="h-6 px-1.5 text-danger"
        onClick={() => jumpTo(failed)} title="依次定位失败节点，不会重跑">
        <Focus className="size-3.5" aria-hidden="true" />定位失败 · {failed.length}
      </Button>}
      {interrupted.length > 0 && <Button type="button" variant="ghost" size="sm" className="h-6 px-1.5 text-amber-800"
        onClick={() => jumpTo(interrupted)} title="依次定位已停止节点，不会恢复执行">
        <Focus className="size-3.5" aria-hidden="true" />定位已停止 · {interrupted.length}
      </Button>}
    </div>
    <div className="workflow-stage-layout">
    <div ref={viewport} className="workflow-graph-stage relative min-h-0 min-w-0 flex-1">
      <ReactFlow<WorkflowFlowNode, DependencyEdge>
        nodes={flowNodes} edges={flowEdges} nodeTypes={nodeTypes} edgeTypes={edgeTypes}
        onNodeClick={(_, node) => { reveal.current = 'nearest'; manualView.current = true; setSelected(node.id); if (expanded !== node.id) setExpanded(null); }}
        onNodeContextMenu={(event,node)=>{event.preventDefault();setSelected(node.id);setMenu({id:node.id,x:event.clientX,y:event.clientY});setExpanded(null);}}
        onNodeDoubleClick={(_, node) => onInspectNode(node.id)}
        onKeyDown={(event) => {
          if (event.target instanceof HTMLElement && event.target.closest('button, input, select, textarea')) return;
          const id = event.target instanceof HTMLElement ? event.target.closest<HTMLElement>('.react-flow__node')?.dataset.id : undefined;
          if (event.key === 'Enter' && id) { event.preventDefault(); toggle(id); }
        }}
        onPaneClick={() => { setSelected(null); setExpanded(null); setOnlyRelated(false); }}
        onMoveStart={(event) => { if (event) manualView.current = true; }}
        onInit={() => fit()} minZoom={graphZoom.minimum} maxZoom={graphZoom.maximum}
        onNodesChange={changes=>{
          const updates = changes.flatMap(change=>change.type==='position' && change.position
            ? [[change.id,change.position] as const] : []);
          if (!updates.length) return;
          manualView.current = true;
          setMoved(previous=>new Map([...previous,...updates]));
        }}
        nodeDragThreshold={4} nodesDraggable nodesConnectable={false} elementsSelectable
        proOptions={flowOptions}
        onlyRenderVisibleElements={run.nodes.length > 80}
      >
        <Background variant={BackgroundVariant.Dots} gap={24} size={0.7} color="#ccd7e5" />
        {run.nodes.length > 12 && !current && <MiniMap<WorkflowFlowNode> position="bottom-right" pannable zoomable
          nodeColor={(node) => nodeStatusMeta[displayNodeStatus(node.data.node)].color}
          className="workflow-minimap !m-3 !h-[96px] !w-[140px] overflow-hidden rounded-lg border border-line !bg-surface/90" />}
      </ReactFlow>
    </div>
    {current && <aside ref={inspector} className="workflow-selected-overlay" aria-label="已选节点与直接依赖">
          <div className="workflow-node-inspector min-w-0 rounded-xl border border-line bg-surface/95 px-3 py-2 shadow-sm">
            <p className="flex items-center gap-1.5 text-xs font-semibold text-ink">
              <span className="min-w-0 flex-1 truncate" title={current.title}>{current.title}</span>
              <Button size="icon" variant="ghost" className="size-6 shrink-0" aria-label="清除节点选择" onClick={() => { setSelected(null); setExpanded(null); setOnlyRelated(false); }}><X className="size-3.5" /></Button>
            </p>
            <p className="my-1.5 text-[11px] text-muted" aria-live="polite">{prerequisites && (prerequisites.total ? `前置完成 ${prerequisites.met}/${prerequisites.total}` + (prerequisites.stopped ? ` · ${prerequisites.stopped} 项失败或中断` : '') + (prerequisites.unknown ? ` · ${prerequisites.unknown} 项状态未知` : '') : '无前置依赖')} · {nodeStatusMeta[displayNodeStatus(current)].label}</p>
            {neighbours && <div className="workflow-neighbours">
              {([['直接前置',neighbours.before], ['直接下游',neighbours.after]] as const).map(([label, ids]) =>
                <section key={label} aria-label={label}>
                  <h4>{label}<span>{ids.length}</span></h4>
                  {ids.length ? <ul>{ids.map(id=><li key={id}>
                    <button type="button" disabled={!byId.has(id)} onClick={() => locate(id)} title={byId.get(id)?.title ?? id}>
                      {byId.get(id)?.title ?? id}
                    </button>
                  </li>)}</ul> : <small>无</small>}
                </section>)}
            </div>}
            <NodeTimes node={current} />
            <div className="mt-1.5 flex flex-wrap gap-1">
              {onDiscuss && run.status !== 'completed' && <Button size="sm" variant="primary" data-discuss-with-pm="" onClick={() => onDiscuss(current.id)}>向编排器汇报想法</Button>}
              <Button size="sm" variant="ghost" aria-pressed={onlyRelated} onClick={() => { setOnlyRelated(!onlyRelated); fitAfterChange(); }}>{onlyRelated ? '完整图' : '聚焦依赖链'}</Button>
              <Button size="sm" variant="secondary" onClick={() => onInspectNode(current.id)}>节点详情<ChevronRight className="size-3" /></Button>
            </div>
          </div>
    </aside>}
    </div>
    <div className="workflow-graph-footer"><div className="workflow-graph-tools" role="group" aria-label="编排图视图控制">
      <Button size="icon" variant="ghost" aria-label="缩小编排图" title="缩小" onClick={() => { manualView.current = true; void zoomOut({ duration: motionOff ? 0 : 120 }); }}><Minus className="size-4" /></Button>
      <ZoomReadout reset={() => { manualView.current = true; void zoomTo(1, { duration: motionOff ? 0 : 120 }); }} />
      <Button size="icon" variant="ghost" aria-label="放大编排图" title="放大" onClick={() => { manualView.current = true; void zoomIn({ duration: motionOff ? 0 : 120 }); }}><Plus className="size-4" /></Button>
      <Button size="icon" variant="ghost" aria-label="适应画布" title="适应画布" onClick={() => { manualView.current = true; fit(true); }}><Expand className="size-4" /></Button>
      <Button size="sm" variant="ghost" aria-pressed={compact} onClick={() => { setCompact(!compact); fitAfterChange(); }}>{compact ? '标准卡片' : '紧凑卡片'}</Button>
      <Button size="icon" variant="ghost" aria-label="暂停流动动画" aria-pressed={motionOff} disabled={reducedMotion}
        title={reducedMotion ? '系统已开启减少动态效果' : pauseMotion ? '恢复流动动画' : '暂停流动动画（不暂停任务）'}
        onClick={onToggleMotion}>{motionOff ? <Play className="size-4" /> : <Pause className="size-4" />}</Button>
      <Button size="icon" variant="ghost" aria-label={fullscreen ? '退出全屏编排图' : '全屏编排图'} title={fullscreen ? '退出全屏' : '全屏查看'} onClick={() => { setFullscreen(!fullscreen); }}>
        {fullscreen ? <Shrink className="size-4" /> : <Maximize2 className="size-4" />}
      </Button>
    </div><span className="workflow-graph-footnote">单击节点看前置与下游 · 双击打开记录</span></div>
  </section>;
}
