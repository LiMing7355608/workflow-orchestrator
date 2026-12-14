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
  return <svg ref={face} aria-hidden="true" focusable="false" viewBox="0 0 28 24" width="20" height="20"
    fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"
    className="agent-mood" data-mood={state}>
    <path d="M14 3Q12.8 1 11 3Q6.6 1.9 6.4 6Q2.2 6.7 3.2 10.9Q.9 14 3.5 17Q4.3 17.2 5.9 19Q8.6 22.9 12 20Q14 18.4 16 20Q19.4 22.9 22.1 19Q23.7 17.2 24.5 17Q27.1 14 24.8 10.9Q25.8 6.7 21.6 6Q21.4 1.9 17 3Q15.2 1 14 3Z" />
    {companion && state === 'running' && <path d="M8 8.2l2.9.7m6.2 0 2.9-.7" strokeWidth="1.1" />}
    {alert && <path d="M8.1 8.8q1.1-1.3 2.6-1.3m6.6 0q1.5 0 2.6 1.3" strokeWidth="1.2" />}
    <g className="agent-mood-eyes">
      {quiet ? <path d="M8.8 12h2.4m5.6 0h2.4" /> : state === 'completed'
        ? <path d="M8.5 12q1.5-2.6 3 0m5 0q1.5-2.6 3 0" />
        : <g className={companion ? "lop-gaze" : undefined} fill="currentColor" stroke="none">
          <circle cx="10" cy="11.7" r={radius} /><circle cx="18" cy="11.7" r={radius} />
        </g>}
    </g>
    {state === 'waiting' ? <circle cx="14" cy="15" r=".8" strokeWidth="1.2" />
      : <path d={state === 'failed' ? 'M12.7 15.5q1.3-1.6 2.6 0' : quiet ? 'M13 15h2' : 'M12.7 14.5q1.3 1.8 2.6 0'} strokeWidth="1.4" />}
  </svg>;
}
