/** Display-only interpretation of the model receipt or configured ID.
 * The spelling of a family in its ID identifies a name, not the underlying
 * manufacturer, transport, entitlement, or actual service implementation.
 * Unknown/ambiguous aliases stay literal and use a neutral symbol.
 */
export type ModelFamily = 'gpt' | 'deepseek' | 'minimax' | 'muse' | 'claude' | 'gemini' | 'qwen' | 'kimi' | 'glm' | 'hy' | 'grok' | 'mistral' | 'llama' | 'unknown';

export interface DisplayModel {
  name: string;
  family: ModelFamily;
  monogram: string;
  /** Normalized explicit leaf name, for a fixed local artwork lookup only. */
  modelKey?: string;
  raw?: string;
  qualifier?: string;
  title: string;
}

const titleWords = (value: string) => value.split('-').map(word => (
  /^(?:v|m|k|r)\d/i.test(word) || /^[a-z]/i.test(word)
    ? word.charAt(0).toUpperCase() + word.slice(1).toLowerCase() : word
)).join(' ');

// Match explicit family names, never a transport name or a bare ambiguous word
// such as "flash", "pro", "auto", "default" or "sonnet".
const families: ReadonlyArray<{
  family: Exclude<ModelFamily, 'unknown'>; monogram: string; match: RegExp; name: (m: RegExpMatchArray) => string;
}> = [
  { family: 'gpt', monogram: 'GPT', match: /^gpt-(\d+(?:\.\d+)*[a-z]?)(?:-([a-z0-9.]+(?:-[a-z0-9.]+)*))?$/i,
    name: m => 'GPT-' + m[1]!.toLowerCase() + (m[2] ? ' ' + titleWords(m[2]) : '') },
  { family: 'deepseek', monogram: 'DS', match: /^deepseek-((?:v\d+(?:\.\d+)*|r\d+|chat|reasoner)(?:-[a-z0-9.]+)*)$/i,
    name: m => 'DeepSeek ' + titleWords(m[1]!) },
  { family: 'minimax', monogram: 'MX', match: /^minimax-(m\d+(?:\.\d+)*(?:-[a-z0-9.]+)*)$/i,
    name: m => 'MiniMax ' + titleWords(m[1]!) },
  { family: 'muse', monogram: 'ME', match: /^muse-((?:ember|wonder|spark|glimmer)-\d+(?:\.\d+)*(?:-[a-z0-9.]+)*)$/i,
    name: m => 'Muse ' + titleWords(m[1]!) },
  { family: 'claude', monogram: 'CL', match: /^claude-((?:\d+(?:\.\d+)*-(?:sonnet|opus|haiku)|(?:sonnet|opus|haiku)-\d+(?:[.-]\d+)?)(?:-[a-z0-9.]+)*)$/i,
    name: m => 'Claude ' + titleWords(m[1]!.replace(/^((?:sonnet|opus|haiku)-\d+)-(\d{1,2})(?=-|$)/i, '$1.$2')) },
  { family: 'gemini', monogram: 'G', match: /^gemini-((?:\d+(?:\.\d+)*|helium|live-\d+|live-duplex-\d+)(?:-[a-z0-9.]+)*)$/i,
    name: m => 'Gemini ' + titleWords(m[1]!) },
  { family: 'qwen', monogram: 'Q', match: /^qwen-?(\d+(?:\.\d+)*(?:-[a-z0-9.]+)*|(?:max|plus|turbo)(?:-[a-z0-9.]+)*)$/i,
    name: m => 'Qwen ' + titleWords(m[1]!) },
  { family: 'kimi', monogram: 'K', match: /^kimi-(k\d+(?:\.\d+)*(?:-[a-z0-9.]+)*)$/i,
    name: m => 'Kimi ' + titleWords(m[1]!) },
  { family: 'glm', monogram: 'GL', match: /^glm-(\d+(?:\.\d+)*(?:-[a-z0-9.]+)*)$/i,
    name: m => 'GLM-' + titleWords(m[1]!) },
  { family: 'grok', monogram: 'GK', match: /^grok-((?:\d+(?:\.\d+)*|(?:code-fast|build|voice|imagine-(?:image|video))-\d+(?:\.\d+)*)(?:-[a-z0-9.]+)*)$/i,
    name: m => 'Grok ' + titleWords(m[1]!) },
  { family: 'mistral', monogram: 'MI', match: /^(?:(?:labs-)?devstral|ministral|mistral|codestral|magistral|pixtral|leanstral|crashstral|timestral|clipstral|mathstral|shieldstral|voxtral)-(?:\d+(?:\.\d+)*[a-z]?|large|medium|small|nano|flash|embed|latest|next|mini|tts|moderation)(?:-[a-z0-9.]+)*$/i,
    name: m => titleWords(m[0]) },
  { family: 'llama', monogram: 'LL', match: /^llama-?((?:\d+(?:\.\d+)*|guard-\d+)(?:-[a-z0-9.]+)*)$/i,
    name: m => 'Llama ' + titleWords(m[1]!) },
  // The Tencent catalogue has issued compact HY4Flash as well as Hy4-flash.
  // Do not infer an arbitrary HY-prefixed alias without an explicit version.
  { family: 'hy', monogram: 'HY', match: /^hy-?(\d+(?:\.\d+)*)(flash|preview)(?:-([a-z0-9.]+(?:-[a-z0-9.]+)*))?$/i,
    name: m => 'HY ' + m[1] + ' ' + titleWords(m[2]!+(m[3]?'-'+m[3]:'')) },
  { family: 'hy', monogram: 'HY', match: /^hunyuan-((?:\d+(?:\.\d+)*[a-z]?|a\d+b)(?:-[a-z0-9.]+)*)$/i,
    name: m => 'Hunyuan ' + titleWords(m[1]!) },
  { family: 'hy', monogram: 'HY', match: /^hy-?(\d+(?:\.\d+)*(?:-[a-z0-9.]+)*)$/i,
    name: m => 'HY ' + titleWords(m[1]!) },
];

