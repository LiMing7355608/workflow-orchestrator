import { LibraryExample } from './LibraryExample';
import { shortcutModifier } from '../../lib/platform';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { moveNavigationMarker } from './nav-motion';
import { BrandMark } from './BrandMark';
import { ChevronDown, Inbox, Pin, Plus, Search, UserRound } from 'lucide-react';
import { Link, useLocation } from 'react-router-dom';
import { buttonStyles } from '../ui/Button';
import { cn } from '../../lib/cn';
import { runDisplayTitle } from '../../lib/run-version';
import type { WorkflowRunSummary } from '../../types/workflow';
import { matchesNavigation, navigation, recentStatus } from './navigation';

import { fetchRuntime } from '../../lib/api';
import { useIdentity } from '../../lib/identity-store';
import { useApiResource } from '../../lib/use-api';
import '../home/workbench-design.css';
import './navigation-chrome.css';

export function SidebarSession({ companion }: { companion?: React.ReactNode }) {
  const actor = useIdentity((state) => state.actor);
  const { data: runtime, loading, reload } = useApiResource(fetchRuntime, null);
  useEffect(() => {
    const refresh = () => { if (!document.hidden) reload(); };
    const timer = window.setInterval(refresh, 15_000);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [reload]);
  const [label, short] = runtime
    ? runtime.runner === 'mock' ? ['本地服务 · 回放模式', '回放'] : ['本地服务已连接', '已连接']
    : loading ? ['正在连接本地服务', '连接中'] : ['本地服务未连接', '未连接'];
  return <footer className="studio-rail-session" data-has-companion={companion ? '' : undefined}>
    <div className="studio-rail-identity">
    <span className="studio-actor" title={`当前审批人：${actor}（可在审批卡片修改）`}>
      <UserRound aria-hidden="true" />
      <span className="sr-only">当前审批人：</span><span className="truncate">{actor}</span>
    </span>
    <span className="studio-source-indicator" role="status" data-live={Boolean(runtime) && runtime?.runner !== 'mock'}
      title={label + '（仅表示本地服务状态，不代表模型可用）'}>
      <span className="studio-source-dot" aria-hidden="true" />
      <span className="studio-service-full">{label}</span><span className="studio-service-short" aria-hidden="true">{short}</span>
    </span>
    </div>
    {companion}
  </footer>;
}

// Keep only IDs in this window. Model output, run titles and approval identity never enter pin storage.
const pinKey = 'studio.sidebar.pinned.v1';
function readPins(): string[] {
  try {
    const ids: unknown = JSON.parse(sessionStorage.getItem(pinKey) ?? '[]');
    return Array.isArray(ids) ? [...new Set(ids.filter((id): id is string => typeof id === 'string'))] : [];
  } catch { return []; }
}

export function sidebarRuns(runs: WorkflowRunSummary[], pinned: string[], path: string) {
  const remaining = new Map(runs.map((run) => [run.id, run]));
  const result: WorkflowRunSummary[] = [];
  for (const id of pinned) {
    const run = remaining.get(id);
    if (run) { result.push(run); remaining.delete(id); }
  }
  const active = runs.find((run) => path === '/runs/' + encodeURIComponent(run.id));
  if (active && remaining.delete(active.id)) result.push(active);
  return result.concat([...remaining.values()].sort((a,b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 4));
}

export function Sidebar({ openShortcuts, openInbox, inboxCount, runs, companion, showBrand = true }: {
  showBrand?: boolean;
  companion?: React.ReactNode;
  openShortcuts: () => void;
  openInbox?: () => boolean;
  inboxCount?: number;
  runs: WorkflowRunSummary[];
}) {
  const { pathname } = useLocation();
  const navRef = useRef<HTMLElement>(null);
  const [pinned, setPinned] = useState(readPins);
  const recent = useMemo(() => sidebarRuns(runs, pinned, pathname), [runs, pinned, pathname]);
  const [folded, setFolded] = useState(false);
  const pinnedIds = useMemo(() => new Set(pinned), [pinned]);
  const fixedRuns = recent.filter(run => pinnedIds.has(run.id));
  const others = recent.slice(fixedRuns.length);
  const pendingFocus = useRef<string | null>(null);
  const recentRef = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const id = pendingFocus.current;
    pendingFocus.current = null;
    if (id === null || !recentRef.current) return;
    const buttons = recentRef.current.querySelectorAll<HTMLButtonElement>('button[data-run-pin]');
    const target = Array.from(buttons).find(button => button.dataset.runPin === id);
    // An older unpinned run might not fit among the four recent entries.
    (target ?? recentRef.current.querySelector<HTMLButtonElement>('button'))?.focus();
  }, [pinned]);
  function togglePin(id: string) {
    pendingFocus.current = id;
    if (!pinnedIds.has(id) || fixedRuns.length === 1) setFolded(false);
    const next = pinned.includes(id) ? pinned.filter((item) => item !== id) : [id, ...pinned];
    setPinned(next);
    try { sessionStorage.setItem(pinKey, JSON.stringify(next)); } catch { /* in-memory pins still work */ }
  }
  const previousMarker = useRef<HTMLElement | null>(null);
  const flight = useRef<Animation>();
  const section = navigation.flatMap((group) => group.items).find(({ to }) => matchesNavigation(pathname, to))?.to;
  useLayoutEffect(() => {
    const marker = navRef.current?.querySelector<HTMLElement>('[aria-current="page"] .studio-nav-marker') ?? null;
    const previousFlight = flight.current;
    // Measure the previous in-flight location before cancelling, for fast successive clicks.
    flight.current = moveNavigationMarker(previousMarker.current, marker,
      document.hidden || window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    previousFlight?.cancel();
    previousMarker.current = marker;
  }, [section]);
  useLayoutEffect(() => () => flight.current?.cancel(), []);

  function renderRun(run: WorkflowRunSummary) {
    const to = '/runs/' + encodeURIComponent(run.id);
    const [Icon, label] = recentStatus[run.status];
    const fixed = pinnedIds.has(run.id);
    const action = fixed ? '取消固定' : '在此窗口固定';
    return <div key={run.id} className="studio-recent-entry">
      <Link to={to} data-recent-state={run.status} title={runDisplayTitle(run) + ' · ' + label}
        aria-label={runDisplayTitle(run) + ' · ' + label}
        aria-current={pathname === to ? 'page' : undefined}>
        <Icon size={14} strokeWidth={1.7} aria-hidden="true" />
        <span>{runDisplayTitle(run)}</span>
      </Link>
      <button type="button" title={action + '：' + runDisplayTitle(run)} aria-label={action + '：' + runDisplayTitle(run)}
        data-run-pin={run.id} data-pinned={fixed} onClick={() => togglePin(run.id)}>
        <Pin size={14} aria-hidden="true" fill={fixed ? 'currentColor' : 'none'} />
      </button>
    </div>;
  }

  return <aside id="studio-navigation" className="studio-sidebar">
    <div className="studio-rail-scroll">
      <div className="studio-sidebar-header">
        {showBrand && <Link to="/" className="studio-brand" aria-label="Workflow Orchestrator 工作台">
          <BrandMark className="studio-project-mark" />
          <span className="studio-nav-label studio-brand-copy min-w-0">
            <span>Orchestrator</span><small>多 Agent 工作台</small>
          </span>
        </Link>}
        <Link to="/new" className={cn(buttonStyles(), 'studio-new-run')} title="新建运行" aria-label="新建运行" aria-current={pathname === '/new' ? 'page' : undefined}>
          <Plus className="size-4" aria-hidden="true" />
          <span className="studio-nav-label">新建运行</span>
        </Link>
        <button type="button" className="studio-quick-trigger" aria-haspopup="dialog" aria-label="快速跳转"
          aria-keyshortcuts="Control+K Meta+K" title={'快速跳转 (' + shortcutModifier + '+K)'} onClick={openShortcuts}>
          <Search className="size-4 shrink-0" aria-hidden="true" />
          <span className="studio-nav-label">快速跳转</span>
          <kbd aria-hidden="true">{shortcutModifier} K</kbd>
        </button>
        <LibraryExample sidebar />
        {openInbox && <button type="button" className="studio-quick-trigger" aria-haspopup="dialog"
          aria-label="全局待处理" aria-description={inboxCount === undefined ? '状态待确认' : inboxCount + ' 项待处理'} title={inboxCount === undefined ? '全局待处理 · 状态待确认' : '全局待处理 · ' + inboxCount + ' 项'}
          onClick={openInbox}>
          <Inbox className="size-4 shrink-0" aria-hidden="true" />
          <span className="studio-nav-label"><span className="studio-inbox-prefix">全局</span>待处理</span>
          {inboxCount !== undefined && inboxCount > 0 && <span className="global-inbox-count" aria-hidden="true">{inboxCount > 99 ? '99+' : inboxCount}</span>}
        </button>}
      </div>
      <nav ref={navRef} className="studio-nav" aria-label="主导航">
        {navigation.map((group) => <div key={group.label} role="group" aria-label={group.label} className="studio-nav-group">
          <p className="studio-nav-caption">{group.label}</p>
          {group.items.map(({ to, label, short, icon: Icon }) => <Link key={to} to={to} title={label} aria-label={label}
            aria-current={matchesNavigation(pathname, to) ? 'page' : undefined} className="studio-nav-item">
            <span className="studio-nav-marker" aria-hidden="true" />
            <Icon className="size-4 shrink-0" aria-hidden="true" strokeWidth={1.8} />
            <span className="studio-nav-label">{label}</span>
            <span className="studio-nav-short" aria-hidden="true">{short}</span>
          </Link>)}
        </div>)}
      </nav>
      {recent.length > 0 && <nav ref={recentRef} className="studio-recent" aria-label="运行快捷访问">
        {fixedRuns.length > 0 && <>
          <button type="button" data-sidebar-pins="" aria-expanded={!folded}
            aria-controls="sidebar-fixed-runs" onClick={() => setFolded(!folded)}>
            本窗口固定 <span>{fixedRuns.length}</span>
            <ChevronDown size={14} aria-hidden="true" />
          </button>
          <div id="sidebar-fixed-runs" hidden={folded}>{!folded && fixedRuns.map(renderRun)}</div>
          {folded && fixedRuns.filter(run => pathname === '/runs/' + encodeURIComponent(run.id)).map(renderRun)}
        </>}
        {others.length > 0 && <p>最近运行</p>}
        {others.map(renderRun)}
      </nav>}
    </div>
    <SidebarSession companion={companion} />
  </aside>;
}
