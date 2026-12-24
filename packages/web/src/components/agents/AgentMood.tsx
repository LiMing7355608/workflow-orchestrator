import { useEffect, useRef } from 'react';
import { lopProfessionalFace, type LopProfession } from './LopProfession';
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

// Only the larger staff portrait has a stitched neckline. Occupation is never
// a glyph on the forehead or a substitute for the text status.
const stitching = {
  host:'M10.5 22.1l3.25 1.15-2.35 1.1zm6.95 0-3.2 1.15 2.4 1.1z',
  product:'M10.3 22.1l3.55 2.05 3.6-2.05',
  design:'M10.85 22.2l3.1 1.4 3.2-1.52m-3.2 1.52-1.5 2.15',
  engineering:'M10.9 22.12v2.4h6.2v-2.4m-4.55 2.55v.9',
  community:'M10.65 22.15q.75 2.15 3.35 1.05 2.6 1.05 3.35-1.05',
  growth:'M10.7 22.15l3.2 2.55 3.25-2.55m-1.68 2.42h1.85',
  risk:'M10.45 22.16l1.95 1.72 1.6-.83 1.68.83 1.78-1.72',
  verification:'M10.45 22.2l3.55 1.5 3.55-1.5m-3.55 1.5v1.46',
} satisfies Record<LopProfession,string>;

/** A decorative accent beside a text status, never the only state signal. */
export function AgentMood({ state, companion = false, personality = companion ? 'bright' : 'warm', profession, portrait = false }: {
  state: LopMood; companion?: boolean; personality?: LopPersonality; profession?: LopProfession; portrait?: boolean;
}) {
  const face = useRef<SVGSVGElement>(null);
  const previous = useRef(state);
  const professionalFace = lopProfessionalFace(profession, state);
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
  return <svg ref={face} aria-hidden="true" focusable="false" viewBox={portrait ? "0 0 28 28" : companion ? "0 -2 28 28" : "0 0 28 24"} width="20" height="20"
    fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"
    className="agent-mood" data-mood={state} data-lop-personality={state === 'completed' ? personality : undefined} data-lop-companion={companion || undefined} data-lop-role={profession} data-lop-portrait={portrait || undefined}>
    {portrait && <g className="lop-tailored-coat" aria-hidden="true">
      <path className="lop-shoulders" d="M5.42 26.4C5.6 22.45 8.35 20.56 12.72 20.35H15.27C19.75 20.55 22.48 22.55 22.62 26.4C17.1 27.5 10.96 27.5 5.42 26.4Z" />
      {profession && <path className="lop-stitch" d={stitching[profession]} />}
    </g>}
    {/* One silhouette in every state. The loose ears and little forelock read at 18px;
        coat lighting appears only on the larger portrait. No glyph is worn on the forehead. */}
    <path className="lop-coat" data-lop-outline="true" d="M5.65 8.45C6.15 5.68 8.88 3.72 12.42 3.79C13.22 2.39 14.92 2.09 16.12 2.54L15.28 3.76C18.5 3.37 21.12 4.9 22.37 7.19C24.51 8.37 25.81 10.42 25.37 13.05C25.06 15.02 24.19 16.21 22.82 16.44C21.78 19.8 18.49 21.88 14.04 21.88C9.94 21.88 6.91 20.28 5.57 17.3C3.71 17.57 2.6 16.19 2.7 14.01C2.83 11.46 3.99 9.5 5.65 8.45Z" />
    <path className="lop-ear-fold" d="M5.65 8.45C5.97 10.56 5.13 12.2 4.88 13.68M22.37 7.19C22.42 8.8 23.62 10.23 23.52 11.88" />
    <path className="lop-undercoat" d="M7.4 17.78C10.45 20.23 16.57 21.27 20.82 17.98C19.44 20.01 17.46 20.88 14.04 20.88C11.08 20.88 8.58 19.77 7.4 17.78Z" />
    {companion && !quiet && <g className="lop-paws" strokeWidth="1.05">
      <ellipse cx="8" cy="19" rx="2.05" ry="1.7" />
      <ellipse cx="20" cy="19" rx="2.05" ry="1.7" />
    </g>}
    <g className="agent-mood-eyes">
      {professionalFace ? <path d={professionalFace.eyes} strokeWidth="1.50" /> : <LopEyes state={state} personality={personality} />}
    </g>
    {state === 'completed' && (!profession || profession === 'community') && personality !== 'quiet' && <g className="lop-cheeks" strokeWidth=".95" opacity=".48">
      <path d="M6.95 14.4h1.25m11.6 0h1.25" />
    </g>}
    {state === 'waiting' ? <circle className="lop-mouth" cx="14" cy="15" r="1.08" strokeWidth="1.15" />
      : <path className={state === 'completed' && companion ? 'lop-mouth lop-smile' : 'lop-mouth'}
          d={professionalFace?.mouth ?? (state === 'completed' && personality !== 'bright' ? 'M12.25 14.45q1.75 1.95 3.5 0' : mouth[state])}
          fill={state === 'completed' && personality === 'bright' ? 'currentColor' : 'none'}
          strokeWidth={state === 'completed' && personality === 'bright' ? '.85' : '1.4'} />}
  </svg>;
}
