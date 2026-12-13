import { useLayoutEffect, useMemo, useRef } from 'react';
import { moveNavigationMarker } from './nav-motion';
import { BrandMark } from './BrandMark';
import { Activity, CircleCheck, CirclePause, FilePenLine, Hand, Inbox, OctagonAlert, Plus, Search } from 'lucide-react';
import { Link, useLocation } from 'react-router-dom';
import { buttonStyles } from '../ui/Button';
import { cn } from '../../lib/cn';
import type { WorkflowRunSummary } from '../../types/workflow';
import { matchesNavigation, navigation } from './navigation';

import '../home/workbench-design.css';

const recentStatus = {
  running: [Activity, '运行中'], waiting_for_boss: [Hand, '待处理'], failed: [OctagonAlert, '失败'],
  completed: [CircleCheck, '已完成'], paused: [CirclePause, '已暂停'], draft: [FilePenLine, '草稿'],
} as const;

export function Sidebar({ openShortcuts, openInbox, inboxCount, runs }: {
  openShortcuts: () => void;
  openInbox?: () => boolean;
  inboxCount?: number;
  runs: WorkflowRunSummary[];
}) {
  const { pathname } = useLocation();
  const navRef = useRef<HTMLElement>(null);
  const recent=useMemo(() => [...runs].sort((a,b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0,4), [runs]);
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

  return <aside id="studio-navigation" className="studio-sidebar">
    <div className="studio-sidebar-header">
      <Link to="/" className="studio-brand" aria-label="Workflow Orchestrator 工作台">
        <BrandMark className="studio-project-mark" />
        <span className="studio-nav-label studio-brand-copy min-w-0">
          <span>Orchestrator</span><small>多 Agent 工作台</small>
        </span>
      </Link>
      <Link to="/new" className={cn(buttonStyles(), 'studio-new-run')} title="新建运行" aria-label="新建运行" aria-current={pathname === '/new' ? 'page' : undefined}>
        <Plus className="size-4" aria-hidden="true" />
        <span className="studio-nav-label">新建运行</span>
      </Link>
      <button type="button" className="studio-quick-trigger" aria-haspopup="dialog" aria-label="快速跳转"
        aria-keyshortcuts="Control+K Meta+K" title="快速跳转 (Ctrl+K)" onClick={openShortcuts}>
        <Search className="size-4 shrink-0" aria-hidden="true" />
        <span className="studio-nav-label">快速跳转</span>
        <kbd aria-hidden="true">Ctrl K</kbd>
      </button>
      {openInbox && <button type="button" className="studio-quick-trigger" aria-haspopup="dialog"
        aria-label="全局待处理" title={inboxCount === undefined ? '全局待处理 · 状态待确认' : '全局待处理 · ' + inboxCount + ' 项'}
        onClick={openInbox}>
        <Inbox className="size-4 shrink-0" aria-hidden="true" />
        <span className="studio-nav-label">待处理</span>
        {inboxCount !== undefined && inboxCount > 0 && <span className="global-inbox-count" aria-hidden="true">{inboxCount}</span>}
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
    {recent.length > 0 && <nav className="studio-recent" aria-label="最近运行">
      <p>最近运行</p>
      {recent.map((run) => {
        const to = '/runs/' + encodeURIComponent(run.id);
        const [Icon, label] = recentStatus[run.status];
        return <Link key={run.id} to={to} data-recent-state={run.status} title={run.title + ' · ' + label}
          aria-label={run.title + ' · ' + label}
          aria-current={pathname === to ? 'page' : undefined}>
          <Icon size={14} strokeWidth={1.7} aria-hidden="true" />
          <span>{run.title}</span>
        </Link>;
      })}
    </nav>}
  </aside>;
}
