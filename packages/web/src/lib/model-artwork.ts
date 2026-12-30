import type { DisplayModel, ModelFamily } from './model-presentation';

export interface ModelArtwork {
  src: string;
  kind: 'official-family' | 'official-manufacturer';
  label: string;
  /** The official mark may not be repurposed as a low-opacity watermark. */
  watermark?: false;
}

// Prefer a stable, recognizable family brand across model versions. The
// exact model name and receipt remain separate from this descriptive artwork.
// No per-version illustrations or CLI logos are used for model identity.
const familyImages: Readonly<Partial<Record<ModelFamily, string>>> = {
  gpt: 'openai-blossom-white.svg',
  claude: 'claude-official-spark.svg',
  gemini: 'gemini-official-brand.svg',
  deepseek: 'deepseek-official-icon.svg',
  kimi: 'kimi-official-k-light.svg',
  qwen: 'qwen-official-icon.svg',
  glm: 'glm-official-logo.svg',
  grok: 'grok-official-product-icon.png',
  hy: 'hy-official-logo.svg',
  mistral: 'mistral-official-gradient-icon.png',
};

/** Exact 200x200 organization profile images published by these model
 * developers. They identify the public developer identity, NOT a model icon,
 * actual router/provider, authorization, or partnership. The user requested
 * this reference tier for models without exact artwork.
 */
const manufacturerProfiles: Readonly<Partial<Record<ModelFamily, {file:string; company:string}>>> = {
  muse: { file: 'meta-models-profile.png', company: 'Meta' },
  llama: { file: 'meta-models-profile.png', company: 'Meta' },
  minimax: { file: 'minimax-models-profile.jpg', company: 'MiniMax' },
};

/** Local, fixed references; no network or routing effects, and no inference
 * from a client name or unauthenticated vendor alias.
 */
export function modelArtwork(model: DisplayModel): ModelArtwork | undefined {
  const family = familyImages[model.family];
  if (family) {
    const labels: Partial<Record<ModelFamily,string>>={
      gpt:'OpenAI 官方 Blossom（GPT 家族品牌标识）',
      grok:'Grok 官方产品应用图标（原始 PNG）',
      hy:'腾讯混元官网原始家族标识',
      mistral:'Mistral 官方渐变品牌图标（不作水印）',
    };
    return { src: '/model-marks/' + family, kind:'official-family', label:labels[model.family] ?? '官方模型家族标识',
      ...(model.family==='mistral'?{watermark:false as const}:{}) };
  }
  const developer = manufacturerProfiles[model.family];
  if (developer) return { src: '/model-marks/' + developer.file, kind: 'official-manufacturer', label: developer.company + ' 官方组织公开头像（非模型专属图标）' };
  return undefined;
}