import { useState } from 'react';
import { Box, CircuitBoard, Flame, MessageSquareText, Orbit, Plug } from 'lucide-react';
import { cn } from '../../lib/cn';
import { modelPresentation, type DisplayModel } from '../../lib/model-presentation';
import { modelArtwork } from '../../lib/model-artwork';
import { findAgent } from '../../data/agents';
import './model-identity.css';

// Distinct, generic local pictograms where an official model mark has not
// been confirmed for this use. Do not recreate or impersonate a vendor logo.
function LocalModelIdentifier({ model }: { model: DisplayModel }) {
  const LocalIcon = ({ muse: Flame, minimax: CircuitBoard, claude: MessageSquareText, gemini: Orbit })[model.family as 'muse' | 'minimax' | 'claude' | 'gemini'];
  return LocalIcon ? <LocalIcon size={16} strokeWidth={1.8} /> : model.monogram || <Box size={15} strokeWidth={1.8} />;
}

/** The mark identifies the spelling of the recorded ID, not a verified vendor,
 * account, or implementation. Adjacent text is its accessible name.
 */
export function ModelMark({ raw, className, variant='identity' }: { raw?: string; className?: string; variant?: 'identity' | 'watermark' }) {
  const model = modelPresentation(raw);
  const candidate = modelArtwork(model);
  const expectedArtwork = variant==='watermark' && candidate?.watermark===false ? undefined : candidate;
  const [failed, setFailed] = useState<string>();
  const artwork = expectedArtwork?.src === failed ? undefined : expectedArtwork;
  const kind = artwork?.kind ?? 'local-identifier';
  return <span className={cn('model-mark', className)} data-model-family={model.family} data-model-mark={kind} data-model-variant={variant}
    title={artwork?.label ?? (expectedArtwork ? '本地识别图案（官方素材无法加载）' : '本地识别图案（非官方标识）')} aria-hidden="true">
    {artwork && <img key={artwork.src} className="model-family-logo" src={artwork.src} alt=""
      onError={()=>setFailed(artwork.src)} />}
    <span className="model-mark-fallback"><LocalModelIdentifier model={model}/></span>
  </span>;
}

/** Human-readable name plus the original receipt in the tooltip and accessibility tree. */
export function ModelDisplay({ raw, missing, className }: { raw?: string; missing?: string; className?: string }) {
  const model = modelPresentation(raw, missing);
  return <span className={cn('model-display', className)} title={model.title} data-model-family={model.family}>
    {model.name}
    {model.raw && model.raw !== model.name && <span className="sr-only"> · 模型 ID：{model.raw}</span>}
  </span>;
}
/** Connection identity from the actual reported/configured client ID only.
 * Model IDs and provider qualifiers are never used as a client lookup key.
 * Existing bundled catalogue assets are the only accepted image paths.
 */
export function ClientSource({ agentId, label, prefix, className }: {
  agentId?: string; label: string; prefix?: string; className?: string;
}) {
  const profile = findAgent(agentId === 'codebuddy' ? 'workbuddy' : agentId);
  const configured = profile?.logo;
  const localLogo = configured && /^\/logos\/[a-z0-9-]+\.svg$/i.test(configured) ? configured : undefined;
  const [failed, setFailed] = useState<string>();
  const logo = localLogo === failed ? undefined : localLogo;
  return <span className={cn('client-source', className)} title={label}>
    {prefix && <span className="client-source-prefix">{prefix}</span>}
    <span aria-hidden="true" className="client-source-mark" data-client-mark={logo ? 'catalogue' : 'neutral'}
      data-client-id={profile?.id}>
      {logo ? <img key={logo} src={logo} alt="" onError={()=>setFailed(logo)} /> : <Plug size={13} strokeWidth={1.7} />}
    </span>
    <span className="client-source-text">{label}</span>
  </span>;
}
