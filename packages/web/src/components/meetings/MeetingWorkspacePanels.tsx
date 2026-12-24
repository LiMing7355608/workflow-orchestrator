import { ArrowUpRight, Check, ChevronRight, CircleAlert, CircleDashed, Clock3, FileCheck2, ListChecks, LoaderCircle, Minus, UsersRound } from 'lucide-react';
import type { AgentProfile } from '../../types/agent';
import type { AgentInterval, MeetingRole, MeetingView } from '../../types/operations';
import { AgentAvatar, agentTone } from '../agents/AgentIdentity';
import { modelLabel } from '../agents/AgentModelField';
import { ReasoningBadge } from '../agents/ReasoningBadge';
import { AgentMood } from '../agents/AgentMood';
import { meetingLopProfession } from '../agents/LopProfession';
import './meeting-members.css';
import { Badge } from '../ui/Badge';
import { Button } from '../ui/Button';
import { Card } from '../ui/Card';
import { MarkdownText } from '../ui/MarkdownDocument';
import { PanelHeading } from '../ui/Workspace';
import { ReadableReply } from '../ui/ReadableReply';
import { phaseTitles } from './FocusedReviewPanel';
import { isMeetingHost, type MeetingSpeaker } from './MeetingFlow';

const turnStatus = {
  running: { label: '正在处理', tone: 'blue' }, completed: { label: '已返回', tone: 'green' },
  failed: { label: '调用失败', tone: 'red' }, interrupted: { label: '已中断', tone: 'neutral' },
} as const;

function activityLabel(call: AgentInterval, host: boolean) {
  if (call.status !== 'running') return turnStatus[call.status].label;
  if (call.title.startsWith('复核 · ') || call.title.startsWith('差异复验')) return '复核中';
  if (call.title.startsWith('独立评审')) return '独立评审中';
  if (call.title.startsWith('关键争议核查')) return '核查争议中';
  if (call.title.startsWith('第 ') || call.title.startsWith('定向发言')) return '讨论中';
  return host ? '主持处理中' : '正在处理';
}

