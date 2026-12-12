import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { ArrowUpRight, Plus, Search, X } from 'lucide-react';
import { useLocation, useNavigate } from 'react-router-dom';
import { hasActiveModal } from '../../lib/focus-trap';
import { matchesNavigation, navigation } from './navigation';

const commands = [
  { to: '/new', label: '新建运行', short: '新建 创建 任务', icon: Plus, group: '快速操作' },
  ...navigation.flatMap(({ label: group, items }) => items.map((item) => ({ ...item, group }))),
];

export function useWorkspaceShortcuts() {
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const open = useCallback(() => {
    const element = dialog.current;
    if (!element || element.open || hasActiveModal()) return false;
    setQuery('');
    element.showModal();
    input.current?.focus();
    return true;
  }, []);
  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat || event.isComposing || event.keyCode === 229 || event.altKey || event.shiftKey
        || !(event.ctrlKey || event.metaKey) || (event.code !== 'KeyK' && event.key.toLowerCase() !== 'k')) return;
      if (open()) event.preventDefault();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [open]);
  return { dialog, input, query, setQuery, open };
}

type Shortcuts = ReturnType<typeof useWorkspaceShortcuts>;

export function WorkspaceShortcuts({ dialog, input, query, setQuery }: Shortcuts) {
  const title = useId();
  const hint = useId();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const filter = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const visible = commands.filter(({ to, label, short, group }) =>
    filter.every((term) => `${label} ${short} ${group} ${to}`.toLowerCase().includes(term)));
  const go = (to: string) => {
    dialog.current?.close();
    if (pathname !== to) navigate(to);
  };
  const handleKeys = (event: KeyboardEvent<HTMLDialogElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    // Search inputs otherwise consume Escape to clear text before the dialog can close.
    if (event.key === 'Escape') {
      event.preventDefault();
      dialog.current?.close();
      return;
    }
    if (event.key === 'Enter' && event.target === input.current && visible[0]) {
      event.preventDefault();
      go(visible[0].to);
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
    onClick={(event) => { if (event.target === event.currentTarget) event.currentTarget.close(); }}>
    <div className="studio-quick-inner">
      <header className="studio-quick-header">
        <h2 id={title}>快速跳转</h2>
        <button type="button" aria-label="关闭快速跳转" className="studio-quick-close" onClick={() => dialog.current?.close()}>
          <X size={17} aria-hidden="true" />
        </button>
      </header>
      <div className="studio-search studio-quick-search">
        <Search size={17} aria-hidden="true" />
        <input ref={input} type="search" aria-label="搜索页面或操作" aria-describedby={hint}
          placeholder="搜索页面或操作…" value={query} onChange={(event) => setQuery(event.target.value)} />
      </div>
      <ul className="studio-quick-results" aria-label="可跳转页面">
        {visible.map(({ to, label, group, icon: Icon }) => <li key={to}>
          <button type="button" data-quick-result aria-current={matchesNavigation(pathname, to) ? 'page' : undefined}
            onClick={() => go(to)}>
            <Icon size={16} aria-hidden="true" />
            <span>{label}</span>
            <small>{group}</small>
            <ArrowUpRight size={14} aria-hidden="true" />
          </button>
        </li>)}
      </ul>
      {visible.length === 0 && <p className="studio-quick-empty" role="status">没有匹配的页面或操作。</p>}
      <p id={hint} className="studio-quick-hint">↑ ↓ 选择 <span>Enter 打开</span> <span>Esc 关闭</span></p>
    </div>
  </dialog>;
}