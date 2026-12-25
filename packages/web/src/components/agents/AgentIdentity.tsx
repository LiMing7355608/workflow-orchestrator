import { Terminal } from 'lucide-react';
import { findAgent } from '../../data/agents';
import { cn } from '../../lib/cn';
import { AgentLogo } from './AgentLogo';
import './agent-identity.css';

const tones: Record<string, string> = {
  codex: 'ocean', claude: 'clay', opencode: 'gold', gemini: 'sky', qwen: 'violet',
  'antigravity-acp': 'sky', 'junie-acp': 'green',
  'kimi-acp': 'indigo', 'copilot-acp': 'slate', 'kiro-acp': 'violet', 'vibe-acp': 'clay', qoder: 'green', workbuddy: 'mint',
  codebuddy: 'mint', 'dsh-acp': 'indigo', zcode: 'violet', trae: 'green',
};

export function agentTone(agentId?: string): string {
  return (agentId && Object.hasOwn(tones, agentId) ? tones[agentId] : undefined) ?? 'neutral';
}

export function AgentAvatar({ agentId, src, label, className }: { agentId?: string; src?: string; label: string; className?: string }) {
  const logo = src || findAgent(agentId)?.logo || (agentId === 'codebuddy' ? findAgent('workbuddy')?.logo : undefined);
  return <span aria-hidden="true" data-agent-tone={agentTone(agentId)} className={cn('agent-brand-avatar', className)}>
    {logo ? <AgentLogo key={logo} src={logo} label={label} className="agent-brand-glyph" /> : <Terminal className="agent-brand-glyph" />}
  </span>;
}
