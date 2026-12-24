import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { fetchMemberChannels, fetchRoleMessages, type MemberChannel } from '../../lib/api';
import { useLiveRefresh } from '../../lib/use-api';
import { useLiveSnapshot } from '../../lib/use-live-snapshot';
import { ChatFollow, ChatTurn } from './ChatTurn';
import { formatClock } from '../../lib/format';
import type { WorkflowRunDetail } from '../../types/workflow';
import { Button } from '../ui/Button';
import { RoundedSelect } from '../ui/RoundedSelect';
import { AgentReply, ReplyScope } from './AgentReply';
import { channelKey, chooseMemberChannel, memberRows, type MemberMessage, type MemberRow } from './member-chat-model';
import { AgentAvatar, agentTone } from '../agents/AgentIdentity';

export interface ChatMember {
  id: string; label: string; logo?: string; preferredNodeId?: string;
  taskIds: string[]; roleId?: string; roleLabel?: string;
}
interface Props {
  run: WorkflowRunDetail; member: ChatMember; onClose: () => void; onDiscuss: (id?: string) => void;
}

export function MemberChatPanel(props: Props) {
  return createPortal(<MemberChatSurface key={props.run.id + ':' + props.member.id} {...props} />, document.body);
}

export function MemberChatSurface({ run, member, onClose, onDiscuss }: Props) {
  const modal = useRef<HTMLDialogElement>(null);
  const [selected, setSelected] = useState('');
  const bindings = useLiveSnapshot(() => fetchMemberChannels(run.id, member.id));
  useLiveRefresh(bindings.connected, bindings.refresh, { runId: run.id, accepts: ({ raw }) =>
    raw?.type === 'dag.amended' || raw?.type === 'run.frozen' });
  // A CLI can host several roles/models. Never show a sibling card's tasks or
  // attach legacy CLI-wide role records to a specific meeting persona.
  const channels = bindings.data?.agentId === member.id ? bindings.data.channels.filter(c =>
    c.kind === 'role' ? !member.roleId : member.taskIds.includes(c.id) && run.nodes.some(n =>
      n.id === c.id && n.agentId === member.id && n.meetingRoleId === member.roleId)) : [];
  const channel = chooseMemberChannel(channels, selected, member.preferredNodeId);

  useEffect(() => {
    const dialog = modal.current;
    if (!dialog) return;
    const el = document.activeElement;
    dialog.showModal();
    return () => {
      dialog.close();
      if (el instanceof HTMLElement && el.isConnected) el.focus();
    };
  }, []);

  return <dialog data-member-chat={member.id} ref={modal} aria-label={member.label + '工作记录'}
    onCancel={e => { e.preventDefault(); onClose(); }} onClick={e => {
      if (e.target !== modal.current) return;
      const r = modal.current.getBoundingClientRect();
      if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) onClose();
    }}
    className="m-auto h-[min(83dvh,760px)] w-[min(94vw,760px)] max-w-none overflow-hidden rounded-2xl border border-line bg-surface p-0 text-ink shadow-xl backdrop:bg-black/30">
    <div className="flex h-full min-h-0 flex-col">
      <header data-agent-tone={agentTone(member.id)} className="agent-brand-surface chat-identity-header flex items-center gap-3 border-b border-line px-4 py-3 sm:px-6">
        <AgentAvatar agentId={member.id} src={member.logo} label={member.label} className="size-9 shrink-0" />
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-base font-semibold">{[member.roleLabel, member.label].filter(Boolean).join(' · ')}</h2>
          <p className="truncate text-xs text-muted">工作记录 · 只读 · {run.title}</p>
        </div>
        <button type="button" aria-label="关闭工作记录" onClick={onClose} className="grid size-8 place-items-center rounded-full hover:bg-subtle"><X className="size-4" /></button>
      </header>
      {channel ? <>
        <div className="flex items-center gap-2 border-b border-line px-4 py-2 text-xs sm:px-6">
          <span className="shrink-0 text-muted">查看记录</span>
          <RoundedSelect aria-label="选择工作记录" data-member-channel={channelKey(channel)} value={channelKey(channel)}
            onChange={e => setSelected(e.target.value)} className="studio-control min-w-0 flex-1">
            {channels.map(c => <option key={channelKey(c)} value={channelKey(c)}>{c.kind === 'node' ? '任务' : '历史角色'} · {c.title}</option>)}
          </RoundedSelect>
        </div>
        <ReplyScope run={run}><MemberThread key={channelKey(channel)} run={run} member={member} channel={channel} /></ReplyScope>
      </> : <div role="status" className="m-auto max-w-md p-5 text-center text-sm text-muted">
        {bindings.loading ? '正在读取工作记录…' : bindings.data ? '暂无对应的任务记录。请在时间轴中查看调用。' : '未能读取这位成员的工作记录。'}
        {!bindings.loading && <Button className="mx-auto mt-3" variant="secondary" size="sm" onClick={bindings.reload}>重新检查</Button>}
      </div>}
      <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-line px-4 py-3 text-xs sm:px-6">
        <span className="text-muted">由 PM 统一接收调整要求，不直接打断成员。</span>
        {run.status !== 'completed' && <Button data-discuss-with-pm="" size="sm" variant="secondary" onClick={() => onDiscuss(channel?.kind === 'node' ? channel.id : undefined)}>
          {channel?.kind === 'node' ? '向编排器汇报想法' : '与编排器对话'}
        </Button>}
      </footer>
    </div>
  </dialog>;
}