export function MeetingMembers({ room, agents, intervals, selected, onSelect, stale = false }: {
  stale?: boolean; room: MeetingView; agents: AgentProfile[]; intervals: AgentInterval[]; selected: MeetingSpeaker | null;
  onSelect: (speaker: MeetingSpeaker | null) => void;
}) {
  const pending = intervals.filter(call => call.status === 'running' && !call.skipped && !call.finishedAt);
  const queued = pending.filter(call => call.queue).length;
  const host: MeetingRole = { ...room.host, name: '主持人', responsibility: '整理提案、主持复核和交付', prompt: '' };
  return <Card className="meeting-side meeting-members workspace-scroll divide-y divide-line" aria-label="成员与工作状态">
    <div className="meeting-roster-header"><PanelHeading title={<span className="meeting-roster-title"><UsersRound aria-hidden="true" />会议成员</span>}
      detail={stale ? "上次读取的成员信息" : [(room.roles.length + 1) + " 位成员（含主持人）", pending.length > queued && (pending.length - queued) + " 项处理中", queued > 0 && queued + " 项排队"].filter(Boolean).join(" · ")} /></div>
    <div className="meeting-roster-list p-2" role="region" aria-label="角色列表" tabIndex={0}
      onFocus={event => {
        // Tab may leave a partially visible card at the edge. Scroll only the roster,
        // not the page, the chat history, or a pointer user's target during a click.
        const list = event.currentTarget;
        if (list.scrollWidth <= list.clientWidth || !event.target.matches(':focus-visible')) return;
        const card = event.target.closest('.meeting-member')?.getBoundingClientRect();
        const inset = 6;
        if (!card || card.width + inset * 2 > list.clientWidth) return;
        const left = list.getBoundingClientRect().left + list.clientLeft;
        const before = card.left - (left + inset);
        const after = card.right - (left + list.clientWidth - inset);
        if (before < 0 || after > 0) list.scrollLeft += before < 0 ? Math.floor(before) : Math.ceil(after);
      }}>
      {[host, ...room.roles].map((role, index) => {
        const profession = meetingLopProfession(role.name, index === 0);
        const voice: MeetingSpeaker = index === 0 ? 'host' : `role:${role.name}`;
        const calls = intervals.filter((entry) => index === 0 ? isMeetingHost(entry) : !isMeetingHost(entry) && entry.lane === role.name);
        const call = calls.find(entry => pending.includes(entry) && !entry.queue) ?? calls.find(entry => pending.includes(entry)) ?? calls[0];
        const queued = !stale && Boolean(call?.queue && pending.includes(call));
        const clientId = call?.agentId ?? role.agentId;
        const profile = agents.find(({ id }) => id === clientId);
        const clientLabel = call?.agentLabel || profile?.label || clientId || '待分配客户端';
        // A historical call may have used a different provider/model: never display the
        // role's present-day setting as a receipt for a model the client did not report.
        const model = call ? call.model : role.model || profile?.defaultModel;
        const waiting = !stale && room.needsAdjudication && (!call || call.status === 'completed');
        const label = call && activityLabel(call, index === 0);
        const inspecting = call?.status === 'running' && (label === '复核中' || label === '独立评审中' || label === '核查争议中');
        // Keep the label and face on the same precedence path. Never animate stale work or
        // cover a failed/interrupted call with the room-level adjudication prompt.
        const state = call?.status === 'running' && (stale || call.finishedAt && !call.skipped) ? { label: '状态待同步', tone: 'neutral', mood: 'pending' } as const :
          queued ? { label: call?.queue?.reason === 'model' ? '等待模型名额' : '等待总并发名额', tone: 'amber', mood: 'queued' } as const :
          call?.skipped ? { label: '已跳过', tone: 'neutral', mood: 'skipped' } as const :
          waiting ? { label: '等待裁决', tone: 'amber', mood: 'waiting' } as const :
          call && label ? { ...turnStatus[call.status], label, mood: inspecting ? 'reviewing' as const : call.status } :
            { label: role.agentId ? '待命' : '待配置', tone: 'neutral', mood: role.agentId ? 'idle' : 'pending' } as const;
        const StatusIcon = state.tone === 'blue' ? LoaderCircle : state.tone === 'green' ? Check :
          state.tone === 'red' ? CircleAlert : state.tone === 'amber' ? Clock3 : state.mood === 'skipped' || state.mood === 'interrupted' ? Minus : CircleDashed;
        const rawTask = call?.title.trim();
        const tail = ' · ' + role.name;
        const task = rawTask?.endsWith(tail) && rawTask.length > tail.length ? rawTask.slice(0, -tail.length) : rawTask;
        return <div key={voice} className="meeting-member agent-brand-surface" data-queued={queued} data-active={!stale && !queued && Boolean(call && pending.includes(call))} data-agent-tone={agentTone(clientId)} data-selected={selected === voice}>
          <button type="button" className="meeting-seat-select" aria-pressed={selected === voice} onClick={() => onSelect(selected === voice ? null : voice)}>
            <span className="meeting-lop-avatar" data-profession={profession} aria-hidden="true"><AgentMood state={state.mood} profession={profession} portrait /></span>
            <span className="meeting-seat-identity">
              <strong title={role.name}>{role.name}</strong>
              <span className="meeting-seat-status" data-tone={state.tone}><StatusIcon aria-hidden="true" /><span>{state.label}</span></span>
            </span>
          </button>
          <div className="meeting-seat-connection">
            <span className="meeting-seat-client" title={clientLabel}>
              <AgentAvatar agentId={clientId} src={call?.agentLogo || profile?.logo} label={clientLabel} /><span>{clientLabel}</span>
            </span>
            <span className="meeting-seat-model" title={model ? modelLabel(model) : undefined}>
              <span className="sr-only">模型：</span>{model ? modelLabel(model) : call ? '模型未回报' : '客户端默认'}
            </span>
          </div>
          <details className="meeting-seat-task">
            <summary title={rawTask || '查看角色职责与提示词'}><ChevronRight aria-hidden="true" /><span>{task || '职责与提示词'}</span>
              <ReasoningBadge value={call?.reasoning} />
            </summary>
            <div className="meeting-seat-notes">
              {rawTask && task !== rawTask && <p>{rawTask}</p>}
              {role.positioning && <p>{role.positioning}</p>}
              {role.responsibility && <p>{role.responsibility}</p>}
              {role.prompt && <p className="meeting-seat-prompt">{role.prompt}</p>}
              {call?.reasoning?.reason && <p>升档申请 · {call.reasoning.reason}</p>}
              {call?.error && <p className="text-danger">{call.error}</p>}
            </div>
          </details>
        </div>;
      })}
    </div>
  </Card>;
}

