import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type MouseEvent } from 'react';
import { ArrowRight, Inbox, RefreshCw, X } from 'lucide-react';
import { Link } from 'react-router-dom';
import { hasActiveModal, restorePanelFocus } from '../../lib/focus-trap';
import { inboxIcons, inboxLabels, type InboxEntry, type useInboxData } from '../home/WorkbenchInbox';
import { Button, buttonStyles } from '../ui/Button';
import './global-inbox.css';

const useSelectionEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect;

export function useGlobalInbox() {
  const dialog = useRef<HTMLDialogElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const [visible, setVisible] = useState(false);
  const [selected, setSelected] = useState<string>();
  const open = useCallback(() => {
    const panel = dialog.current;
    if (!panel || panel.open || hasActiveModal()) return false;
    opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setSelected(undefined);
    panel.showModal();
    setVisible(true);
    closeButton.current?.focus({ preventScroll: true });
    return true;
  }, []);
  function closed() {
    if (dialog.current?.open) return;
    setVisible(false);
    restorePanelFocus(opener.current, dialog.current);
    opener.current = null;
  }
  return { visible, dialog, closeButton, selected, setSelected, open, closed };
}

export function currentInboxItem(entries: readonly InboxEntry[], selected?: string) {
  return selected === undefined ? entries[0] : entries.find(item => item.id === selected);
}

const action = {
  draft: '查看草案', approval: '查看审批', meeting: '查看裁决', acceptance: '查看验收',
};

export function GlobalInbox({ state, data, reload }: {
  state: ReturnType<typeof useGlobalInbox>;
  data: ReturnType<typeof useInboxData>;
  reload: () => Promise<void>;
}) {
  const title = useId();
  const item = currentInboxItem(data.entries, state.selected);
  // Pin the first actual row once per opening, not a temporary run placeholder.
  useSelectionEffect(() => {
    if (state.visible && state.selected === undefined && item &&
      (item.exact !== false || (data.unavailable && !data.loading))) {
      state.setSelected(item.id);
    }
  }, [state.visible, state.selected, state.setSelected, item, data.unavailable, data.loading]);
  const close = () => state.dialog.current?.close();
  function navigate(event: MouseEvent<HTMLAnchorElement>) {
    if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    close();
  }
  return (
    <dialog ref={state.dialog} className="global-inbox" aria-labelledby={title} onClose={state.closed}
      onKeyDown={event => {
        if (event.key !== 'Escape') return;
        event.preventDefault();
        if (!event.nativeEvent.isComposing && event.keyCode !== 229 && !event.repeat) close();
      }}
      onClick={event => {
        if (event.target !== event.currentTarget) return;
        const { left, right, top, bottom } = event.currentTarget.getBoundingClientRect();
        if (event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom) close();
      }}>
      <header className="global-inbox-header">
        <Inbox size={18} aria-hidden="true" />
        <div><h2 id={title}>全局待处理</h2><p role="status">{data.ready ? data.entries.length + ' 项待处理' : data.message}</p></div>
        <Button variant="ghost" size="sm" aria-label="刷新待办" title="刷新待办"
          onClick={() => { void reload(); data.refresh(); }}><RefreshCw size={16} aria-hidden="true" /></Button>
        <Button ref={state.closeButton} variant="ghost" size="sm" aria-label="关闭待处理" title="关闭待处理"
          onClick={close}><X size={18} aria-hidden="true" /></Button>
      </header>
      {data.entries.length > 0 ? <div className="global-inbox-split">
        <ul aria-label="待处理事项" className="global-inbox-list">
          {data.entries.map(entry => {
            const Icon = inboxIcons[entry.kind];
            return <li key={entry.id}>
              <button type="button" aria-pressed={entry.id === item?.id} data-inbox-entry={entry.kind} onClick={() => state.setSelected(entry.id)}>
                <Icon size={15} aria-hidden="true" />
                <span><small>{inboxLabels[entry.kind]}</small><strong>{entry.title}</strong></span>
              </button>
            </li>;
          })}
        </ul>
        <div className="global-inbox-detail" data-inbox-detail="">
          {item ? <>
            <small>{inboxLabels[item.kind]}</small>
            <h3>{item.title}</h3>
            <p>{item.evidence}</p>
            <Link to={item.href} className={buttonStyles({ size: 'sm' })} onClick={navigate}>
              {item.exact === false ? '查看运行' : action[item.kind]} <ArrowRight size={14} aria-hidden="true" />
            </Link>
          </> : <p role="status">{data.ready ? '这项已不在待处理列表。请选择另一项。' : '暂未核实这项待办。'}</p>}
        </div>
      </div> : <div className="global-inbox-empty">
        <Inbox size={22} aria-hidden="true" />
        <p>{data.ready ? '暂时没有需要你决定的事项。' : '待办状态尚未核实。'}</p>
      </div>}
    </dialog>
  );
}
