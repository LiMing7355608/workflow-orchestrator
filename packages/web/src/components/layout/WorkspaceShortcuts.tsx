import { useCallback, useContext, useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { ArrowUpRight, Plus, Search, X } from 'lucide-react';
import { useLocation, useNavigate } from 'react-router-dom';
import { hasActiveModal } from '../../lib/focus-trap';
import { RunListContext } from '../../lib/run-list-source';
import type { WorkflowRunSummary } from '../../types/workflow';
import { navigation, recentStatus } from './navigation';

const commands = [
  { to: '/new', label: '新建运行', short: '新建 创建 任务', icon: Plus, group: '快速操作' },
  ...navigation.flatMap(({ label: group, items }) => items.map((item) => ({ ...item, group }))),
];

export function useWorkspaceShortcuts() {
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const open = useCallback(() => {
    const element = dialog.current;
    if (!element || element.open || hasActiveModal()) return false;
    element.showModal();
    input.current?.focus();
    return true;
  }, []);
  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat || event.isComposing || event.keyCode === 229 || event.altKey || event.shiftKey
        || !(event.ctrlKey || event.metaKey) || (event.code !== 'KeyK' && event.key.toLowerCase() !== 'k')) return;
      if (event.composedPath().some(node => node instanceof HTMLElement && (node.isContentEditable ||
        node.matches('input, textarea, select, [role="textbox"], [role="searchbox"], [role="combobox"]')))) return;
      if (open()) event.preventDefault();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open]);
  return { dialog, input, open };
}

type Shortcuts = ReturnType<typeof useWorkspaceShortcuts>;

// Search only the already-loaded navigation metadata. No prompts, paths, or model output.
export function quickMatches(query: string, runs: readonly WorkflowRunSummary[]) {
  const raw = query.trim().toLowerCase();
  const prefix = /^(监控|事件流?|monitor|events)\s*[:：]\s*/.exec(raw);
  const view = prefix ? (prefix[1] === '监控' || prefix[1] === 'monitor' ? 'monitor' : 'events') : undefined;
  const text = raw.slice(prefix?.[0].length ?? 0);
  const terms = text.split(/\s+/);
  const pages = view ? [] : commands.filter(({ to, label, short, group }) =>
    terms.every(term => `${label} ${short} ${group} ${to}`.toLowerCase().includes(term)));
  const matches = text || view ? runs.filter(({ title, id, status }) => {
    const haystack = `${title} ${id} ${recentStatus[status][1]}`.toLowerCase();
    return terms.every(term => haystack.includes(term));
  }).sort((a, b) => Number(b.id.toLowerCase() === text) - Number(a.id.toLowerCase() === text)
    || b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id)) : [];
  const destination = (id: string) => '/runs/' + encodeURIComponent(id) + (view ? '?view=' + view : '');
  return { pages, destination, view, matches: matches.slice(0, 8), total: matches.length };
}

export function WorkspaceShortcuts({ dialog, input }: Shortcuts) {
  const [query, setQuery] = useState('');
  const list = useContext(RunListContext);
  const title = useId();
  const hint = useId();
  const navigate = useNavigate();
  const { pathname, search } = useLocation();
  const { pages, matches, total, destination, view } = quickMatches(query, list?.source === 'live' ? list.runs : []);
  const first = pages[0]?.to ?? (matches[0] && destination(matches[0].id));
  const close = () => {
    setQuery('');
    dialog.current?.close();
  };
  const go = (to: string) => {
    close();
    if ((view ? pathname + search : pathname) !== to) navigate(to);
  };
  const handleKeys = (event: KeyboardEvent<HTMLDialogElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    // Search inputs otherwise consume Escape to clear text before the dialog can close.
    if (event.key === 'Escape') {
      event.preventDefault();
      close();
      return;
    }
    if (event.key === 'Enter' && event.target === input.current && first) {
      event.preventDefault();
      go(first);
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    const target = event.target;
    const items = Array.from(dialog.current?.querySelectorAll<HTMLButtonElement>('[data-quick-result]') ?? []);
    const current = items.findIndex((item) => item === target);
    if (!items.length || (current < 0 && target !== input.current)) return;
    event.preventDefault();
    const next = current < 0 ? (event.key === 'ArrowDown' ? 0 : items.length - 1)
      : current + (event.key === 'ArrowDown' ? 1 : -1);
    (items[next] ?? input.current)?.focus();
  };
  return <dialog ref={dialog} className="studio-quick-dialog" aria-labelledby={title} onKeyDown={handleKeys}
    onClose={() => { if (!dialog.current?.open) setQuery(''); }} onClick={(event) => { if (event.target === event.currentTarget) close(); }}>
    <div className="studio-quick-inner">
      <header className="studio-quick-header">
        <h2 id={title}>快速跳转</h2>
        <button type="button" aria-label="关闭快速跳转" className="studio-quick-close" onClick={close}>
          <X size={17} aria-hidden="true" />
        </button>
      </header>
      <div className="studio-search studio-quick-search">
        <Search size={17} aria-hidden="true" />
        <input ref={input} type="search" aria-label="搜索页面、操作或运行" autoComplete="off" spellCheck={false} maxLength={160} aria-describedby={hint}
          placeholder={list?.source === 'live' ? '搜页面或运行，试试「监控：巡点」「事件：失败」' : '搜索页面或操作…'} value={query} onChange={(event) => setQuery(event.target.value)} />
      </div>
      <ul className="studio-quick-results" aria-label="可跳转页面和运行">
        {pages.map(({ to, label, group, icon: Icon }) => <li key={to}>
          <button type="button" data-quick-result aria-current={pathname === to ? 'page' : undefined}
            onClick={() => go(to)}>
            <Icon size={16} aria-hidden="true" />
            <span>{label}</span>
            <small>{group}</small>
            <ArrowUpRight size={14} aria-hidden="true" />
          </button>
        </li>)}
        {total > 0 && <li className="studio-quick-group" role="presentation">
          {view === 'monitor' ? 'Agent 监控' : view === 'events' ? '事件流' : '运行记录'} · {total} 条{total > matches.length && '，仅显示前 8 条，请补充关键词'}
        </li>}
        {matches.map(({ id, title: name, status }) => {
          const [Icon, label] = recentStatus[status];
          const to = destination(id);
          return <li key={id}>
            <button type="button" data-quick-result data-quick-run={id} aria-current={(view ? pathname + search : pathname) === to ? 'page' : undefined}
              onClick={() => go(to)} title={name + ' · ' + id}>
              <Icon size={16} aria-hidden="true" />
              <span className="studio-quick-run-label">
                <span className="truncate">{name}</span>
                <small className="truncate">{id}</small>
              </span>
              <small>{label}{view && (view === 'monitor' ? ' · 监控' : ' · 事件')}</small>
              <ArrowUpRight size={14} aria-hidden="true" />
            </button>
          </li>;
        })}
      </ul>
      {!first && <p className="studio-quick-empty" role="status">
        {list?.source === 'live' ? '没有匹配的页面或运行。' : '没有匹配的页面。当前仅搜索页面和操作。'}
      </p>}
      <p id={hint} className="studio-quick-hint">↑ ↓ 选择 <span>Enter 打开</span> <span>Esc 关闭</span></p>
    </div>
  </dialog>;
}