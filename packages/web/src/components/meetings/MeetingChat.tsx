import { ChairReceipt } from './ChairReceipt';
import { beginNote, bookmark, editDraft, finishNote, readBookmark, readComposer, subscribeComposer } from './meeting-chat-session';
import { shortcutModifier } from '../../lib/platform';
import { Activity, ArrowDown, ArrowUp, ChevronDown, Clock3, MessageCircle, MessagesSquare, Radio, RefreshCw, WifiOff } from 'lucide-react';
import { useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { askMeetingChair, getRunEventConnection, sendMeetingNote, watchRunEventConnection, type RunEventConnection } from '../../lib/api';
import { formatClock } from '../../lib/format';
import type { AgentInterval, MeetingView } from '../../types/operations';
import { MeetingRoleMark, meetingRoleKind } from '../agents/MeetingRoleMark';
import { ChatAvatar } from '../run/ChatTurn';
import { ModelMark, ModelDisplay } from '../agents/ModelIdentity';
import { modelPresentation } from '../../lib/model-presentation';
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
        {current.length > 0 && <button type="button" aria-expanded={showDetails} aria-controls={activityId}
          onClick={() => setShowDetails(!showDetails)}>{showDetails ? '收起进展' : '查看进展'}<ChevronDown size={12} aria-hidden /></button>}
        <button type="button" onClick={onMonitor}>查看监控</button>
      </span>
    </header>
    {current.length > 0 && <ul id={activityId} hidden={!showDetails} aria-label="当前活动明细" tabIndex={current.length > 2 ? 0 : undefined}>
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
  return <div className="meeting-line" data-message-id={message.id}>
    {divider && <div className="meeting-round-divider">第 {message.round} 轮</div>}
    <article className="meeting-message" data-author={message.kind} data-tone={message.tone} aria-label={message.author + '的发言'}>
      {message.kind === 'agent' && !message.agentId && !message.agentLogo
        ? <MeetingRoleMark role={meetingRoleKind(message.author, false)} />
        : <ChatAvatar kind={message.kind === 'human' ? 'user' : message.kind} agentId={message.agentId}
            logo={message.agentLogo} label={message.author} />}
      <div className="meeting-message-content">
        <header className="meeting-message-meta">
          <strong>{message.author}</strong>
          {message.phase && <Badge tone={message.tone ?? 'blue'}>{message.phase==='主持人答复'?'答复':message.phase}</Badge>}
          {message.stance && <Badge tone={message.stance === '支持' ? 'green' : message.stance === '有异议' ? 'amber' : 'neutral'}>{message.stance}</Badge>}
          <time dateTime={message.at} title={new Date(message.at).toLocaleString('zh-CN')}>{formatClock(message.at)}</time>
        </header>
        <div className="meeting-bubble">
          {message.replyPreview && <small className="meeting-chair-reference" title={message.replyPreview}>回复：{message.replyPreview}</small>}
          {message.chairNote ? <ChairReceipt note={message.chairNote} text={message.text} /> : <ReadableReply text={message.text} previewAt={Infinity} />}
        </div>
        {message.delivery && <small className="meeting-chair-delivery" aria-live="polite">{message.delivery}</small>}
        {(message.model || message.reasoning || receipt) && <details className="meeting-message-details">
          <summary>发言详情</summary>
          <div className="meeting-receipt">
            {message.model && <span className="model-receipt-identity"><ModelMark raw={message.model} className="model-mark-small" /><ModelDisplay raw={message.model} />{modelPresentation(message.model).qualifier && <span> · {modelPresentation(message.model).qualifier}</span>}</span>}
            <ReasoningBadge value={message.reasoning} />
            {message.attempts != null && <span>本阶段调用 {message.attempts} 次</span>}
            {message.requestId && <span>请求 ID <code>{message.requestId}</code></span>}
          </div>
        </details>}
      </div>
    </article>
  </div>;
}

export function MeetingChat({ room, intervals, inProgress, reload, visible, speaker, onClearSpeaker, stale, onMonitor, tools }: {
  room: MeetingView; intervals: AgentInterval[]; inProgress: boolean; reload: () => void; visible: boolean;
  speaker: MeetingSpeaker | null; onClearSpeaker: () => void; stale: boolean; onMonitor: () => void; tools?: ReactNode;
}) {
  const help = useId();
  const { text: note, sending, error } = useSyncExternalStore(subscribeComposer, () => readComposer(room.id), () => readComposer(room.id));
  const [initial] = useState(() => {
    const old = readBookmark(room.id);
    return old?.speaker === speaker ? old.history : undefined;
  });
  const restore = useRef(initial);
  const priorSpeaker = useRef(speaker);
  const [limit, setLimit] = useState(initial?.limit ?? 80);
  const scroll = useRef<HTMLDivElement>(null);
  const follow = useRef(!initial);
  // A long reply is positioned at its beginning by us, not by the reader.
  const programmaticTop = useRef<number | null>(null);
  const [readingHistory, setReadingHistory] = useState(Boolean(initial));
  const seen = useRef(initial?.seen ?? 0);
  const prepend = useRef<{ height: number; top: number } | null>(null);
  const name = speaker === 'host' ? '主持人' : speaker?.slice(5);
  const all = useMemo(() => meetingTimeline(room, intervals)
    .filter((message) => !speaker || message.speaker === speaker), [room, intervals, speaker]);
  const windowed = meetingWindow(all.length, limit, readingHistory ? seen.current : null);
  const messages = all.slice(windowed.start, windowed.end);
  useLayoutEffect(() => {
    if (priorSpeaker.current === speaker) return;
    priorSpeaker.current = speaker;
    bookmark(room.id, speaker);
    restore.current = undefined; follow.current = true; seen.current = 0; prepend.current = null; programmaticTop.current = null; setReadingHistory(false); setLimit(80);
  }, [room.id, speaker]);
  useLayoutEffect(() => {
    const target = restore.current;
    const feed = scroll.current;
    if (!visible || !feed || !target) return;
    restore.current = undefined;
    const row = target.anchor && Array.from(feed.children).find(child => (child as HTMLElement).dataset.messageId === target.anchor);
    feed.scrollTop = row ? feed.scrollTop + row.getBoundingClientRect().top - feed.getBoundingClientRect().top - (target.offset ?? 0) : target.top;
    programmaticTop.current = feed.scrollTop;
  }, [visible, all.length]);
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

  const questionId=useRef<{room:string;text:string;id:string}|null>(null);
  const canAsk=Boolean(room.chairChat?.available);
  async function speak(interrupt: boolean, ask = !interrupt && canAsk) {
    if (stale || !beginNote(room.id, note)) return;
    try {
      // Filtering a speaker only changes what is displayed; it never opens a direct message.
      if(ask){
        const q=note.trim();
        if(questionId.current?.room!==room.id || questionId.current?.text!==q)questionId.current={room:room.id,text:q,id:crypto.randomUUID()};
        await askMeetingChair(room.id,q,questionId.current.id);
        questionId.current=null;
        if(speaker && speaker!=='host')onClearSpeaker();
      }else{await sendMeetingNote(room.id, note.trim(), interrupt);}

      finishNote(room.id, note);
    } catch (failure) { finishNote(room.id, note, (failure as Error).message || '发送失败，请重试。'); }
    finally { reload(); }
  }

  const disabled = !note.trim() || sending || stale;
  let previousRound: number | undefined;
  return <Card className="meeting-chat min-w-0 overflow-hidden" data-meeting-chat data-stale={stale}>
    <header className="meeting-chat-heading">
      <div className="meeting-chat-identity"><h2><MessageCircle size={17} aria-hidden />{name ? name + '的会议记录' : '会议群聊'}</h2>
        {speaker ? <button type="button" data-chat-clear onClick={onClearSpeaker}>查看群聊</button> : <span className="meeting-chat-count">{all.length} 条消息</span>}
      </div>
      {tools}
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
      if (atEnd) bookmark(room.id, speaker);
      else {
        // Locate the first visible message by bisection, not a full layout walk on every scroll.
        const top = view.getBoundingClientRect().top;
        let lo = 0, hi = view.children.length;
        while (lo < hi) { const mid = (lo + hi) >>> 1;
          if (view.children[mid]!.getBoundingClientRect().bottom <= top) lo = mid + 1; else hi = mid;
        }
        const row = view.children[lo] as HTMLElement | undefined;
        bookmark(room.id, speaker, { seen: seen.current, limit, top: view.scrollTop,
          anchor: row?.dataset.messageId, offset: row ? row.getBoundingClientRect().top - top : undefined });
      }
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
        follow.current = true; seen.current = all.length; bookmark(room.id, speaker); setReadingHistory(false);
      }}><ArrowDown size={14} aria-hidden="true" />{windowed.unread > 0 ? `查看 ${windowed.unread} 条新发言` : '回到最新发言'}</button>
    </div>}
    <form className="meeting-composer" data-meeting-composer onSubmit={event => { event.preventDefault(); void speak(false); }}>
      <label>
        <span className="sr-only">给主持人留言，群内可见</span>
        <textarea value={note} onChange={event => editDraft(room.id, event.target.value)} maxLength={4000}
          rows={1} aria-describedby={help} placeholder={canAsk ? '给主持人提问，答复在群内可见…' : '给会议留言，补充想法或约束…'}
          onKeyDown={event => {
            if (canAsk && room.chairChat?.pending || event.key !== 'Enter' || !(event.ctrlKey || event.metaKey) || event.nativeEvent.isComposing || event.repeat) return;
            event.preventDefault();
            void speak(false);
          }} />
      </label>
      {error && <Notice tone="error">{error}</Notice>}
      <div className="meeting-composer-actions">
        <span id={help}>{stale ? '草稿保留，恢复后再发送' : speaker ? '仅筛选发言，留言仍对群聊可见' : canAsk ? inProgress ? '本轮结束后由原主持人会话答复' : '提问由原主持人会话答复' : room.chairChat ? '尚无可续用的主持人会话，仅保存留言' : shortcutModifier + ' + Enter 发送'}
          {note.length >= 3600 && <span className="tabular-nums"> · {note.length}/4000</span>}
        </span>
        {inProgress && <Button type="button" data-meeting-send="interrupt" size="sm" variant="secondary" disabled={disabled}
          onClick={() => void speak(true)}>打断并发送</Button>}
        {canAsk && <Button type="button" size="sm" variant="secondary" data-meeting-send="note" disabled={disabled}
          onClick={()=>void speak(false,false)}>仅留言</Button>}
        <Button type="submit" data-meeting-send={canAsk ? 'chair' : 'note'} size="sm" disabled={disabled || (canAsk && room.chairChat?.pending)}>
          <ArrowUp size={15} aria-hidden />{sending ? '正在发送…' : canAsk ? room.chairChat?.pending ? '等待主持人' : '问主持人' : '发送'}
        </Button>
      </div>
    </form>
  </Card>;
}
