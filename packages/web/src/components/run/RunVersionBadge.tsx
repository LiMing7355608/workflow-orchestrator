import { Badge } from '../ui/Badge';
import { runGeneration, type RunVersionIdentity } from '../../lib/run-version';

/** Version is blue/neutral; status colours remain independent. */
export function RunVersionBadge({ run, className = '' }: { run: RunVersionIdentity; className?: string }) {
  const generation = runGeneration(run);
  if (!generation) return null;
  return <span data-run-version={'V' + generation} className="inline-flex shrink-0">
    <Badge tone={generation > 1 ? 'blue' : 'neutral'} className={'shrink-0 rounded-md px-1.5 py-0 font-semibold tabular-nums tracking-wide ' + className}
      title={'项目第 ' + generation + ' 版 · ' + (run.id ?? run.runId ?? '')}>V{generation}</Badge>
  </span>;
}
