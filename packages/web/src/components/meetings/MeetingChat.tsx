import { shortcutModifier } from '../../lib/platform';
import { Activity, ArrowDown, ArrowUp, Clock3, MessageCircle, MessagesSquare, Radio, RefreshCw, WifiOff } from 'lucide-react';
import { useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { getRunEventConnection, inviteMeetingMember, sendMeetingNote, watchRunEventConnection, type RunEventConnection } from '../../lib/api';
import { formatClock } from '../../lib/format';
import type { AgentInterval, MeetingView } from '../../types/operations';
import { ChatAvatar } from '../run/ChatTurn';
import { modelLabel } from '../agents/AgentModelField';
import { ReasoningBadge } from '../agents/ReasoningBadge';
import { useMonitorClock } from '../monitor/MonitorTimeline';
import { Badge } from '../ui/Badge';
import { Button } from '../ui/Button';
import { Card } from '../ui/Card';
import { ReadableReply } from '../ui/ReadableReply';
import { Notice } from '../ui/Workspace';
import { isMeetingHost, type MeetingSpeaker } from './MeetingFlow';
import { meetingWindow } from './meeting-records';
import { meetingTimeline } from './meeting-timeline';
import './meeting-chat.css';

const channelLabels: Record<RunEventConnection, string> = {
  idle: '未订阅事件', connecting: '连接事件流', syncing: '同步事件中', live: '事件流已连接',
  reconnecting: '事件流重连中', unavailable: '事件流不可用',
};
const idle = (): RunEventConnection => 'idle';
const compactActivityQuery = '(max-width: 40rem)';
const compactActivity = () => typeof window !== 'undefined' && window.matchMedia?.(compactActivityQuery).matches === true;
function onCompactActivity(change: () => void) {
  const query = window.matchMedia?.(compactActivityQuery);
  query?.addEventListener('change', change);
  return () => query?.removeEventListener('change', change);
}
type Snapshot = { stale: boolean; lastSuccessAt?: number; reload: () => void };

export function MeetingConnection({ stale, lastSuccessAt, reload }: Snapshot) {
  const connection = useSyncExternalStore(watchRunEventConnection, getRunEventConnection, idle);
  const trouble = stale || connection === 'unavailable' || connection === 'reconnecting';
  const at = lastSuccessAt && new Date(lastSuccessAt).toISOString();
  return <div className="meeting-sync" data-meeting-connection={connection} data-trouble={trouble}>
    <span role="status">{trouble ? <WifiOff size={14} aria-hidden /> : <Radio size={15} aria-hidden />}
      {stale ? '会议更新中断' : channelLabels[connection]}</span>
    {at && <time dateTime={at} title={'上次成功读取会议：' + new Date(at).toLocaleString('zh-CN')}>
      上次读取 {formatClock(at)}
    </time>}
    <button type="button" data-meeting-refresh aria-label="刷新会议记录" title="刷新会议记录" onClick={reload}>
      <RefreshCw size={14} aria-hidden />
    </button>
  </div>;
}

// Timing is elapsed wall time for this stage, not estimated model time or a progress percentage.
function elapsed(now: number, at: string) {
  const seconds = Math.floor((now - Date.parse(at)) / 1000);
  if (!Number.isFinite(seconds) || seconds < 0) return '—';
  return seconds < 60 ? seconds + ' 秒' : Math.floor(seconds / 60) + ' 分 ' + seconds % 60 + ' 秒';
}

export function MeetingActivity({ intervals, visible, organizing, onMonitor }: {
  intervals: AgentInterval[]; visible: boolean; organizing: boolean; onMonitor: () => void;
}) {
  const compact = useSyncExternalStore(onCompactActivity, compactActivity, () => false);
  const [showDetails, setShowDetails] = useState(false);
  const activityId = useId();
  const current = intervals.filter(turn => turn.status === 'running' && !turn.skipped && !turn.finishedAt);
  const now = useMonitorClock(visible && current.length > 0);
  const queued = current.filter(turn => turn.queue).length;
  const active = current.length - queued;
  return <section className="meeting-now" data-meeting-speaking aria-label="本场会议活动">
    <header>
      <span role="status"><Activity size={15} aria-hidden />
        {current.length ? [active && active + ' 项处理中', queued && queued + ' 项排队'].filter(Boolean).join(' · ') :
          organizing ? '正在准备角色分配' : '会议进行中，等待下一项活动'}
      </span>
      <span className="meeting-activity-actions">
        {compact && current.length > 0 && <button type="button" aria-expanded={showDetails} aria-controls={activityId}
          onClick={() => setShowDetails(!showDetails)}>{showDetails ? '收起明细' : '活动明细'}</button>}
        <button type="button" onClick={onMonitor}>查看监控</button>
      </span>
    </header>
    {current.length > 0 && <ul id={activityId} hidden={compact && !showDetails} aria-label="当前活动明细" tabIndex={current.length > 2 ? 0 : undefined}>
      {current.map(turn => {
        const started = turn.queue?.queuedAt ?? turn.startedAt;
        const activity = turn.queue ? (turn.queue.reason === 'model' ? '等待模型名额' : '等待总并发名额') :
          turn.observedAt && turn.progress ? turn.progress : turn.progress?.trim() ? '已收到输出片段' : '等待客户端回传';
        const name = isMeetingHost(turn) ? '主持人' : turn.lane || turn.agentLabel;
        return <li key={turn.id} data-stage={turn.queue ? 'queued' : 'active'}>
          <strong title={name}>{name}</strong>
          <span title={turn.title}>{turn.title}</span>
          <small title={turn.observedAt ? '上次反馈 ' + formatClock(turn.observedAt) + '，距今 ' + elapsed(now, turn.observedAt) : undefined}>{turn.queue ? <Clock3 size={12} aria-hidden /> : <Activity size={12} aria-hidden />}{activity}</small>
          <time dateTime={started} title={(turn.queue ? '开始排队 ' : '阶段开始 ') + formatClock(started)}>{elapsed(now, started)}</time>
        </li>;
      })}
    </ul>}
  </section>;
}

type Entry = ReturnType<typeof meetingTimeline>[number];

export function MeetingMessage({ message, divider }: { message: Entry; divider: boolean }) {

  const receipt = Boolean(message.requestId || message.attempts);
  return <div className="meeting-line">
    {divider && <div className="meeting-round-divider">第 {message.round} 轮</div>}
    <article className="meeting-message" data-author={message.kind} data-tone={message.tone} aria-label={message.author + '的发言'}>
      <ChatAvatar kind={message.kind === 'human' ? 'user' : message.kind} agentId={message.agentId}
        logo={message.agentLogo} label={message.author} />
      <div className="meeting-message-content">
        <header className="meeting-message-meta">
          <strong>{message.author}</strong>
          {message.phase && <Badge tone={message.tone ?? 'blue'}>{message.phase}</Badge>}
          {message.stance && <Badge tone={message.stance === '支持' ? 'green' : message.stance === '有异议' ? 'amber' : 'neutral'}>{message.stance}</Badge>}
          <time dateTime={message.at} title={new Date(message.at).toLocaleString('zh-CN')}>{formatClock(message.at)}</time>
        </header>
        <div className="meeting-bubble">
          <ReadableReply text={message.text} previewAt={Infinity} />
        </div>
        {(message.model || message.reasoning || receipt) && <footer className="meeting-receipt">
          {message.model && <span className="truncate" title={message.model}>{modelLabel(message.model)}</span>}
          <ReasoningBadge value={message.reasoning} />
          {receipt && <details>
            <summary>调用明细</summary>
            {message.attempts != null && <p>本阶段调用 {message.attempts} 次</p>}
            {message.requestId && <p>请求 ID <code>{message.requestId}</code></p>}
          </details>}
        </footer>}
      </div>
    </article>
  </div>;
}

export function MeetingChat({ room, intervals, inProgress, reload, visible, speaker, onClearSpeaker, stale, onMonitor }: {
  room: MeetingView; intervals: AgentInterval[]; inProgress: boolean; reload: () => void; visible: boolean;
  speaker: MeetingSpeaker | null; onClearSpeaker: () => void; stale: boolean; onMonitor: () => void;
}) {
  const help = useId();
  const [note, setNote] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const [expanded, setExpanded] = useState(false);
  const [limit, setLimit] = useState(80);
  const scroll = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  // A long reply is positioned at its beginning by us, not by the reader.
  const programmaticTop = useRef<number | null>(null);
  const [readingHistory, setReadingHistory] = useState(false);
  const seen = useRef(0);
  const prepend = useRef<{ height: number; top: number } | null>(null);
  const name = speaker === 'host' ? '主持人' : speaker?.slice(5);
  const all = useMemo(() => meetingTimeline(room, intervals)
    .filter((message) => !speaker || message.speaker === speaker), [room, intervals, speaker]);
  const windowed = meetingWindow(all.length, limit, readingHistory ? seen.current : null);
  const messages = all.slice(windowed.start, windowed.end);
  useLayoutEffect(() => {
    follow.current = true; seen.current = 0; prepend.current = null; programmaticTop.current = null; setReadingHistory(false); setLimit(80);
  }, [speaker]);
  useLayoutEffect(() => {
    const view = scroll.current;
    if (view && prepend.current && visible) {
      view.scrollTop = prepend.current.top + view.scrollHeight - prepend.current.height;
      prepend.current = null;
    }
  }, [limit, visible]);
  useLayoutEffect(() => {
    const panel = scroll.current;
    if (!visible || !panel || !follow.current) return;
    const previousTop = panel.scrollTop;
    const newest = panel.lastElementChild;
    // A long reply should open at its first line. Explicit jumps to the latest stay at the end.
    if (all.length > seen.current && newest && newest.clientHeight > panel.clientHeight) {
      panel.scrollTop += newest.getBoundingClientRect().top - panel.getBoundingClientRect().top;
    } else {
      panel.scrollTop = panel.scrollHeight;
    }
    if (Math.abs(previousTop - panel.scrollTop) > 0.5) programmaticTop.current = panel.scrollTop;
    seen.current = all.length;
  }, [all.length, inProgress, speaker, visible, readingHistory]);

  async function speak(interrupt: boolean, invite = false) {
    if (!note.trim() || sending || stale) return;
    setSending(true);
    setError('');
    try {
      if (invite && speaker?.startsWith('role:')) await inviteMeetingMember(room.id, speaker.slice(5), note.trim());
      else await sendMeetingNote(room.id, note.trim(), interrupt);
      // The user may already be composing the next note when the previous POST resolves.
      setNote(current => current === note ? '' : current);
    }
    catch (failure) { setError((failure as Error).message); }
    finally { setSending(false); reload(); }
  }

  const disabled = !note.trim() || sending || stale;
  let previousRound: number | undefined;
  return <Card className="meeting-chat min-w-0 overflow-hidden" data-meeting-chat data-expanded={expanded} data-stale={stale}>
    <header className="meeting-chat-heading">
      <h2><MessageCircle size={16} aria-hidden />{name ? name + '的会议记录' : '会议群聊'}</h2>
      {speaker ? <Button size="sm" variant="ghost" onClick={onClearSpeaker}>查看群聊</Button> :
        <span className="meeting-chat-count">{all.length} 条记录</span>}
      <Button size="sm" variant="secondary" aria-pressed={expanded} onClick={() => setExpanded(!expanded)}>
        {expanded ? '恢复分栏' : '展开群聊'}
      </Button>
    </header>
    {inProgress && !stale && <MeetingActivity intervals={intervals} visible={visible} organizing={room.status === 'organizing'} onMonitor={onMonitor} />}
    <div ref={scroll} onScroll={() => {
      const view = scroll.current;
      if (!view || !visible) return;
      if (programmaticTop.current !== null) {
        const ours = Math.abs(view.scrollTop - programmaticTop.current) <= .5;
        programmaticTop.current = null;
        if (ours) return;
      }
      const atEnd = view.scrollHeight - view.scrollTop - view.clientHeight < 48;
      if (follow.current) seen.current = all.length;
      follow.current = atEnd;
      if (atEnd) seen.current = all.length;
      setReadingHistory(!atEnd);
    }} className="meeting-chat-feed" role="log" aria-relevant="additions" aria-live={readingHistory || stale || !visible ? 'off' : 'polite'} aria-label="会议发言" tabIndex={0}>
      {!messages.length && <div className="meeting-empty" data-meeting-empty>
        <MessagesSquare size={24} aria-hidden />
        <strong>{name ? '这个角色还没有发言' : '还没有发言'}</strong>
        <span>{name ? '切回群聊，查看其他成员的讨论。' : inProgress ? '收到完整回复后，会按轮次显示在这里。' : '你可以先补充约束，或在分配角色后开始研判。'}</span>
      </div>}
      {windowed.start > 0 && <Button size="sm" variant="secondary" onClick={() => { const feed = scroll.current;
        if (feed) {
          prepend.current = { height: feed.scrollHeight, top: feed.scrollTop };
          feed.focus({ preventScroll: true });
        }
        if (follow.current) seen.current = all.length;
        follow.current = false; setReadingHistory(true); setLimit(limit + 80); }}>查看更早的记录</Button>}
      {messages.map((message) => {
        const divider = message.round !== undefined && message.round !== previousRound;
        if (message.round !== undefined) previousRound = message.round;
        return <MeetingMessage key={message.id} message={message} divider={divider} />;
      })}
    </div>
    {readingHistory && <div className="meeting-follow-bar">
      <span>正在查看历史记录</span>
      <button type="button" onClick={() => {
        const feed = scroll.current;
        if (feed) { feed.scrollTop = feed.scrollHeight; feed.focus({ preventScroll: true }); }
        follow.current = true; seen.current = all.length; setReadingHistory(false);
      }}><ArrowDown size={14} aria-hidden="true" />{windowed.unread > 0 ? `查看 ${windowed.unread} 条新发言` : '回到最新发言'}</button>
    </div>}
    <form className="meeting-composer" data-meeting-composer onSubmit={event => { event.preventDefault(); void speak(false); }}>
      <label>
        <span className="sr-only">向群聊发言</span>
        <textarea value={note} onChange={event => setNote(event.target.value)} maxLength={4000}
          rows={2} aria-describedby={help} placeholder="补充约束、提出问题，或纠正讨论方向…"
          onKeyDown={event => {
            if (event.key !== 'Enter' || !(event.ctrlKey || event.metaKey) || event.nativeEvent.isComposing || event.repeat) return;
            event.preventDefault();
            void speak(false);
          }} />
      </label>
      {error && <Notice tone="error">{error}</Notice>}
      <div className="meeting-composer-actions">
        <span id={help}>{stale ? '草稿保留，恢复后再发送' : speaker ? '发言对群聊可见' : shortcutModifier + ' + Enter 发送'}
          {note.length >= 3600 && <span className="tabular-nums"> · {note.length}/4000</span>}
        </span>
        {speaker?.startsWith('role:') && !room.rosterNeedsReview &&
          <Button type="button" data-meeting-send="invite" size="sm" variant="secondary" disabled={disabled || inProgress}
            onClick={() => void speak(false, true)}>请所选成员回应</Button>}
        {inProgress && <Button type="button" data-meeting-send="interrupt" size="sm" variant="secondary" disabled={disabled}
          onClick={() => void speak(true)}>打断并发送</Button>}
        <Button type="submit" data-meeting-send="note" size="sm" disabled={disabled}>
          <ArrowUp size={15} aria-hidden />{sending ? '正在发送…' : '发送发言'}
        </Button>
      </div>
    </form>
  </Card>;
}
