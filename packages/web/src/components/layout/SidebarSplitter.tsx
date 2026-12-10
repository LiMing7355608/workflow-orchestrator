import { useLayoutEffect, useRef, useState } from 'react';
import type { PointerEvent } from 'react';

const key = 'studio.sidebar.width.v1';
const min = 176, max = 352, initial = 208;
const clamp = (n: number) => Math.min(max, Math.max(min, Math.round(n)));
function savedWidth() {
  try {
    const stored = localStorage.getItem(key);
    const value = Number(stored);
    return stored && Number.isFinite(value) ? clamp(value) : initial;
  } catch { return initial; }
}

export function SidebarSplitter() {
  const el = useRef<HTMLDivElement>(null);
  const gesture = useRef<{ id: number; x: number; width: number } | null>(null);
  const [width, setWidth] = useState(savedWidth);
  const interacted = useRef(false);
  useLayoutEffect(() => {
    let live = true;
    void window.orchestratorDesktop?.getSidebarWidth?.().then(value => {
      if (live && !interacted.current && typeof value === 'number' && Number.isFinite(value)) setWidth(clamp(value));
    }).catch(() => {});
    return () => { live = false; };
  }, []);
  useLayoutEffect(() => {
    const shell = el.current?.parentElement;
    shell?.style.setProperty('--studio-preferred-rail', width + 'px');
    return () => { shell?.style.removeProperty('--studio-preferred-rail'); };
  }, [width]);
  function commit(value: number) {
    interacted.current = true;
    const next = clamp(value);
    void window.orchestratorDesktop?.setSidebarWidth?.(next).catch(() => {});
    setWidth(next);
    try { localStorage.setItem(key, String(next)); } catch { /* storage may be unavailable */ }
  }
  function finish(event: PointerEvent<HTMLDivElement>, cancel: boolean) {
    const start = gesture.current;
    if (!start || start.id !== event.pointerId) return;
    gesture.current = null;
    if (cancel) setWidth(start.width);
    else commit(start.width + event.clientX - start.x);
    event.currentTarget.removeAttribute('data-dragging');
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  }
  return <div ref={el} role="separator" tabIndex={0} aria-label="调整导航栏宽度"
    aria-controls="studio-navigation" aria-orientation="vertical" aria-valuemin={min}
    aria-valuemax={max} aria-valuenow={width} aria-valuetext={width + ' 像素'}
    className="studio-sidebar-splitter" title="拖动调整宽度，双击恢复默认；方向键微调"
    onDoubleClick={() => commit(initial)}
    onKeyDown={event => {
      const next = { ArrowLeft: width - 16, ArrowRight: width + 16, Home: min, End: max }[event.key];
      if (next !== undefined) { event.preventDefault(); commit(next); }
    }}
    onPointerDown={event => {
      if (!event.isPrimary || event.button !== 0) return;
      interacted.current = true;
      gesture.current = { id: event.pointerId, x: event.clientX, width };
      event.currentTarget.setPointerCapture(event.pointerId);
      event.currentTarget.setAttribute('data-dragging', '');
    }}
    onPointerMove={event => {
      const start = gesture.current;
      if (start?.id === event.pointerId) setWidth(clamp(start.width + event.clientX - start.x));
    }}
    onPointerUp={event => finish(event, false)} onPointerCancel={event => finish(event, true)}
    onLostPointerCapture={event => finish(event, true)} />;
}
