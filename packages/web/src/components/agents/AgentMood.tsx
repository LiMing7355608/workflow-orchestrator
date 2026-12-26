import { useEffect, useRef } from 'react';
import './agent-mood.css';

export type LopMood = 'idle' | 'queued' | 'running' | 'parallel' | 'reviewing' | 'checking' | 'waiting' | 'pending' |
  'completed' | 'retrying' | 'interrupted' | 'offline' | 'failed' | 'skipped';
export type LopPersonality = 'warm' | 'bright' | 'quiet';
const working = (state: LopMood) => state === 'running' || state === 'parallel' || state === 'reviewing' || state === 'retrying';

function Dots({ leftY = 11.7, rightY = leftY, dx = 0, r = 1.1 }: {
  leftY?: number; rightY?: number; dx?: number; r?: number;
}) {
  return <g className="lop-gaze" fill="currentColor" stroke="none">
    <circle cx={10 + dx} cy={leftY} r={r} /><circle cx={18 + dx} cy={rightY} r={r} />
  </g>;
}

function LopEyes({ state, personality }: { state: LopMood; personality: LopPersonality }) {
  switch (state) {
    case 'queued': return <Dots leftY={10.8} dx={-.7} r={1} />;
    case 'running': return <Dots dx={.54} r={1.12} />;
    case 'parallel': return <Dots dx={-.16} leftY={11.4} r={1.19} />;
    case 'reviewing': return <><circle cx="10" cy="11.55" r="1.06" fill="currentColor" stroke="none" /><path d="M16.8 11.9h2.35" strokeWidth="1.45" /></>;
    case 'checking': return <Dots leftY={10.8} rightY={11.3} dx={-.7} r={1.19} />;
    case 'waiting': return <Dots leftY={11.55} rightY={11.15} r={1.16} />;
    case 'pending': return <Dots leftY={12.25} rightY={11.65} dx={-.35} r={.9} />;
    case 'completed': return personality === 'warm' ? <Dots /> : personality === 'quiet' ?
      <><path d="M8.5 12q1.5-2.55 3 0" /><circle cx="18" cy="11.7" r="1.13" fill="currentColor" stroke="none" /></> :
      <path d="M8.5 12q1.5-2.6 3 0m5 0q1.5-2.6 3 0" />;
    case 'retrying': return <Dots leftY={10.8} rightY={11.7} dx={.7} r={1.16} />;
    case 'interrupted': return <Dots leftY={12.2} r={.84} />;
    case 'offline': return <path d="M8.55 11.85h2.9m5.1 0h2.9" strokeWidth="1.35" />;
    case 'failed': return <Dots leftY={11.85} r={1.34} />;
    case 'skipped': return <path d="M8.55 12.4q1.45 1.1 2.9 0m5.1 0q1.45 1.1 2.9 0" strokeWidth="1.35" />;
    default: return <Dots />;
  }
}
const mouth = {
  idle: 'M12.7 14.5q1.3 1.8 2.6 0',
  queued: 'M13.15 15.1h1.7',
  running: 'M12.75 14.6q1.4 1.2 2.8-.2',
  parallel: 'M12.15 14.55q1.85 2.2 3.7 0',
  reviewing: 'M13 14.75q1.15.85 2.4 0',
  checking: 'M13 15.2q.8-1.05 2.1-.45',
  pending: 'M13.2 15.15q.8.47 1.6 0',
  completed: 'M12.1 14.3Q14 14.8 15.9 14.3Q14 18 12.1 14.3Z',
  retrying: 'M12.55 15.1q1.55 1.02 3.05-.58',
  interrupted: 'M13 15h2',
  offline: 'M13.25 15.65q.75-.95 1.5 0',
  failed: 'M12.7 15.8q1.3-2 2.6 0',
  skipped: 'M13.35 15.45h1.3',
} satisfies Record<Exclude<LopMood, 'waiting'>, string>;

/** A decorative accent beside a text status, never the only state signal. */
export function AgentMood({ state, companion = false, personality = companion ? 'bright' : 'warm' }: {
  state: LopMood; companion?: boolean; personality?: LopPersonality;
}) {
  const face = useRef<SVGSVGElement>(null);
  const previous = useRef(state);
  useEffect(() => {
    const element = face.current;
    const prior = previous.current;
    previous.current = state;
    if (!element || document.hidden) return;
    const response = working(prior) && (state === 'completed' || state === 'waiting' || state === 'failed');
    const recovery = state === 'retrying' && (prior === 'failed' || prior === 'interrupted');
    if (!response && !recovery) return;
    element.dataset.arrival = state;
    const clear = () => { delete element.dataset.arrival; };
    const timer = window.setTimeout(clear, 900);
    return () => { window.clearTimeout(timer); clear(); };
  }, [state]);
  const quiet = ['pending', 'interrupted', 'skipped', 'queued', 'offline'].includes(state);
  return <svg ref={face} aria-hidden="true" focusable="false" viewBox={companion ? "0 -2 28 28" : "0 0 28 24"} width="20" height="20"
    fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"
    className="agent-mood" data-mood={state} data-lop-personality={state === 'completed' ? personality : undefined} data-lop-companion={companion || undefined}>
    <path className="lop-coat" data-lop-outline="true" d="M6 7Q8 3.5 14 3.5T22 7C26 10 27 17 22.5 16.5Q21 21 14 21T5.5 16.5C1 17 2 10 6 7Z" />
    <path className="lop-ear-fold" d="M6 7Q5 10 5.5 13M22 7Q23 10 22.5 13" />
    <path className="lop-undercoat" d="M7.4 17.78C10.45 20.23 16.57 21.27 20.82 17.98C19.44 20.01 17.46 20.88 14.04 20.88C11.08 20.88 8.58 19.77 7.4 17.78Z" />
    {companion && !quiet && <g className="lop-paws" strokeWidth="1.05">
      <ellipse cx="8" cy="19" rx="2.05" ry="1.7" />
      <ellipse cx="20" cy="19" rx="2.05" ry="1.7" />
    </g>}
    <g className="agent-mood-eyes">
      <LopEyes state={state} personality={personality} />
    </g>
    {state === 'completed' && personality !== 'quiet' && <g className="lop-cheeks" strokeWidth=".95" opacity=".48">
      <path d="M6.95 14.4h1.25m11.6 0h1.25" />
    </g>}
    {state === 'waiting' ? <circle className="lop-mouth" cx="14" cy="15" r="1.08" strokeWidth="1.15" />
      : <path className={state === 'completed' && companion ? 'lop-mouth lop-smile' : 'lop-mouth'}
          d={state === 'completed' && personality !== 'bright' ? 'M12.25 14.45q1.75 1.95 3.5 0' : mouth[state]}
          fill={state === 'completed' && personality === 'bright' ? 'currentColor' : 'none'}
          strokeWidth={state === 'completed' && personality === 'bright' ? '.85' : '1.4'} />}
  </svg>;
}
