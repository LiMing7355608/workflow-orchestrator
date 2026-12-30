import { ArrowRight, Compass } from 'lucide-react';
import { runCue } from '../../lib/run-focus';
import type { WorkflowRunDetail } from '../../types/workflow';

import { RunCompletionActions } from './VersionIteration';

export function RunFocus({ inMonitor, run, showActions, onNode, onView, onFailure, onDelivery }: {
  inMonitor?:boolean; run: WorkflowRunDetail; showActions?: boolean; onFailure?: (id?: string) => void; onNode: (id: string) => void;
  onDelivery?: () => void;
  onView: (view: 'events' | 'plan' | 'monitor') => void;
}) {
  const cue = run.conditionalDelivery?{title:run.conditionalDelivery.status==='conditional-completed'?'条件交付完成':'条件交付待审批',detail:'原候选包与两次审查回执均保留；正式验收未签收',link:'查看回执',target:'supervisor' as const,tone:'done' as const}:runCue(run);
  if(inMonitor && cue.tone==='normal' && cue.target==='monitor' && !run.iteration)return null;
  return <section className="run-focus" data-tone={cue.tone} aria-label="当前运行重点">
    <Compass className="size-4 shrink-0" aria-hidden="true" />
    <strong>{cue.title}</strong><span className="run-focus-detail" title={cue.detail}>{cue.detail}</span>
    <button type="button" className="run-focus-action" onClick={() => {
      if (cue.tone === 'danger' && onFailure && (cue.nodeId || run.status === 'failed')) { onFailure(cue.nodeId); return; }
      if (cue.target === 'node') { if (cue.nodeId) onNode(cue.nodeId); }
      else if (cue.target === 'supervisor') onDelivery?.();
      else onView(cue.target);
    }}>{cue.link}<ArrowRight className="size-3" aria-hidden="true" /></button>
    {showActions && !run.conditionalDelivery && (run.status === 'completed' || run.iteration) && <RunCompletionActions key={run.id} run={run} />}
  </section>;
}
