import { ChevronRight, MessageSquare, Pause, Search, ArrowUp, ScrollText } from 'lucide-react';
import { useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { getRunEventConnection, watchRunEventConnection, type RunEventConnection } from '../../lib/api';
import { compactOutput } from '../../lib/agent-output';
import { formatDateTime } from '../../lib/format';
import { displayNodeStatus, nodeStatusMeta } from '../../lib/workflow-meta';
import type { WorkflowEvent, WorkflowNode } from '../../types/workflow';
import { Badge } from '../ui/Badge';
import { Button } from '../ui/Button';
import { EmptyState } from '../ui/EmptyState';
import { Segmented } from '../ui/Segmented';
import { AgentReply } from './AgentReply';
import { toolFields, toolSummary } from './event-display';
import { ToolEventRow } from './ToolEventRow';

type EventFilter = 'all' | WorkflowEvent['type'];
const initialConnection = (): RunEventConnection => 'idle';
const connectionLabel: Record<Exclude<RunEventConnection, 'idle'>, string> = {
  connecting: '连接事件流', syncing: '同步事件中', live: '实时接收', reconnecting: '正在重连', unavailable: '实时连接不可用',
};
const typeLabels: Record<WorkflowEvent['type'], string> = {
  stage: '阶段', agent: 'Agent', review: '审查', approval: '审批', system: '系统',
};
const options: Array<{ value: EventFilter; label: string }> = [
  { value: 'all', label: '全部' },
  ...Object.entries(typeLabels).map(([value, label]) => ({ value: value as WorkflowEvent['type'], label })),
];

function eventLabel(event: WorkflowEvent): string {
  switch (event.kind) {
    case 'tool': return toolSummary(event);
    case 'thinking': return '未展示';
    case 'summary': return '模型公开摘要';
    case 'result': return '返回结果';
    case 'status': return '客户端状态';
    case 'usage': return '调用用量';
    case 'session': return '会话信息';
    case 'error': return '执行错误';
    case 'text': return 'Agent 消息';
    default: return typeLabels[event.type];
  }
}

function compact(event: WorkflowEvent) {
  if (!event.kind || event.kind === 'text' || event.kind === 'summary' || event.kind === 'result' || event.kind === 'status' || event.kind === 'error') return event.message.replace(/\s+/g, ' ').slice(0, 104);
  return eventLabel(event);
}

// Only index public fields. A failed tool is an event, not a verdict on the run.
export function filterPublicEvents(events: WorkflowEvent[], nodes: ReadonlyMap<string, Pick<WorkflowNode, 'title' | 'agent'>>,
  filter: EventFilter, query: string, issuesOnly: boolean, toolsOnly = false) {
  const term = query.trim().toLowerCase();
  let issueCount = 0;
  const matched = events.filter(event => {
    if (event.kind === 'thinking' || event.kind === 'session') return false;
    if ((toolsOnly && event.kind !== 'tool') || (filter !== 'all' && event.type !== filter)) return false;
    if (term) {
      const node = event.nodeId ? nodes.get(event.nodeId) : undefined;
      const fields = [event.nodeId, node?.title, event.agent ?? node?.agent, eventLabel(event),
        event.kind === 'tool' ? toolFields(event).map(f => f.label + ' ' + f.value).join(' · ') : event.message];
      if (!fields.some(field => field?.toLowerCase().includes(term))) return false;
    }
    const issue = event.kind === 'error' || event.toolPhase === 'tool_failed' ||
      event.lifecycle === 'node.failed' || event.lifecycle === 'node.interrupted';
    if (issue) issueCount++;
    return !issuesOnly || issue;
  });
  return { matched, issueCount };
}

interface EventGroup {
  id: string;
  node?: WorkflowNode;
  entries: WorkflowEvent[];
}

function EventConnection() {
  const connection = useSyncExternalStore(watchRunEventConnection, getRunEventConnection, initialConnection);
  return connection !== 'idle' && <span data-event-connection={connection} role="status"
    className="inline-flex items-center gap-1.5 rounded-md border border-line bg-subtle/40 px-1.5 py-0.5">
    <i aria-hidden="true" className={'size-1.5 rounded-full '+(connection === 'live' ? 'bg-emerald-600' :
      connection === 'unavailable' ? 'bg-red-600' : connection === 'reconnecting' ? 'bg-amber-600' : 'bg-slate-400')} />
    {connectionLabel[connection]}
  </span>;
}

export function EventStream({ events, nodes = [], onSelectNode, replay = false }: {
  replay?: boolean;
  events: WorkflowEvent[];
  nodes?: WorkflowNode[];
  onSelectNode?: (nodeId: string) => void;
}) {
  const [filter, setFilter] = useState<EventFilter>('all');
  const [query, setQuery] = useState('');
  const [issuesOnly, setIssuesOnly] = useState(false);
  const [toolsOnly, setToolsOnly] = useState(false);
  const filtered = filter !== 'all' || query.trim() !== '' || issuesOnly || toolsOnly;
  const [limits, setLimits] = useState<Record<string, number>>({});
  const viewport = useRef<HTMLDivElement>(null);
  // Freeze the *view*, never the subscription. The owning run continues to
  // reconcile new frames and reconnects, and resume always takes that version.
  const [snapshot, setSnapshot] = useState<{ events: WorkflowEvent[]; nodes: WorkflowNode[] } | null>(null);
  const visibleEvents = snapshot?.events ?? events;
  const visibleNodes = snapshot?.nodes ?? nodes;
  const pause = () => setSnapshot(previous => previous ?? { events, nodes });
  const resume = () => {
    setSnapshot(null);
    if (viewport.current) viewport.current.scrollTop = 0;
  };
  const toTop = () => { if (viewport.current) viewport.current.scrollTop = 0; };
  const clear = () => { setFilter('all'); setQuery(''); setIssuesOnly(false); setToolsOnly(false); toTop(); };
  const publicEvents = useMemo(() => compactOutput(visibleEvents.filter(e => e.kind !== 'thinking' && e.kind !== 'session'), 'message'), [visibleEvents]);
  const byId = useMemo(() => new Map(visibleNodes.map(node => [node.id, node])), [visibleNodes]);
  const { groups, count, issueCount } = useMemo(() => {
    const { matched, issueCount } = filterPublicEvents(publicEvents, byId, filter, query, issuesOnly, toolsOnly);
    const grouped = new Map<string, EventGroup>();
    for (const event of matched.reverse().sort((left, right) => right.at.localeCompare(left.at))) {
      const key = event.nodeId ? 'node:' + event.nodeId : event.agent || event.kind ? 'planner' : 'run';
      const group = grouped.get(key) ?? { id: key, node: event.nodeId ? byId.get(event.nodeId) : undefined, entries: [] };
      group.entries.push(event);
      grouped.set(key, group);
    }
    return { groups: [...grouped.values()], count: matched.length, issueCount };
  }, [publicEvents, byId, filter, query, issuesOnly, toolsOnly]);

  return <div className="flex h-full min-h-0 flex-col bg-canvas">
    <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-line bg-surface px-4 py-2.5">
      <h2 className="sr-only">事件流</h2>
      <div className="max-w-full overflow-x-auto"><Segmented options={options} value={filter} onChange={next => {
        setFilter(next);
        if (viewport.current) viewport.current.scrollTop = 0;
      }} ariaLabel="按事件类型筛选" /></div>
      <div className="flex flex-wrap items-center gap-2 text-xs tabular-nums text-muted">
        <span>{groups.length} 组 · {count} 条事件</span>
        {replay ? <span>示例回放</span> : <EventConnection />}
        {snapshot && <span role="status">已暂停跟随</span>}
        {!replay && <Button type="button" size="sm" variant="secondary" disabled={!snapshot && !count}
          title={snapshot ? '回到顶部，显示最新事件' : '仅暂停列表更新，不会暂停运行'}
          onClick={snapshot ? resume : pause}>
          {snapshot ? <ArrowUp aria-hidden="true" className="size-3.5" /> : <Pause aria-hidden="true" className="size-3.5" />}
          {snapshot ? '回到最新' : '暂停跟随'}
        </Button>}
      </div>
      <div className="flex w-full min-w-0 flex-wrap items-center gap-2">
        <label className="flex h-8 min-w-0 flex-1 basis-40 items-center gap-2 rounded-lg border border-line bg-subtle/40 px-2.5 focus-within:border-accent">
          <Search className="size-3.5 shrink-0 text-muted" aria-hidden="true" />
          <input type="search" data-event-search aria-label="搜索当前事件" autoComplete="off" spellCheck={false}
            className="min-w-0 flex-1 bg-transparent text-xs text-ink outline-none" placeholder="搜索节点、Agent、指令前缀或消息"
            value={query} onChange={e => { setQuery(e.target.value); toTop(); }} />
        </label>
        <Button type="button" data-event-tools aria-pressed={toolsOnly} size="sm" variant={toolsOnly ? 'primary' : 'secondary'}
          title="仅看工具事件，可按工具名或公开的指令前缀搜索" onClick={() => { setToolsOnly(!toolsOnly); toTop(); }}>
          仅工具
        </Button>
        <Button type="button" data-event-issues aria-pressed={issuesOnly} size="sm" variant={issuesOnly ? 'primary' : 'secondary'}
          title="仅显示明确记录的节点失败、中断、执行错误和工具失败" onClick={() => { setIssuesOnly(!issuesOnly); toTop(); }}>
          仅异常 <span className="tabular-nums">{issueCount}</span>
        </Button>
        {filtered && <Button type="button" size="sm" variant="ghost" onClick={clear}>清空筛选</Button>}
      </div>
    </div>
    <div ref={viewport} onScroll={event => {
      if (!replay && !snapshot && event.currentTarget.scrollTop > 48) pause();
    }} role="region" aria-label="事件流滚动区域" tabIndex={0} className="workspace-scroll min-h-0 flex-1 px-3 py-3 sm:px-4 [overflow-anchor:none]">
      {!groups.length && <EmptyState icon={ScrollText} title={!filtered ? '暂无可展示的事件' : '没有匹配的事件'}
        description={!filtered ? '收到阶段、审查或 Agent 消息后，会按来源显示在这里。' : '请调整搜索内容或筛选条件。'}
        action={filtered && <Button size="sm" variant="secondary" onClick={clear}>查看全部事件</Button>} />}
      <div className="space-y-2">
        {groups.map(({ id, node, entries }) => {
          const latest = entries[0]!;
          const agent = entries.find((event) => event.agent)?.agent ?? node?.agent;
          const status = node && nodeStatusMeta[displayNodeStatus(node)];
          const useful = entries.find((entry) => !['usage', 'session', 'thinking'].includes(entry.kind ?? '')) ?? latest;
          const limit = limits[id] ?? 25;
          return <details key={id} className="event-group rounded-xl border border-line bg-surface">
            <summary className="flex cursor-pointer list-none items-start gap-2 px-3 py-3 hover:bg-subtle/40">
              <ChevronRight aria-hidden="true" className="event-chevron mt-0.5 size-4 shrink-0 text-muted" />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <strong className="min-w-0 text-sm text-ink [overflow-wrap:anywhere]">{node?.title ?? (id === 'run' ? '运行阶段' : id === 'planner' ? 'PM 与编排器' : latest.nodeId)}</strong>
                  {status && <Badge dot tone={status.tone}>{status.label}</Badge>}
                </div>
                <p className="mt-1 truncate text-xs text-muted">{agent && agent + ' · '}{compact(useful)}</p>
              </div>
              <div className="shrink-0 text-right text-[11px] tabular-nums text-muted">
                <time dateTime={latest.at} title={formatDateTime(latest.at)}>{new Date(latest.at).toLocaleTimeString('zh-CN', { hour12: false })}</time>
                <p className="mt-1">{entries.length} 条</p>
              </div>
            </summary>
            <div className="space-y-1.5 border-t border-line px-3 py-2.5">
              {node && onSelectNode && <Button size="sm" variant="secondary" onClick={() => onSelectNode(node.id)}>
                <MessageSquare className="size-3.5" />打开节点记录
              </Button>}
              {entries.slice(0, limit).map((event) => {
                if (event.kind === 'tool') return <ToolEventRow key={event.id} event={event} bordered />;
                const meta = <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-ink">
                  {eventLabel(event)}<time className="text-[10px] text-muted" dateTime={event.at}>{formatDateTime(event.at)}</time>
                </span>;
                const message = event.kind === 'text' || event.kind === 'summary' || event.kind === 'result' ? <AgentReply text={event.message} /> :
                  <p className="whitespace-pre-wrap break-words text-xs leading-relaxed text-ink [overflow-wrap:anywhere]">
                  {event.message}
                </p>;
                return event.kind || event.message.length > 150
                  ? <details open={event.kind==='text' || event.kind==='summary' || event.kind==='result'} className="rounded-lg border border-line bg-subtle/25" key={event.id}>
                    <summary className="flex cursor-pointer list-none items-center gap-1.5 px-2.5 py-1.5">
                      <ChevronRight className="size-3.5 shrink-0 text-muted" aria-hidden="true" />{meta}
                    </summary>
                    <div className="border-t border-line px-2.5 py-2">{message}</div>
                  </details>
                  : <div className="space-y-1 px-2.5 py-1.5" key={event.id}>{meta}{message}</div>;
              })}
              {entries.length > limit && <Button size="sm" variant="secondary" onClick={() => setLimits((previous) => ({ ...previous, [id]: limit + 50 }))}>
                展开更多事件
              </Button>}
            </div>
          </details>;
        })}
      </div>
    </div>
  </div>;
}
