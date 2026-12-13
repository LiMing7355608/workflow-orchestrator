import './agent-mood.css';

type Mood = 'idle' | 'running' | 'completed' | 'waiting' | 'failed' | 'pending' | 'interrupted';

/** An accent beside a text status, never the provider identity or the only state signal. */
export function AgentMood({ state }: { state: Mood }) {
  const quiet = state === 'pending' || state === 'waiting' || state === 'interrupted';
  return <svg aria-hidden="true" focusable="false" viewBox="0 0 28 26" width="20" height="20"
    fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"
    className="agent-mood" data-mood={state}>
    <path d="M3.2 16Q1 13 3.5 10Q2.8 6 7.4 5.4Q8.3 1.8 12 3.3Q14 .9 16 3.3Q19.7 1.8 20.6 5.4Q25.2 6 24.5 10Q27 13 24.8 16Q25.3 18.4 22.6 19.5C19.3 24.3 16.9 20 14 20S8.7 24.3 5.4 19.5Q2.7 18.4 3.2 16Z" />
    <g className="agent-mood-eyes">
      {quiet ? <path d="M8.5 12.5h2.6m5.8 0h2.6" /> : state === 'completed'
        ? <path d="M8.4 12.5q1.5-2.6 3 0m5.2 0q1.5-2.6 3 0" />
        : <path d="M10 11.4v1.2m8-1.2v1.2" strokeWidth="2.4" />}
    </g>
    <path d={state === 'failed' ? 'M12.6 16q1.4-1.6 2.8 0' : quiet ? 'M13 15.5h2' : 'M12.6 15q1.4 1.9 2.8 0'} strokeWidth="1.45" />
  </svg>;
}
