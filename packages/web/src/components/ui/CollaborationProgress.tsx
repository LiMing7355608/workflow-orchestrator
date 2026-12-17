import type { CSSProperties } from 'react';
import type { RunStatus } from '../../types/workflow';
import { AgentMood } from '../agents/AgentMood';
import './collaboration-progress.css';

const moods = {
  running: 'running', completed: 'completed', failed: 'failed',
  draft: 'idle', paused: 'interrupted', waiting_for_boss: 'waiting',
} as const satisfies Record<RunStatus, string>;

/** The numerator changes only on a real task-state update. The rail animates
 * between confirmed counts; the character’s motion does not imply more work. */
export function CollaborationProgress({ done, total, status, active = false }: {
  done: number; total: number; status: RunStatus; active?: boolean;
}) {
  if (!Number.isInteger(total) || total < 1) return null;
  const count = Number.isInteger(done) ? Math.min(total, Math.max(0, done)) : 0;
  const ratio = count / total;
  return <div className="collaboration-progress" role="progressbar" aria-label="已完成任务"
    aria-valuemin={0} aria-valuemax={total} aria-valuenow={count} aria-valuetext={count + ' / ' + total + ' 项已完成'}
    data-progress-state={status} data-progress-active={active && status === 'running'}
    style={{ '--progress-ratio': ratio, '--progress-x': `${ratio * 100}%` } as CSSProperties}>
    <div className="collaboration-progress-rail" aria-hidden="true">
      <div className="collaboration-progress-track"><i /></div>
      <div className="collaboration-progress-position"><span className="collaboration-progress-lop">
        <AgentMood state={status === 'running' && !active ? 'idle' : moods[status]} companion />
      </span></div>
    </div>
  </div>;
}
