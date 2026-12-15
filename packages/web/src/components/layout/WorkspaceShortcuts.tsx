import { fetchRunDetail } from '../../lib/api';
import { parseTaskCode, verifiedTaskRoute } from '../../lib/task-code';
import { useCallback, useContext, useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { ArrowUpRight, CornerDownLeft, Plus, Search, X } from 'lucide-react';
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
  if (/^WO\d+:/i.test(query.trim())) {
    const target = parseTaskCode(query);
    const matches = runs.filter(run => run.id === target?.runId);
    return { pages: [], destination: (id: string) => '/runs/' + encodeURIComponent(id),
      view: 'task', matches, total: matches.length };
  }
  const raw = query.trim().toLowerCase();
  const prefix = /^(监控|事件流?|monitor|events)\s*[:：]\s*/.exec(raw);
  const view = prefix ? (prefix[1] === '监控' || prefix[1] === 'monitor' ? 'monitor' : 'events') : undefined;
  const text = raw.slice(prefix?.[0].length ?? 0);
  const terms = text.split(/\s+/);
  const pages = view ? [] : commands.filter(({ to, label, short, group }) =>
    terms.every(term => `${label} ${short} ${group} ${to} ${to === '/settings' ? '模型设置 接口' : ''}`.toLowerCase().includes(term)));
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
  const firstLabel = pages[0]?.label ?? matches[0]?.title;
  const results = useRef<HTMLUListElement>(null);
  const revealFirst = () => { if (results.current) results.current.scrollTop = 0; };
  const target = parseTaskCode(query);
  const request = useRef<AbortController | null>(null);
  const [notice, setNotice] = useState('');
  useEffect(() => () => request.current?.abort(), []);
  const resetLookup = () => {
    request.current?.abort();
    request.current = null;
    setNotice('');
  };
  const close = () => {
    resetLookup();
    setQuery('');
    dialog.current?.close();
  };
  const go = async (to: string) => {
    if (view === 'task') {
      if (!target || !first || request.current) return;
      const controller = request.current = new AbortController();
      setNotice('正在核对本机任务…');
      try {
        const detail = await fetchRunDetail(target.runId, AbortSignal.any([controller.signal, AbortSignal.timeout(8_000)]));
        if (controller.signal.aborted || !dialog.current?.open) return;
        const route = verifiedTaskRoute(target, detail);
        if (!route) {
          setNotice(detail ? '任务已变更，请重新复制定位码。' : '无法读取运行，请检查本地服务后重试。');
          return;
        }
        to = route;
      } catch {
        if (!controller.signal.aborted) setNotice('无法核对任务，请检查本地服务后重试。');
        return;
      } finally {
        if (request.current === controller) request.current = null;
      }
    }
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
    onClose={() => { if (!dialog.current?.open) { resetLookup(); setQuery(''); } }} onClick={(event) => { if (event.target === event.currentTarget) close(); }}>
    <div className="studio-quick-inner">
      <header className="studio-quick-header">
        <h2 id={title}>快速跳转</h2>
        <button type="button" aria-label="关闭快速跳转" title="关闭快速跳转 (Esc)" className="studio-quick-close" onClick={close}>
          <X size={17} aria-hidden="true" />
        </button>
      </header>
      <div className="studio-search studio-quick-search">
        <Search size={17} aria-hidden="true" />
        <input ref={input} type="search" aria-label="搜索页面、操作或运行" autoComplete="off" spellCheck={false} maxLength={512} aria-describedby={hint}
          placeholder={list?.source === 'live' ? '搜页面或运行，试试「监控：巡点」「事件：失败」' : '搜索页面或操作…'} value={query}
          onFocus={revealFirst} onChange={(event) => { resetLookup(); revealFirst(); setQuery(event.target.value); }} />
      </div>
      <ul ref={results} className="studio-quick-results" aria-label="可跳转页面和运行">
        {pages.map(({ to, label, group, icon: Icon }) => <li key={to}>
          <button type="button" data-quick-result data-quick-default={to === first || undefined} aria-current={pathname === to ? 'page' : undefined}
            onClick={() => go(to)}>
            <Icon size={16} aria-hidden="true" />
            <span>{label}</span>
            <small>{group}</small>
            <QuickAction />
          </button>
        </li>)}
        {total > 0 && <li className="studio-quick-group" role="presentation">
          {view === 'task' ? '本机任务定位' : view === 'monitor' ? 'Agent 监控' : view === 'events' ? '事件流' : '运行记录'} · {total} 条{total > matches.length && '，仅显示前 8 条，请补充关键词'}
        </li>}
        {matches.map(({ id, title: name, status }) => {
          const [Icon, label] = recentStatus[status];
          const to = destination(id);
          return <li key={id}>
            <button type="button" data-quick-result data-quick-run={id} data-quick-default={to === first || undefined} aria-current={(view ? pathname + search : pathname) === to ? 'page' : undefined}
              onClick={() => go(to)} title={name + ' · ' + id}>
              <Icon size={16} aria-hidden="true" />
              <span className="studio-quick-run-label">
                <span className="truncate">{name}</span>
                <small className="truncate">{id}</small>
              </span>
              <small>{label}{view === 'task' ? (target?.section === 'delivery' ? ' · 当前交付证据' : ' · 任务概览') : view && (view === 'monitor' ? ' · 监控' : ' · 事件')}</small>
              <QuickAction />
            </button>
          </li>;
        })}
      </ul>
      {notice && <p role="status" className="studio-quick-empty">{notice}</p>}
      {view === 'task' && !first && <p role="status" className="studio-quick-empty">
        {target ? '当前工作台未找到该运行，请检查本地服务或切换工作台。' : '定位码无效，请从任务详情重新复制。'}
      </p>}
      {view !== 'task' && !first && <p className="studio-quick-empty" role="status">
        {list?.source === 'live' ? '没有匹配的页面或运行。' : '没有匹配的页面。当前仅搜索页面和操作。'}
      </p>}
      <p id={hint} className="studio-quick-hint">
        <span>可粘贴任务定位码</span>
        <span><kbd>↑</kbd><kbd>↓</kbd> 选择</span>
        <span><kbd>Enter</kbd> 打开{firstLabel && <span className="sr-only">首项：{firstLabel}</span>}</span>
        <span><kbd>Esc</kbd> 关闭</span>
      </p>
    </div>
  </dialog>;
}
function QuickAction() {
  return <span className="studio-quick-action" aria-hidden="true">
    <ArrowUpRight size={14} />
    <CornerDownLeft size={15} />
  </span>;
}
