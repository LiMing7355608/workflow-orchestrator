import { useState } from 'react';
import { Link } from 'react-router-dom';
import { reportLink } from '../../lib/meeting-document';
import { fetchMeeting } from '../../lib/api';
import { useApiResource } from '../../lib/use-api';
import type { MeetingView } from '../../types/operations';
import { MarkdownText } from '../ui/MarkdownDocument';
import { Button, buttonStyles } from '../ui/Button';
import { MeetingMessage } from './MeetingChat';
import { meetingTimeline } from './meeting-timeline';
import { FocusedReviewPanel } from './FocusedReviewPanel';

export function MeetingTranscript({ ids }: { ids: string[] }) {
  const [index, setIndex] = useState(0);
  const id = ids[index] ?? ids[0];
  if (!id) return <p role="status">本次运行没有关联会议。</p>;
  return <>
    {ids.length > 1 && <nav className="flex flex-wrap gap-2 border-b border-line p-2" aria-label="选择来源会议">
      {ids.map((item, i) => <Button key={item} size="sm" variant={item === id ? 'primary' : 'secondary'}
        aria-pressed={item === id} onClick={() => setIndex(i)}>会议 {i + 1}</Button>)}
    </nav>}
    <TranscriptBody key={id} id={id} />
  </>;
}

function TranscriptBody({ id }: { id: string }) {
  const { data: room, loading, reload } = useApiResource<MeetingView | null>(() => fetchMeeting(id), null);
  if (!room) return <div role="status" className="m-auto p-5 text-sm text-muted">
    {loading ? '正在读取会议记录…' : <>无法读取来源会议。<Button variant="ghost" onClick={reload}>重新读取</Button></>}
  </div>;
  const messages = meetingTimeline(room, room.turns.map(turn => ({ ...turn, agentLabel: turn.agentId })).reverse());
  return <section className="meeting-chat min-h-0 flex-1 space-y-5 overflow-auto overscroll-contain p-4" aria-label="来源会议记录" tabIndex={0}>
    <header className="space-y-2 border-b border-line pb-3">
      <div className="flex items-center justify-between gap-2">
        <h3 className="font-semibold">{room.title} · {messages.length} 条记录</h3>
        <Button size="sm" variant="ghost" disabled={loading} onClick={reload}>刷新</Button>
      </div>
      <MarkdownText text={room.agenda} />
    </header>
    {messages.map((message, index) => <MeetingMessage key={message.id} message={message}
      divider={message.round !== undefined && message.round !== messages[index - 1]?.round} />)}
    {room.focused && <FocusedReviewPanel room={room} />}
    {room.report && room.reportOutcome && <Link to={reportLink(room.id)} className={buttonStyles({size:'sm',variant:'secondary'})}>查看项目计划书</Link>}
    {room.report && <details>
      <summary className="cursor-pointer font-semibold">查看会议原始执行规格{room.reportStale && '（待更新）'}</summary>
      <MarkdownText text={room.report} />
    </details>}
  </section>;
}
