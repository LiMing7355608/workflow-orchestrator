import { ArrowDown, ArrowUpRight, Send } from 'lucide-react';
import { useEffect, useRef, useState, type SetStateAction } from 'react';
import { fetchAgentActivity, fetchRoleMessages, HttpOperationError, submitRoleTurn, stopRoleTurn, subscribeRunEvents } from '../../lib/api';
import { ConversationProgress } from './ConversationProgress';
import { AgentReply } from './AgentReply';
import { SessionControls } from './SessionControls';
import { customerReply,readableCopy } from '../../lib/customer-reply';
import { cn } from '../../lib/cn';
import { formatDateTime } from '../../lib/format';
import { useLiveRefresh } from '../../lib/use-api';
import { useLiveSnapshot } from '../../lib/use-live-snapshot';
import type { AgentInterval, RoleDialogueView, RunRole } from '../../types/operations';
import type { WorkflowRunDetail } from '../../types/workflow';
import { chatModelId, chatModelLabel } from '../../lib/chat-presentation';
import { AgentAvatar } from '../agents/AgentIdentity';
import { Button } from '../ui/Button';
import { MarkdownText } from '../ui/MarkdownDocument';
import { CallTranscript } from './CallTranscript';

export const roleLabels: Record<RunRole, string> = { product: '产品经理', engineering: '工程师', review: '审查员' };
export const roleScopes: RunRole[] = ['product', 'engineering', 'review'];

export function roleForCall(call: AgentInterval): RunRole | undefined {
  if (call.role === 'dialogue') return call.roleScope;
  if (call.role === 'implement') return 'engineering';
  if (call.role === 'check' || call.role === 'review') return 'review';
  if (call.role === 'plan') return 'product';
  return undefined;
}

type PendingSend = { requestId: string; expectedAgentId: string; text: string; originalDraft: string };

