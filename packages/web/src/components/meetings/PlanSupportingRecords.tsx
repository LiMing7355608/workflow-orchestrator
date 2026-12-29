import { Download, ListChecks, X } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import type { MeetingView } from '../../types/operations';
import { Button, buttonStyles } from '../ui/Button';
import { MeetingTaskPlan } from './FocusedReviewPanel';
import { MeetingDecisionRehearsal } from './MeetingDecisionRehearsal';

/** Optional, on-demand detail in the document reader, not a second delivery screen
 * in the meeting. Opening the drawer never starts a task or submits a decision. */
export function PlanSupportingRecords({ room }: {room: MeetingView}) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null), dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    if (!open) return;
    const sheet = dialog.current;
    if (sheet && !sheet.open) sheet.showModal();
    return () => { if (sheet?.open) sheet.close(); };
  }, [open]);
  function close() { dialog.current?.close(); setOpen(false); trigger.current?.focus({preventScroll:true}); }
  const focus = room.focused;
  if (!focus || (!focus.plan && focus.phase !== 'delivered')) return null;
  return <>
    <Button ref={trigger} size="sm" variant="ghost" aria-haspopup="dialog" onClick={() => setOpen(true)}>
      <ListChecks size={14} aria-hidden="true"/>任务与决策记录
    </Button>
    {open && <dialog ref={dialog} className="plan-supporting-dialog" aria-labelledby={titleId}
      onCancel={event => {event.preventDefault(); close();}}>
      <header><div><small>项目计划书 · 第 {focus.number} 轮</small><h2 id={titleId}>任务与决策记录</h2></div>
        <Button autoFocus size="sm" variant="ghost" aria-label="关闭记录，返回计划书" onClick={close}><X size={18} aria-hidden="true"/></Button>
      </header>
      <div className="plan-supporting-body">
        {focus.phase === 'delivered' && <a href={'/api/meetings/' + encodeURIComponent(room.id) + '/handoff'} download
          className={buttonStyles({variant:'secondary',size:'sm'})}><Download size={14} aria-hidden="true"/>下载任务与决策记录</a>}
        {focus.plan && <MeetingTaskPlan tasks={focus.plan.tasks} review={focus}/>}
        <MeetingDecisionRehearsal room={room} stale={room.reportStale}/>
      </div>
    </dialog>}
  </>;
}
