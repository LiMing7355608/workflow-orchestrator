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

// The rail already has two scallops at the bottom of its historical outline.
// Give it one small face, not a second pair of outlined shapes below the mouth.
const dockMouth: Partial<Record<LopMood, string>> = {
  idle: 'M12.3 14.75Q14 16.45 15.7 14.75',
  running: 'M12.45 14.75Q14 15.95 15.55 14.75',
  parallel: 'M12.35 14.7Q14 16.05 15.65 14.7',
  reviewing: 'M12.6 14.95Q14 15.5 15.4 14.95',
  checking: 'M12.7 15.05Q14 15.35 15.3 15.05',
  retrying: 'M12.55 15Q14 15.65 15.45 15',
  completed: 'M11.95 14.55Q14 17.05 16.05 14.55',
  failed: 'M12.5 15.65Q14 14.15 15.5 15.65',
};

function DockEyes({ state }: { state: LopMood }) {
  // Focus is a shared gaze, not two eyes at different heights or a permanent wink.
  if (working(state) || state === 'checking') {
    return <Dots leftY={11.5} dx={state === 'checking' ? -.22 : .18} r={1} />;
  }
  if (state === 'failed' || state === 'idle') return <Dots leftY={11.6} r={1.02} />;
  if (state === 'completed') return <path d="M8.7 11.85q1.3-1.8 2.6 0m5.4 0q1.3-1.8 2.6 0" strokeWidth="1.12" />;
  return <LopEyes state={state} personality="warm" />;
}

/** A decorative accent beside a text status, never the only state signal. */
export function AgentMood({ state, companion = false, personality = companion ? 'bright' : 'warm' }: {
  state: LopMood; companion?: boolean | 'dock'; personality?: LopPersonality;
}) {
  const dock = companion === 'dock';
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
    className="agent-mood" data-mood={state} data-lop-personality={state === 'completed' ? personality : undefined} data-lop-companion={companion ? true : undefined} data-lop-face={dock ? 'dock' : undefined}>
    {/* Original scalloped cloud outline; only the face and paws change with state. */}
    <path className="lop-coat" data-lop-outline="true" d={companion ? "M14 2.6Q12.3.4 10.3 2.6Q6.1 1.6 5.8 6.4Q2.3 7.2 3.05 11.5Q.8 14.8 3.45 17.8Q4.5 18.25 5.7 20.2Q8.5 24.45 12 21.7Q14 19.9 16 21.7Q19.5 24.45 22.3 20.2Q23.5 18.25 24.55 17.8Q27.2 14.8 24.95 11.5Q25.7 7.2 22.2 6.4Q21.9 1.6 17.7 2.6Q15.7.4 14 2.6Z" : "M14 3Q12.8 1 11 3Q6.6 1.9 6.4 6Q2.2 6.7 3.2 10.9Q.9 14 3.5 17Q4.3 17.2 5.9 19Q8.6 22.9 12 20Q14 18.4 16 20Q19.4 22.9 22.1 19Q23.7 17.2 24.5 17Q27.1 14 24.8 10.9Q25.8 6.7 21.6 6Q21.4 1.9 17 3Q15.2 1 14 3Z"} />
    {companion && !dock && !quiet && <g className="lop-paws" strokeWidth="1.05">
      <ellipse cx="8" cy="19" rx="2.05" ry="1.7" />
      <ellipse cx="20" cy="19" rx="2.05" ry="1.7" />
    </g>}
    <g className="agent-mood-eyes">
      {dock ? <DockEyes state={state} /> : <LopEyes state={state} personality={personality} />}
    </g>
    {!dock && state === 'completed' && personality !== 'quiet' && <g className="lop-cheeks" strokeWidth=".95" opacity=".48">
      <path d="M6.95 14.4h1.25m11.6 0h1.25" />
    </g>}
    {state === 'waiting' ? <circle className="lop-mouth" cx="14" cy="15" r={dock ? .8 : 1.08} strokeWidth={dock ? 1 : 1.15} />
      : <path className={state === 'completed' && companion ? 'lop-mouth lop-smile' : 'lop-mouth'}
          d={dock ? dockMouth[state] ?? mouth[state] : state === 'completed' && personality !== 'bright' ? 'M12.25 14.45q1.75 1.95 3.5 0' : mouth[state]}
          fill={!dock && state === 'completed' && personality === 'bright' ? 'currentColor' : 'none'}
          strokeWidth={dock ? 1.12 : state === 'completed' && personality === 'bright' ? '.85' : '1.4'} />}
  </svg>;
}
