// Convert CodeBuddy's JSONL to a public-only subset before logging or buffering it.
export class CodeBuddyPublicStream {
  // Exit code 0 only means the CLI closed normally, not that the model turn succeeded.
  terminal?: { ok: true } | { ok: false; message: string };
  private pending = '';
  private skipping = false;
  constructor(private readonly emit: (line: string, progress: boolean) => void, private readonly label = 'CodeBuddy') {}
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
    const send = (value: object, progress = true) => this.emit(JSON.stringify(value) + '\n', progress);
    const name = (v: unknown) => typeof v === 'string' && /^[\w.:/-]{1,120}$/.test(v) ? v : undefined;
    const session_id = name(r.session_id);
    if (r.type === 'system' && r.subtype === 'init') {
      if (session_id) send({ type: 'system', session_id }, false);
      send({ type: 'status', phase: 'turn_start' }, false);
    } else if ((r.type === 'assistant' || r.type === 'user') && Array.isArray(r.message?.content)) {
      for (const b of r.message.content) {
        if (r.type === 'assistant' && b?.type === 'text' && typeof b.text === 'string' && b.text.trim())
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
      const signals = [r.subtype, r.result, r._meta?.['codebuddy.ai/errorMessage'], r._meta?.['codebuddy.ai/finishReason'], ...(Array.isArray(r.errors) ? r.errors.slice(0,8) : [])]
        .filter((s): s is string => typeof s === 'string').map(s => s.slice(0, 2000)).join(' ');
      // Only return fixed public categories. Provider error messages may quote prompts or credentials.
      const message = /empty[_ ]model[_ ]response|empty[_ ]stream|only placeholder chunks/i.test(signals)
        ? `${this.label}：模型未返回有效响应。`
        : /stream[_ ]timeout|stream timed out|流式响应超时/i.test(signals) ? `${this.label}：模型响应流超时。`
        : /error_max_turns/.test(r.subtype ?? '') ? `${this.label}：达到 CLI 轮次上限。`
        : `${this.label}：模型执行失败（CLI 返回了错误结果）。`;
      if (is_error) this.terminal = { ok: false, message };
      else if (!this.terminal) this.terminal = { ok: true };
      send({ type: 'result', is_error, result: is_error ? message : typeof r.result === 'string' ? r.result : '', session_id, usage });
    }
  }
}
