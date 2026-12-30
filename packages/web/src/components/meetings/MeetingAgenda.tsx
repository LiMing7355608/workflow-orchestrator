import { ChevronDown } from 'lucide-react';
import { useMemo, useState } from 'react';
import { MarkdownText } from '../ui/MarkdownDocument';
import './meeting-agenda.css';

const emptyAgenda = '暂无会议议题';

export function agendaPreview(agenda: string) {
  const text = agenda.trim();
  if (!text) return emptyAgenda;
  const first = text.split(/\r\n|\n|\r/, 1)[0]!.trim();
  const characters = Array.from(first);
  // Keep the accessible summary short even for a very large, unbroken agenda.
  const preview = characters.slice(0, 180).join('');
  return preview + (characters.length > 180 || first.length < text.length ? '…' : '');
}

/** One quiet, keyboard-accessible line by default. The full agenda is parsed
 * only on demand; the preview hides when open so the first line isn't repeated. */
export function MeetingAgenda({ agenda, label = '会议议题', workspaceRoot, showPreview=true }: {
  agenda: string; label?: string; workspaceRoot?: string; showPreview?:boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const preview = useMemo(() => showPreview?agendaPreview(agenda):"", [agenda,showPreview]);
  return <details className="meeting-agenda" data-meeting-agenda data-preview={showPreview?"visible":"hidden"} onToggle={event => setExpanded(event.currentTarget.open)}>
    <summary>
      <span className="meeting-agenda-label">{label}</span>
      {showPreview&&<span className="meeting-agenda-preview">{preview}</span>}
      <ChevronDown className="meeting-agenda-chevron" aria-hidden="true" />
    </summary>
    {expanded && <div className="meeting-agenda-body workspace-scroll" tabIndex={0} role="region" aria-label={label + '完整内容'}>
      {agenda.trim() ? <MarkdownText text={agenda} /> : <p className="text-muted">{emptyAgenda}</p>}
      {workspaceRoot && <p className="meeting-agenda-location" title={workspaceRoot}>{workspaceRoot}</p>}
    </div>}
  </details>;
}
