import { BookOpen, Info, UsersRound, X } from 'lucide-react';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { reportLink } from '../../lib/meeting-document';

type Panel = 'members' | 'brief';
type Props = {
  id: string; count: number; report: boolean; stale: boolean; pending: boolean;
  members: (close: () => void) => ReactNode; brief: (close: () => void) => ReactNode;
};

// Native dialog keeps the underlying conversation mounted and inert. The feed,
// reading position and unsent text do not move when opening either drawer.
export function MeetingChatTools({ id, count, report, stale, pending, members, brief }: Props) {
  const [panel, setPanel] = useState<Panel | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const opener = useRef<HTMLButtonElement | null>(null);
  const uid = useId();
  useEffect(() => {
    if (!panel) return;
    const sheet = dialog.current;
    if (sheet && !sheet.open) sheet.showModal();
    return () => { if (sheet?.open) sheet.close(); };
  }, [panel]);
  function open(name: Panel, button: HTMLButtonElement) { opener.current = button; setPanel(name); }
  function close() {
    dialog.current?.close();
    setPanel(null);
    if (opener.current?.isConnected) opener.current.focus({ preventScroll: true });
  }
  return <div className="meeting-chat-tools" role="group" aria-label="群聊工具">
    {report && <Link className="meeting-plan-link" data-chat-plan to={reportLink(id)}
      title={stale ? '这份计划尚未包含最新讨论' : '查看本场会议交付的项目计划书'}><BookOpen aria-hidden size={15} />{stale ? '阅读上版计划' : '阅读计划书'}</Link>}
    <button type="button" aria-haspopup="dialog" aria-controls={panel === 'members' ? uid : undefined}
      data-chat-drawer="members" onClick={e => open('members', e.currentTarget)}><UsersRound size={15} aria-hidden />成员 <span>{count}</span></button>
    <button type="button" aria-haspopup="dialog" aria-controls={panel === 'brief' ? uid : undefined}
      data-chat-drawer="brief" onClick={e => open('brief', e.currentTarget)}><Info size={15} aria-hidden />群资料{pending && <span className="meeting-pending-flag">待裁决</span>}</button>
    {panel && <dialog ref={dialog} id={uid} className="meeting-chat-drawer" aria-labelledby={uid + '-title'} data-panel={panel}
      onCancel={event => { event.preventDefault(); close(); }}
      onClick={event => {
        if (event.target !== event.currentTarget) return;
        const rect = event.currentTarget.getBoundingClientRect();
        if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) close();
      }}>
      <header><h2 id={uid + '-title'}>{panel === 'members' ? '群成员' : '群资料'}</h2>
        <button className="meeting-drawer-close" type="button" onClick={close} aria-label="关闭面板，返回群聊" autoFocus><X aria-hidden size={18}/></button>
      </header>
      <div className={'meeting-drawer-body ' + (panel === 'members' ? 'meeting-left' : 'meeting-right')}>
        {panel === 'members' ? members(close) : brief(close)}
      </div>
    </dialog>}
  </div>;
}
