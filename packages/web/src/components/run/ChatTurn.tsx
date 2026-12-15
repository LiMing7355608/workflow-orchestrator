import { ArrowDown, Mic, UserRound, Workflow } from 'lucide-react';
import type { ReactNode, RefObject } from 'react';
import { chatModelId, chatModelLabel } from '../../lib/chat-presentation';
import { formatClock, formatDateTime } from '../../lib/format';
import { AgentAvatar } from '../agents/AgentIdentity';
import './chat-surfaces.css';

type ChatIdentity = {
  kind: 'user' | 'agent' | 'host' | 'orchestrator';
  label: string;
  agentId?: string;
  logo?: string;
};

// An avatar describes the speaker, never their activity. Only use a provider
// logo when the message is attributed to it, not the currently assigned model.
export function ChatAvatar({ kind, label, agentId, logo }: ChatIdentity) {
  const Icon = kind === 'user' ? UserRound : kind === 'orchestrator' ? Workflow : Mic;
  const branded = kind === 'agent' || (kind === 'host' && Boolean(agentId || logo));
  return <span className="chat-face" data-chat-face={kind} aria-hidden="true">
    {branded ? <AgentAvatar label={label} agentId={agentId} src={logo} /> :
      <Icon className="chat-face-symbol" strokeWidth={1.8} />}
    {branded && kind === 'host' && <span className="chat-host-mark"><Mic size={10} strokeWidth={2.2} /></span>}
  </span>;
}

export function ChatModel({ model }: { model?: string }) {
  const label = chatModelLabel(model);
  return label ? <span className="chat-model-chip" title={chatModelId(model)}>{label}</span> : null;
}

export function ChatTurn({ kind, label, at, model, agentId, logo, children, interrupted }: {
  kind: 'user' | 'agent' | 'orchestrator' | 'system';
  label: string;
  at: string;
  children: ReactNode;
  model?: string;
  agentId?: string;
  logo?: string;
  interrupted?: boolean;
}) {
  return <article className="chat-turn" data-speaker={kind} data-interrupt={interrupted || undefined}>
    {kind !== 'system' && <ChatAvatar kind={kind} agentId={agentId} logo={logo} label={label} />}
    <div className="chat-turn-content">
      <header className="chat-turn-meta">
        <strong>{label}</strong>
        {kind === 'agent' && <ChatModel model={model} />}
        <time dateTime={at} title={Number.isFinite(Date.parse(at)) ? formatDateTime(at) : undefined}>{formatClock(at)}</time>
      </header>
      <div className="chat-turn-body">{children}</div>
    </div>
  </article>;
}

export function ChatFollow({ scroll, resume }: { scroll: RefObject<HTMLDivElement | null>; resume: () => void }) {
  return <button type="button" className="chat-follow" onClick={() => {
    const feed = scroll.current;
    // Keep a keyboard user's place when this button is removed from the tree.
    if (feed) {
      feed.scrollTop = feed.scrollHeight;
      feed.focus({ preventScroll: true });
    }
    resume();
  }}><ArrowDown size={14} aria-hidden="true" />回到最新消息</button>;
}