function MemberThread({ run, member, channel }: {
  run: WorkflowRunDetail; member: ChatMember; channel: MemberChannel;
}) {
  const state = useLiveSnapshot<MemberMessage[]>(async () => {
    if (channel.kind === 'node') return [];
    const result = await fetchRoleMessages(run.id, channel.id);
    return result?.agent?.id === member.id ? result.messages : null;
  });
  useLiveRefresh(state.connected && channel.kind === 'role', state.refresh, {
    runId: run.id, accepts: ({ raw }) => !raw?.type || raw.type === 'role.message',
  });
  const messages = useMemo<MemberMessage[]>(() => channel.kind === 'role' ? state.data ?? [] :
    (run.nodeConversations[channel.id] ?? []).flatMap(m => m.role === 'user' || m.role === 'agent'
      ? [{ id: m.id, role: m.role, at: m.at, text: m.text }] : []),
    [channel.kind, channel.id, state.data, run.nodeConversations]);
  const rows = useMemo(() => memberRows(channel, messages, run.events, member), [channel, messages, run.events, member]);
  const [limit, setLimit] = useState(60);
  const follow = useRef(true);
  const scroll = useRef<HTMLDivElement>(null);
  const [following, setFollowing] = useState(true);
  useLayoutEffect(() => {
    const el = scroll.current;
    if (el && follow.current) el.scrollTop = el.scrollHeight;
  }, [rows]);
  return <>
    <div ref={scroll} className="member-thread workspace-scroll min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-4 sm:px-6"
      role="log" aria-live={following && state.data ? 'polite' : 'off'} aria-relevant="additions" aria-label="成员工作记录" tabIndex={0}
      onScroll={e => {
        const el = e.currentTarget;
        follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
        setFollowing(follow.current);
      }}>
      {rows.length > limit && <button type="button" className="min-h-6 text-xs text-accent" onClick={() => {
        scroll.current?.focus({ preventScroll: true });
        follow.current = false;
        setFollowing(false);
        setLimit(l => l + 60);
      }}>显示更早记录</button>}
      {!rows.length && state.data && <p className="mt-8 text-center text-sm text-muted">尚未记录此项工作的公开输出。</p>}
      {!state.data && !state.loading && <p role="status" className="text-xs text-muted">
        暂时无法读取历史记录。<Button size="sm" variant="ghost" onClick={state.reload}>重试</Button>
      </p>}
      {rows.slice(-limit).map(row => <MemberChatRow key={row.id} row={row} member={member.label} memberId={member.id} memberLogo={member.logo} scope={channel.kind} />)}
    </div>
    {!following && <ChatFollow scroll={scroll} resume={() => { follow.current = true; setFollowing(true); }} />}
  </>;
}

export function MemberChatRow({row,member,memberId,memberLogo,scope}:{row:MemberRow;member:string;memberId?:string;memberLogo?:string;scope:'role'|'node'}){
  if(row.kind==='activity')return <details className="rounded-xl border border-line px-3 py-2 text-xs text-muted"><summary className="cursor-pointer">执行记录 · {row.items.length} 条</summary>
    <ul className="mt-2 space-y-1">{row.items.map(i=><li key={i.id}><time dateTime={i.at}>{formatClock(i.at)}</time> · {i.text}</li>)}</ul></details>;
  const m=row.message, human=m.role==='user';
  const label=human?'你':row.kind==='summary'?('公开摘要 · '+(m.author||'未记录发言成员')):row.kind==='reply'?('执行时的公开输出 · '+(m.author||'未记录发言成员')):m.role==='system'?'系统':m.author|| (scope==='node'?'任务历史 · 节点回复':'未记录发言成员');
  const known=!!m.author&&[memberId,member].some(s=>s?.toLowerCase()===m.author?.toLowerCase());
  return <><ChatTurn kind={m.role} label={label} at={m.at} model={m.model}
    agentId={known ? memberId : undefined} logo={known ? memberLogo : undefined}>
    {m.role==='agent'?<AgentReply text={m.text}/>:<p className="whitespace-pre-wrap break-words text-sm">{m.text}</p>}
    {human && m.interrupted && <p className="mt-1 text-xs text-muted">已发送，回复未完成。不会自动重发。</p>}
  </ChatTurn>
  {human && m.interrupted && m.savedPartial && <article data-speaker="agent" className="space-y-1 rounded-xl border border-line p-3">
    <p className="text-xs font-semibold text-muted">未完成回复 · 已保留的正文</p>
    <p className="whitespace-pre-wrap text-sm [overflow-wrap:anywhere]">{m.savedPartial}</p>
  </article>}</>;
}