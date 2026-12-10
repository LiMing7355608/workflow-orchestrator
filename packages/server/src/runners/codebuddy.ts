// Convert CodeBuddy's JSONL to a public-only subset before logging or buffering it.
export class CodeBuddyPublicStream {
  private pending = '';
  private skipping = false;
  constructor(private readonly emit: (line: string) => void) {}
  push(chunk: string): void {
    const parts = chunk.split('\n');
    for (const [i, part] of parts.entries()) {
      if (!this.skipping && this.pending.length + part.length <= 8_388_608) this.pending += part;
      else { this.pending = ''; this.skipping = true; }
      if (i < parts.length - 1) this.finish();
    }
  }
  finish(): void {
    const line = this.pending;
    this.pending = '';
    const skip = this.skipping;
    this.skipping = false;
    if (skip || !line.trim()) return;
    let r;
    try { r = JSON.parse(line); } catch { return; }
    if (!r || typeof r !== 'object') return;
    const send = (value: object) => this.emit(JSON.stringify(value) + '\n');
    const name = (v: unknown) => typeof v === 'string' && /^[\w.:/-]{1,120}$/.test(v) ? v : undefined;
    const session_id = name(r.session_id);
    if (r.type === 'system' && r.subtype === 'init') {
      if (session_id) send({ type: 'system', session_id });
      send({ type: 'status', phase: 'turn_start' });
    } else if ((r.type === 'assistant' || r.type === 'user') && Array.isArray(r.message?.content)) {
      for (const b of r.message.content) {
        if (r.type === 'assistant' && b?.type === 'text' && typeof b.text === 'string')
          send({ type: 'assistant', message: { content: [{ type: 'text', text: b.text }] } });
        if (r.type === 'assistant' && b?.type === 'tool_use')
          send({ type: 'assistant', message: { content: [{ type: 'tool_use', name: name(b.name) ?? 'tool' }] } });
        if (b?.type === 'tool_result') send({ type: 'status', phase: b.is_error ? 'tool_failed' : 'tool_finished' });
      }
    } else if (r.type === 'result') {
      const usage: Record<string, number> = {};
      for (const k of ['input_tokens','output_tokens','total_tokens'])
        if (Number.isSafeInteger(r.usage?.[k]) && r.usage[k] >= 0) usage[k] = r.usage[k];
      const is_error = r.is_error === true || String(r.subtype).startsWith('error');
      send({ type: 'result', is_error, result: is_error ? 'CodeBuddy CLI reported an error.' : typeof r.result === 'string' ? r.result : '', session_id, usage });
    }
  }
}
