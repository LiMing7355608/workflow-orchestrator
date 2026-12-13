import { useEffect, useRef, type MouseEvent } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';

export type SortKey = 'updated' | 'progress' | 'nodes';
type Origin = { search: string; query: string; sort: SortKey; runId: string; top: number };

// History carries only an opaque entry key. Search text stays in this renderer.
const origins = new Map<string, Origin>();

export function rememberRunOrigin(key: string, origin: Origin) {
  origins.delete(key);
  origins.set(key, origin);
  if (origins.size > 8) origins.delete(origins.keys().next().value!);
}

export function runOrigin(key: unknown, search: string) {
  const origin = typeof key === 'string' ? origins.get(key) : undefined;
  return origin?.search === search ? origin : undefined;
}

export function plainClick(event: MouseEvent<HTMLAnchorElement>) {
  return !event.defaultPrevented && event.button === 0 &&
    !event.altKey && !event.ctrlKey && !event.shiftKey && !event.metaKey;
}

export function useRunRecordsBack(fallback = '/runs') {
  const { state, search } = useLocation();
  const { runId } = useParams();
  const navigate = useNavigate();
  const origin = typeof state?.recordEntry === 'string' ? origins.get(state.recordEntry) : undefined;
  const demo = (params: string) => new URLSearchParams(params).get('demo') === '1';
  if (!origin || origin.runId !== runId || demo(origin.search) !== demo(search)) return { to: fallback };
  return {
    to: '/runs' + origin.search,
    onClick(event: MouseEvent<HTMLAnchorElement>) {
      if (!plainClick(event)) return;
      event.preventDefault();
      void navigate(-1);
    },
  };
}

export function useRestoreRecord(origin: Origin | undefined, ready: boolean) {
  const pending = useRef(origin);
  useEffect(() => {
    if (!pending.current) return;
    const cancel = () => { pending.current = undefined; };
    const events = ['pointerdown', 'keydown', 'wheel', 'touchstart', 'focusin'];
    events.forEach(name => window.addEventListener(name, cancel, true));
    return () => events.forEach(name => window.removeEventListener(name, cancel, true));
  }, []);
  useEffect(() => {
    if (!ready || !pending.current) return;
    const frame = requestAnimationFrame(() => {
      const target = pending.current;
      pending.current = undefined;
      if (!target || target !== origin) return;
      const row = Array.from(document.querySelectorAll<HTMLAnchorElement>('a[data-run-record]'))
        .find(item => item.dataset.runRecord === target.runId);
      if (!row) return;
      const header = document.querySelector('.studio-topbar')?.getBoundingClientRect().bottom ?? 0;
      const rect = row.getBoundingClientRect();
      const top = Math.max(header + 8, Math.min(target.top, window.innerHeight - rect.height - 8));
      row.focus({ preventScroll: true });
      window.scrollBy({ top: rect.top - top, behavior: 'instant' });
    });
    return () => cancelAnimationFrame(frame);
  }, [origin, ready]);
}