export function MeetingBriefPanel({ room, onReview, onDelivery, onAdjudicate, children }: {
  room: MeetingView; onReview: () => void; onDelivery: () => void; onAdjudicate: () => void; children?: React.ReactNode;
}) {
  const round = room.reviewRounds?.at(-1);
  const decision = round?.decision;
  const evidence = room.focused?.evidence ?? round?.evidence ?? [];
  const pending = [...new Set(room.focused ? room.focused.issues?.filter(({ id }) => room.focused?.openIssueIds?.includes(id)).map(({ title }) => title) ?? [] :
    [round?.proposal?.question, ...(decision?.objections.map(({ text }) => text) ?? []), ...(decision?.gaps ?? [])].filter(Boolean))];
  return <Card className="meeting-side workspace-scroll divide-y divide-line" aria-label="议题、证据与决策">
    <section className="p-3">
      <PanelHeading title={<span className="flex items-center gap-2"><ListChecks className="size-4 text-accent" />当前议题</span>} />
      <details className="studio-disclosure mt-2">
        <summary className="cursor-pointer [overflow-wrap:anywhere]">{room.agenda.split('\n')[0]?.slice(0, 96)}{room.agenda.length > 96 && '…'}</summary>
        <div className="mt-2"><MarkdownText text={room.agenda} /></div>
        <p className="mt-2 break-all text-[11px] text-muted" title={room.workspaceRoot}>{room.workspaceRoot}</p>
      </details>
    </section>
    <section className="space-y-2 p-3">
      <PanelHeading title="证据与分歧" />
      {evidence.length ? <details className="studio-disclosure">
        <summary className="cursor-pointer">引用材料 <span className="text-muted">{evidence.length} 项</span></summary>
        <ul className="mt-2 max-h-56 divide-y divide-line overflow-auto overscroll-contain">
          {evidence.map((item) => <li key={item.id} className="py-2 [overflow-wrap:anywhere]">
            <p className="font-medium">{item.label}</p><p className="mt-1 text-muted">{item.excerpt}</p>
          </li>)}
        </ul>
      </details> : <p className="text-xs text-muted">本轮材料会随发言更新。</p>}
      {pending.length > 0 && <details className="studio-disclosure" open={pending.length < 4}>
        <summary className="cursor-pointer text-warning">待核对 {pending.length} 项</summary>
        <ul className="mt-1 max-h-56 list-disc space-y-1 overflow-auto overscroll-contain pl-4 text-muted">
          {pending.map((item) => <li key={item} className="[overflow-wrap:anywhere]">{item}</li>)}
        </ul>
      </details>}
    </section>
    <section className="space-y-2 p-3">
      <PanelHeading title={<span className="flex items-center gap-2"><FileCheck2 className="size-4 text-accent" />决策与交付</span>} />
      {room.focused ? <Badge tone={room.focused.outcome === 'converged' ? 'green' : room.focused.outcome ? 'amber' : 'blue'}>
        {room.focused.outcome === 'converged' ? '可交接 PM' : room.focused.outcome ? '有条件交付' : phaseTitles[room.focused.phase]}
      </Badge> : decision && <>
        <Badge tone={decision.outcome === 'converged' ? 'green' : decision.outcome === 'continue' ? 'blue' : 'amber'}>
          {decision.outcome === 'converged' ? '达到共识' : decision.outcome === 'continue' ? '继续迭代' : '有待决事项'}
        </Badge>
        <ReadableReply text={decision.reason} previewAt={180} action="主持判断" />
      </>}
      <div className="studio-actions">
        {room.needsAdjudication && <Button size="sm" variant="secondary" onClick={onAdjudicate}>打开人工裁决<ArrowUpRight className="size-3.5" /></Button>}
        {(round || room.focused) && <Button size="sm" variant="ghost" onClick={onReview}>查看复核<ArrowUpRight className="size-3.5" /></Button>}
        {children}
        {room.report && <Button size="sm" variant="secondary" onClick={onDelivery}>阅读方案<ArrowUpRight className="size-3.5" /></Button>}
      </div>
    </section>
  </Card>;
}