export function RoleDialogue({ run, scope, initialCall, onForward, draft, setDraft }: {
  run: WorkflowRunDetail; scope: RunRole; initialCall?: AgentInterval | null; onForward: (text: string) => void;
  draft: string; setDraft: (update: SetStateAction<string>) => void;
}) {
  const { data: latest, loading, reload, refresh } = useLiveSnapshot(() => fetchRoleMessages(run.id, scope));
  const [cached, setCached] = useState(latest);
  useEffect(() => { if (latest) setCached(latest); }, [latest]);
  const data = latest ?? cached;
  const connectedOnce = Boolean(data);
  const { data: activity, refresh: reloadActivity } = useLiveSnapshot(() => fetchAgentActivity(run.id, false, true));
  const [livePreview, setLivePreview] = useState<RoleDialogueView['preview']>();
  useEffect(() => {
    if (!connectedOnce) return;
    return subscribeRunEvents((payload) => {
      if (payload.reconnected || payload.reset) { setLivePreview(undefined); return; }
      const preview = payload.rolePreview;
      if (payload.runId === run.id && preview?.scope === scope) setLivePreview(preview);
    });
  }, [connectedOnce, run.id, scope]);
  // Reply/stop facts update promptly. Model progress (including other roles) does
  // not reload the conversation snapshot. The task list has its own refresh budget.
  useLiveRefresh(connectedOnce, refresh, {
    runId: run.id, refreshIntervalMs: 16,
    accepts: ({ raw }) => raw?.scope === scope &&
      (raw.type === 'role.message' || raw.type === 'agent.activity' && raw.roleControl === true),
  });
  useLiveRefresh(connectedOnce, reloadActivity, {
    runId: run.id, refreshIntervalMs: 120,
    accepts: ({ raw }) => raw?.type === 'agent.activity' && !raw.scope,
  });
  const [call, setCall] = useState(initialCall?.role === 'dialogue' ? null : initialCall);
  const sendingLock = useRef(false);
  const [atLatest, setAtLatest] = useState(true);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const [unconfirmed, setUnconfirmed] = useState<PendingSend>();
  const [receiptTurn, setReceiptTurn] = useState<string>();
  const [showEarlier, setShowEarlier] = useState(false);
  const scroll = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const [stopping, setStopping] = useState(false);
  async function interrupt() {
    if (stopping || !latest?.agent || !latest.capabilities?.canStop) return;
    setStopping(true); setError('');
    try { await stopRoleTurn(run.id, scope, latest.agent.id, latest.capabilities.stopTurnId); } catch (failure) { setError((failure as Error).message); }
    finally { setStopping(false); reload(); }
  }
  const progress = run.events.filter(e=>e.nodeId?.startsWith('role-'+scope+'-') && e.kind && e.kind!=='thinking');
  const label = roleLabels[scope];
  const messages = data?.messages ?? [];
  const receiptWaiting = !!receiptTurn && !messages.some(m => m.turnId === receiptTurn);
  const busy = sending || receiptWaiting || data?.pending;
  const snapshotPreview = data?.preview;
  const currentPreview = snapshotPreview && (!livePreview ||
    snapshotPreview.turnId === livePreview.turnId && snapshotPreview.text.length > livePreview.text.length)
    ? snapshotPreview : livePreview ?? snapshotPreview;
  const preview = latest && currentPreview && !messages.some(m => m.turnId === currentPreview.turnId &&
    (m.role !== 'user' || m.interrupted)) ? currentPreview : undefined;

  // Resolve an ambiguous transport failure from the persisted user message, even if the POST response was lost.
  useEffect(() => {
    if (!unconfirmed || !latest?.messages.some(m => m.role === 'user' && m.turnId === 'role-' + scope + '-' + unconfirmed.requestId)) return;
    setDraft(current => current === unconfirmed.originalDraft ? '' : current);
    setUnconfirmed(undefined);
    setError('');
  }, [latest, scope, unconfirmed, setDraft]);
  // A receipt can arrive before the initial SSE subscription, or while the socket is down.
  useEffect(() => {
    if (!latest || !(receiptWaiting || unconfirmed || latest.pending)) return;
    const timer = window.setInterval(refresh, 1500);
    return () => window.clearInterval(timer);
  }, [receiptWaiting, unconfirmed, Boolean(latest), latest?.pending, refresh]);
  const calls = (activity?.intervals ?? []).filter((item) => roleForCall(item) === scope && item.role !== 'dialogue');
  const legacy = run.nodes.filter((node) => (scope === 'engineering' && node.type === 'implement') ||
    (scope === 'review' && node.type === 'review')).flatMap((node) =>
    (run.nodeConversations[node.id] ?? []).filter((entry) => entry.role === 'user' || entry.role === 'agent')
      .map((entry) => ({ ...entry, task: node.title })));

  useEffect(() => {
    if (scroll.current && !call && follow.current) scroll.current.scrollTop = scroll.current.scrollHeight;
  }, [messages.length, call, busy, preview?.text]);

  async function send(retry?: PendingSend) {
    if (sendingLock.current || !latest?.agent || (retry && retry.expectedAgentId !== latest.agent.id)) return;
    const text = draft.trim();
    let request = retry;
    if (!request) {
      if (!text || busy || unconfirmed || !latest?.available || !latest.agent?.id) return;
      request = { requestId: crypto.randomUUID(), text, expectedAgentId: latest.agent.id, originalDraft: draft };
    }
    const { originalDraft, ...payload } = request;
    sendingLock.current = true;
    setSending(true);
    setError('');
    try {
      const receipt = await submitRoleTurn(run.id, scope, payload);
      if (!receipt.accepted || receipt.turnId !== 'role-' + scope + '-' + payload.requestId) throw new Error('无法核对发送回执');
      setReceiptTurn(receipt.turnId);
      setUnconfirmed(undefined);
      setDraft(current => current === originalDraft ? '' : current);
      setCall(null);
      follow.current = true;
      setAtLatest(true);
    } catch (failure) {
      if (failure instanceof HttpOperationError && failure.status >= 400 && failure.status < 500) {
        setUnconfirmed(undefined);
        setError(failure.message);
      } else {
        setUnconfirmed(request);
        setError('暂未确认是否送达。重试会使用同一条发送记录。');
      }
    } finally {
      sendingLock.current = false;
      setSending(false);
      reload();
    }
  }

  return <>
    {(calls.length > 0 || latest?.capabilities?.canStop || latest?.capabilities?.stopping) &&
    <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-b border-line px-4 py-2">
      <SessionControls compact surface="role" value={latest?.capabilities} requesting={stopping} onStop={() => void interrupt()} />
      {calls.length > 0 && <details className="max-w-full rounded-lg border border-line px-2.5 py-1.5 text-[11px]">
        <summary className="cursor-pointer font-medium text-ink">任务调用 · {calls.length}</summary>
        <div className="workspace-scroll mt-1.5 max-h-40">
          {calls.map((item) => <button key={item.id} type="button" onClick={() => setCall(item)}
            className="flex w-full flex-wrap items-center gap-x-2 rounded px-1.5 py-1 text-left hover:bg-subtle">
            <span className="break-words text-ink">{item.title}</span><time className="text-muted" dateTime={item.startedAt}>{formatDateTime(item.startedAt)}</time>
          </button>)}
        </div>
      </details>}
    </div>}
    <div ref={scroll} className="workflow-thread workspace-scroll min-h-0 flex-1" tabIndex={0} aria-label={label + '对话'}
      onScroll={(event) => {
        const view = event.currentTarget;
        follow.current = view.scrollHeight - view.scrollTop - view.clientHeight < 80;
        setAtLatest(follow.current);
      }}>
      <div className="workflow-thread-inner space-y-4">
      {call ? <CallTranscript key={call.id} initial={call} run={run} onShowAll={() => setCall(null)} allLabel="返回角色对话" /> : <>
        {progress.length > 0 && <details aria-label="角色执行记录" className="rounded-lg border border-line p-2 text-xs">
          <summary className="cursor-pointer text-muted">角色执行记录</summary>
          <ConversationProgress events={progress} scope={scope} />
        </details>}
        {legacy.length > 0 && <details className="rounded-lg border border-line p-2.5 text-xs">
          <summary className="cursor-pointer text-muted">旧版节点留言 · {legacy.length} 条</summary>
          <div className="mt-2 space-y-2">{legacy.map((entry) => <div key={entry.task + entry.id}>
            <p className="text-[11px] text-muted">{entry.task} · {entry.role === 'user' ? '你' : '回执'} · {formatDateTime(entry.at)}</p>
            {entry.role==='agent'?<AgentReply text={entry.text}/>:<MarkdownText text={entry.text} />}
          </div>)}</div>
        </details>}
        {messages.length > 60 && !showEarlier &&
          <Button size="sm" variant="ghost" onClick={() => { follow.current = false; setShowEarlier(true); }}>显示早期对话</Button>}
        {!messages.length && !busy && <div className="workflow-chat-empty">
          <AgentAvatar agentId={data?.agent?.id} label={data?.agent?.label ?? label} className="size-12" />
          <h3 className="mt-3 text-base font-semibold">和{label}聊聊</h3>
          <p className="mt-1.5 text-sm leading-relaxed text-muted">{loading && !data ? '正在读取会话…' : !data?.available ? '当前没有可用的角色会话。' :
            scope === 'product' ? '可以一起梳理需求、约束和验收标准。' : scope === 'engineering' ? '可以讨论实现方案、任务依赖或交付范围。' : '可以核对验收证据、风险或需要复查的地方。'}</p>
        </div>}
        {(showEarlier ? messages : messages.slice(-60)).map((message) => <div key={message.id} className="space-y-2">
          <article className="workflow-message min-w-0" data-speaker={message.role}>
          <div className="mb-1 flex flex-wrap items-center gap-2 text-[11px] text-muted">
            {message.role === 'agent' && <AgentAvatar agentId={message.author === data?.agent?.label || message.author === data?.agent?.id ? data?.agent?.id : undefined} label={message.author} className="size-6" />}
            <span className="font-semibold text-ink">{message.role === 'user' ? '你' : message.author}</span>
            {message.role === 'agent' && message.model && <span className="rounded-full bg-subtle px-1.5" title={chatModelId(message.model)}>{chatModelLabel(message.model)}</span>}
            <time dateTime={message.at}>{formatDateTime(message.at)}</time>
          </div>
          {message.role === 'agent' ? <AgentReply text={message.text}/> : <MarkdownText text={message.text} />}
          {message.interrupted && <p className="mt-1 text-xs text-muted">已发送，回复未完成。不会自动重发。</p>}
          {message.role === 'agent' && <Button size="sm" variant="ghost" className="mt-1 text-accent" onClick={() => onForward(readableCopy(customerReply(message.text),id=>run.nodes.find(n=>n.id===id)?.title || id))}>
            <ArrowUpRight className="size-3.5" />提交建议给总控
          </Button>}
          </article>
          {message.savedPartial && <article className="workflow-message min-w-0" data-speaker="agent" data-role-recovered={message.turnId}>
            <p className="mb-1 text-xs font-semibold text-muted">未完成回复 · 已保留的正文</p>
            <p className="whitespace-pre-wrap break-words text-sm leading-relaxed">{message.savedPartial}</p>
          </article>}
        </div>)}
        {preview && <article className="workflow-message min-w-0" data-speaker="agent" data-role-preview={preview.turnId}
          aria-label={label + '的实时回复'}>
          <div className="mb-1 flex items-center gap-2 text-[11px] text-muted">
            <AgentAvatar agentId={data?.agent?.id} label={data?.agent?.label ?? label} className="size-6" />
            <span className="font-semibold text-ink">{data?.agent?.label ?? label}</span>
            <span>正在回复</span>
          </div>
          <p className="whitespace-pre-wrap break-words text-sm leading-relaxed">{preview.text}</p>
        </article>}
      </>}
      </div>
    </div>
    <form className="workflow-composer" onSubmit={(event) => { event.preventDefault(); void send(); }}>
      <div className="workflow-composer-inner">
      {!atLatest && !call && <Button size="sm" variant="ghost" className="mb-1 text-accent" onClick={() => {
        follow.current = true; setAtLatest(true); const el = scroll.current; if (el) el.scrollTop = el.scrollHeight;
      }}><ArrowDown className="size-3.5" />回到最新消息</Button>}
      <div className="workflow-composer-box">
        <textarea rows={2} aria-label={'给' + label + '的消息'} maxLength={8000} value={draft} placeholder={'给' + label + '发消息…'}
          onChange={(event) => setDraft(event.target.value)} onKeyDown={event => {
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229) {
              event.preventDefault(); void send();
            }
          }} />
        <Button size="sm" type="submit" disabled={!latest?.available || busy || !!unconfirmed || !draft.trim()}><Send className="size-3.5" />发送</Button>
      </div>
      <div className="workflow-composer-meta">
        {!latest && !loading ? <span role="status">会话状态暂不可用，发送已暂停。<Button type="button" variant="link" size="sm" onClick={refresh}>重新读取</Button></span>
          : <span>{loading ? '正在读取会话…' : latest?.available ? '独立问答 · Enter 发送 · Shift+Enter 换行' : '会话不可发送，仍可查看历史'}</span>}
        {((busy && latest) || error) && <span role="status" className={cn(error ? 'text-danger' : 'text-muted')}>
          {error || (sending ? '正在发送…' : '已发送 · ' + label + '正在回复…')}
        </span>}
        {unconfirmed && (latest && unconfirmed.expectedAgentId !== latest.agent?.id
          ? <span role="status">角色绑定已变化，无法向其他成员重发此消息。</span>
          : <Button type="button" size="sm" variant="ghost" disabled={sending || !latest?.agent} onClick={() => void send(unconfirmed)}>重试发送</Button>)}
      </div>
      </div>
    </form>
  </>;
}