export function modelPresentation(raw?: string, missing = '模型未记录'): DisplayModel {
  const value = raw?.trim();
  if (!value) return { name: missing, family: 'unknown', monogram: '', title: missing };
  let parts: string[] = [value];
  if (value.startsWith('[')) {
    try {
      const parsed: unknown = JSON.parse(value);
      if (Array.isArray(parsed) && parsed.length >= 2 && parsed.every(p => typeof p === 'string' && p.trim()))
        parts = parsed;
    } catch { /* Not a valid qualified receipt; keep the literal ID. */ }
  } else if (/^[a-z0-9_.:@-]+(?:\/[a-z0-9_.:@-]+)+$/i.test(value)) {
    parts = value.split('/');
  }
  // Dot-segments are paths rather than unambiguous qualified model IDs.
  if (parts.length > 1 && parts.some(part => part.trim() === '.' || part.trim() === '..')) parts = [value];
  const leaf = parts.at(-1)!;
  const qualifier = parts.length > 1 ? parts.slice(0, -1).join(' / ') : undefined;
  for (const rule of families) {
    const match = leaf.match(rule.match);
    if (match) return { family: rule.family, name: rule.name(match), monogram: rule.monogram,
      raw, qualifier, modelKey: leaf.toLowerCase().trim(), title: '模型 ID：' + raw };
  }
  const name = value.startsWith('[') && parts.length > 1 ? parts.join(' / ') : value;
  return { family: 'unknown', name, monogram: '', raw, title: '模型 ID：' + raw };
}

/** Keep the connection as evidence, separately from the name encoded by an ID. */
export function modelConnection(raw: string | undefined, client: string): string {
  const { qualifier } = modelPresentation(raw);
  return [client, qualifier && qualifier.toLowerCase() !== client.toLowerCase() ? qualifier : undefined]
    .filter(Boolean).join(' · ');
}
