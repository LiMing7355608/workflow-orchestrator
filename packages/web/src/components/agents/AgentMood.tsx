import { useEffect, useRef } from 'react';
import './agent-mood.css';

type Mood = 'idle' | 'running' | 'completed' | 'waiting' | 'failed' | 'pending' | 'interrupted';

/** An accent beside a text status, never the provider identity or the only state signal. */
export function AgentMood({ state, companion = false }: { state: Mood; companion?: boolean }) {
  // React only to a live handoff. Opening a finished run must not replay the celebration.
  const face = useRef<SVGSVGElement>(null);
  const previous = useRef(state);
  useEffect(() => {
    const element = face.current;
    const wasRunning = previous.current === 'running';
    previous.current = state;
    if (!element || !wasRunning || document.hidden) return;
    if (state !== 'completed' && state !== 'waiting' && !(companion && state === 'failed')) return;
    element.dataset.arrival = state;
    // A hidden launcher may miss animationend. Expire the cue even in reduced motion.
    const clear = () => { delete element.dataset.arrival; };
    const timer = window.setTimeout(clear, 900);
    return () => { window.clearTimeout(timer); clear(); };
  }, [state, companion]);
  const quiet = state === 'pending' || state === 'interrupted';
  const alert = companion && state === 'failed';
  const radius = alert ? 1.36 : 1.1;
  return <svg ref={face} aria-hidden="true" focusable="false" viewBox={companion ? "0 -2 28 28" : "0 0 28 24"} width="20" height="20"
    fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"
    className="agent-mood" data-mood={state} data-lop-companion={companion || undefined}>
    <path data-lop-outline={companion || undefined} d={companion ? "M14 2.6Q12.3.4 10.3 2.6Q6.1 1.6 5.8 6.4Q2.3 7.2 3.05 11.5Q.8 14.8 3.45 17.8Q4.5 18.25 5.7 20.2Q8.5 24.45 12 21.7Q14 19.9 16 21.7Q19.5 24.45 22.3 20.2Q23.5 18.25 24.55 17.8Q27.2 14.8 24.95 11.5Q25.7 7.2 22.2 6.4Q21.9 1.6 17.7 2.6Q15.7.4 14 2.6Z" : "M14 3Q12.8 1 11 3Q6.6 1.9 6.4 6Q2.2 6.7 3.2 10.9Q.9 14 3.5 17Q4.3 17.2 5.9 19Q8.6 22.9 12 20Q14 18.4 16 20Q19.4 22.9 22.1 19Q23.7 17.2 24.5 17Q27.1 14 24.8 10.9Q25.8 6.7 21.6 6Q21.4 1.9 17 3Q15.2 1 14 3Z"} />
    {companion && !quiet && <g className="lop-paws" strokeWidth="1.05">
      <ellipse cx="8" cy="19" rx="2.05" ry="1.7" />
      <ellipse cx="20" cy="19" rx="2.05" ry="1.7" />
    </g>}
    <g className="agent-mood-eyes">
      {quiet ? (companion ? <g fill="currentColor" stroke="none"><circle cx="10" cy="12.2" r=".88" /><circle cx="18" cy="12.2" r=".88" /></g> : <path d="M8.8 12h2.4m5.6 0h2.4" />) : state === 'completed'
        ? <path d="M8.5 12q1.5-2.6 3 0m5 0q1.5-2.6 3 0" />
        : <g className={companion ? "lop-gaze" : undefined} fill="currentColor" stroke="none">
          <circle cx="10" cy="11.7" r={radius} /><circle cx="18" cy="11.7" r={radius} />
        </g>}
    </g>
    {state === 'waiting' ? <circle cx="14" cy="15" r=".8" strokeWidth="1.2" />
      : companion && state === 'completed'
        ? <path className="lop-smile" d="M12.1 14.3Q14 14.8 15.9 14.3Q14 18 12.1 14.3Z" fill="currentColor" strokeWidth=".85" />
      : <path d={state === 'failed' ? 'M12.7 15.5q1.3-1.6 2.6 0' : quiet ? 'M13 15h2' : 'M12.7 14.5q1.3 1.8 2.6 0'} strokeWidth="1.4" />}
  </svg>;
}
