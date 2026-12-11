/** Display only; never rewrite the actual configured transport ID. */
export function chatModelId(raw?: string): string | undefined {
  const value = raw?.trim();
  if (!value) return;
  if (!value.startsWith('[')) return value;
  try {
    const pieces: unknown = JSON.parse(value);
    if (Array.isArray(pieces) && pieces.length >= 2 && pieces.every(p => typeof p === 'string' && p.trim())) return pieces.at(-1)?.trim();
  } catch { /* No reliable display label for a broken config value. */ }
}
export function chatModelLabel(value?: string) {
  const id = chatModelId(value);
  if (!id) return value?.trim() ? '模型未识别' : undefined;
  return id.replace(/^(?:deepseek-official\/)?deepseek[-/](.+)$/i, (_,rest:string) =>
    'DeepSeek ' + rest.replace(/\bflash\b/i,'Flash').replace(/\bpro\b/i,'Pro').replaceAll('-',' '));
}
function comparable(value: string) {
  return value.trim().replace(/^#{1,6}\s+/, '').replace(/\s+/g,' ').toLocaleLowerCase('zh-CN');
}
export function objectiveSummary(title: string, summary?: string) {
  const text = summary?.trim() ?? '';
  const [first = '', ...rest] = text.split(/\r?\n/);
  return comparable(first) === comparable(title) ? rest.join('\n').trim() : text;
}
