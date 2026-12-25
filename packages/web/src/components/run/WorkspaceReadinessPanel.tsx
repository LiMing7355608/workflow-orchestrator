import { CircleCheck, CircleAlert, FolderSearch, Info } from 'lucide-react';
import { probeHints, type WorkspaceProbe } from '../../lib/workspace-probes';
import { Button } from '../ui/Button';

export function WorkspaceReadinessPanel({ probe, disabled, onInspect }: {
  probe: WorkspaceProbe; disabled: boolean; onInspect: () => void;
}) {
  const { result, phase, blocked } = probe;
  const busy = phase === 'checking';
  return <section className="new-run-preflight mt-2 text-xs" aria-label="项目环境预检">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <span className="flex items-center gap-1.5 text-muted"><FolderSearch className="size-4" aria-hidden="true" />{phase === 'unchecked' ? '环境未检查（可选）' : '项目环境预检'}</span>
      <Button type="button" size="sm" variant="ghost" title="只读取环境，不运行项目命令" disabled={disabled || busy} onClick={onInspect}>
        {busy ? '检查中…' : phase !== 'unchecked' ? '重新检查' : '检查环境'}
      </Button>
    </div>
    <div aria-live="polite" className="space-y-1.5 leading-5 text-muted">
      {phase !== 'unchecked' && <p>{probeHints[phase]}{blocked && phase === 'unavailable' ? '上次检查未通过，仍需重新检查。' : ''}</p>}
      {result && <ul className="space-y-1.5">
        {result.checks.map(check => {
          const Icon = check.status === 'observed' ? CircleCheck : check.status === 'blocked' ? CircleAlert : Info;
          return <li key={check.label} data-workspace-check={check.status} className="flex items-start gap-1.5 [overflow-wrap:anywhere]">
            <Icon aria-hidden="true" className={'mt-0.5 size-3.5 shrink-0 ' + (check.status === 'blocked' ? 'text-danger' : check.status === 'observed' ? 'text-success' : 'text-accent')}/>
            <span><strong className="text-ink">{check.label}：</strong>{check.detail}</span>
          </li>;
        })}
      </ul>}
    </div>
  </section>;
}
