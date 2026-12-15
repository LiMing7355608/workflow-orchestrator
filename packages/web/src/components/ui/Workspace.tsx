import { CircleAlert, CircleCheck, Search } from 'lucide-react';
import { useEffect, useId, useRef, type ReactNode, type Ref } from 'react';
import { cn } from '../../lib/cn';
import { Button } from './Button';
import { LoadingOrbit } from './WorkspaceLoading';

export function PageHeading({ title, detail, actions, eyebrow }: { title: string; detail?: ReactNode; actions?: ReactNode; eyebrow?: ReactNode }) {
  return <header className="studio-heading">
    <div className="min-w-0">
      {eyebrow && <div className="studio-eyebrow">{eyebrow}</div>}
      <h1>{title}</h1>
      {detail && <div className="studio-heading-detail">{detail}</div>}
    </div>
    {actions && <div className="studio-actions">{actions}</div>}
  </header>;
}

export function PanelHeading({ title, detail, actions }: { title: ReactNode; detail?: ReactNode; actions?: ReactNode }) {
  return <header className="studio-panel-heading">
    <div className="min-w-0"><h2>{title}</h2>{detail && <p>{detail}</p>}</div>
    {actions && <div className="studio-actions">{actions}</div>}
  </header>;
}

export function SearchControl({ value, onChange, label, inputRef }: {
  value: string; onChange: (value: string) => void; label: string; inputRef?: Ref<HTMLInputElement>;
}) {
  return <div className="studio-search">
    <Search aria-hidden="true" className="size-4 shrink-0" />
    <input ref={inputRef} type="search" value={value} onChange={(event) => onChange(event.target.value)} aria-label={label} placeholder={label} />
  </div>;
}

export function Notice({ children, tone = 'info' }: { children: ReactNode; tone?: 'error' | 'warning' | 'info' | 'success' | 'loading' }) {
  const Icon = tone === 'success' ? CircleCheck : CircleAlert;
  return <div className="studio-notice" data-tone={tone} role={tone === 'error' ? 'alert' : 'status'}>
    {tone === 'loading' ? <LoadingOrbit className="size-4 shrink-0" /> : <Icon className="size-4 shrink-0" aria-hidden="true" />}
    <div className="min-w-0 [overflow-wrap:anywhere]">{children}</div>
  </div>;
}

export function WorkspaceTabs<T extends string>({ items, active, onChange, label, panel }: {
  items: ReadonlyArray<{ id: T; label: string; indicator?: string }>; active: T; onChange: (id: T) => void; label: string; panel: string;
}) {
  return <div className="studio-tabs" role="tablist" aria-label={label}>
    {items.map((item, index) => <button key={item.id} id={`${panel}-${item.id}`} type="button" role="tab"
      tabIndex={item.id === active ? 0 : -1} aria-selected={item.id === active} aria-controls={panel}
      onClick={() => onChange(item.id)} onKeyDown={(event) => {
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 :
          event.key === 'ArrowRight' ? (index + 1) % items.length : event.key === 'ArrowLeft' ? (index - 1 + items.length) % items.length : -1;
        if (next < 0) return;
        event.preventDefault();
        onChange(items[next]!.id);
        document.getElementById(`${panel}-${items[next]!.id}`)?.focus();
      }}>{item.label}{item.indicator && <><span className="studio-tab-indicator" aria-hidden="true" /><span className="sr-only">（{item.indicator}）</span></>}</button>)}
  </div>;
}

export function ConfirmDialog({ open, title, children, action, onCancel, onConfirm, busy, confirmVariant = 'danger' }: {
  open: boolean; title: string; children: ReactNode; action: string; confirmVariant?: 'primary' | 'danger'; onCancel: () => void; onConfirm: () => void; busy?: boolean;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => {
    const element = dialog.current;
    if (open && element && !element.open) element.showModal();
    if (!open && element?.open) element.close();
  }, [open]);
  return <dialog ref={dialog} className="studio-dialog" aria-labelledby={id} onCancel={(event) => { event.preventDefault(); if (!busy) onCancel(); }}>
    <h2 id={id}>{title}</h2>
    <p>{children}</p>
    <div className="studio-actions justify-end">
      <Button variant="secondary" disabled={busy} onClick={onCancel} autoFocus>取消</Button>
      <Button variant={confirmVariant} disabled={busy} onClick={onConfirm}>{busy ? '正在处理…' : action}</Button>
    </div>
  </dialog>;
}
