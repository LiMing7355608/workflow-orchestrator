import type { AgentRunRequest } from '@orchestrator/core';
import { codeBuddyTokens } from '../token-usage.js';
import { execFile } from 'node:child_process';
interface CodeBuddyCliFeatures { partials: boolean; tools: boolean; maxTurns: boolean }
const cliFeatures = new Map<string, Promise<CodeBuddyCliFeatures>>();
// Probe the resolved CLI's self-documentation, never a project prompt or model call.
export function codeBuddyCliFeatures(command: string, prefixArgs: string[], cwd: string): Promise<CodeBuddyCliFeatures> {
  const key = JSON.stringify([command, prefixArgs]);
  let found = cliFeatures.get(key);
  if (!found) {
    found = new Promise(resolve => execFile(command, [...prefixArgs, '--help'],
      { cwd, windowsHide: true, timeout: 4000, maxBuffer: 512 * 1024 }, (error, stdout) => {
        const advertises = (flag: string) => !error && stdout.split(/\r?\n/).some(line => line.trimStart().startsWith(flag + ' '));
        resolve({ partials: advertises('--include-partial-messages'), tools: advertises('--tools'), maxTurns: advertises('--max-turns') });
      }));
    cliFeatures.set(key, found);
  }
  return found;
}
// Convert CodeBuddy's JSONL to a public-only subset before logging or buffering it.
export class CodeBuddyPublicStream {
  // Exit code 0 only means the CLI closed normally, not that the model turn succeeded.
  terminal?: { ok: true } | { ok: false; message: string };
  private pending = '';
  private skipping = false;
  private partial = new Map<string, string>();
  private tools = new Map<string,string>();
  constructor(private readonly emit: (line: string, progress: boolean) => void, private readonly label = 'CodeBuddy', private readonly onUsage?: AgentRunRequest['onUsage']) {}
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
    // The provider's raw SSE contains user echoes, thought/signature and tool-JSON deltas.
    // Only a started, positively identified public text block may produce live characters.
    const messageId = name(r._messageId) ?? name(r.message?.id);
    const key = (index:unknown) => messageId && Number.isSafeInteger(index) && Number(index)>=0
      ? messageId + ':' + String(index) : undefined;
    const text = (v:string) => send({type:'assistant',message:{content:[{type:'text',text:v}]}},!!v.trim());
    if (r.type === 'stream_event') {
      const e = r.event;
      const k=key(e?.index);
      if(!k) return;
      if(e.type==='content_block_start' && e.content_block?.type==='text' && !e.content_block.thinking && !e.content_block.thought &&
          this.partial.size < 32 && !this.partial.has(k)) {
        const initial=typeof e.content_block.text==='string' && e.content_block.text.length<=262144 ? e.content_block.text : '';
        this.partial.set(k,initial); if(initial)text(initial);
      }
      if(e.type==='content_block_delta' && e.delta?.type==='text_delta' && typeof e.delta.text==='string' && this.partial.has(k)) {
        const old=this.partial.get(k)!;
        if(old.length+e.delta.text.length<=262144){this.partial.set(k,old+e.delta.text); if(e.delta.text)text(e.delta.text);}
      }
      return;
    }
    if (r.type === 'system' && r.subtype === 'init') {
      if (session_id) send({ type: 'system', session_id }, false);
      send({ type: 'status', phase: 'turn_start' }, false);
    } else if ((r.type === 'assistant' || r.type === 'user') && Array.isArray(r.message?.content)) {
      for (const [i,b] of r.message.content.entries()) {
        if (r.type === 'assistant' && b?.type === 'text' && !b.thinking && !b.thought && typeof b.text === 'string') {
          // Complete assistant records may omit thought blocks, renumbering a public block's index.
          let k=key(i);
          if(k && !this.partial.has(k) && messageId) {
            const sameMessage=[...this.partial].filter(([pk,v])=>pk.startsWith(messageId+':') && !!v && b.text.startsWith(v));
            if(sameMessage.length===1)k=sameMessage[0]![0];
          }
          const prefix=k ? this.partial.get(k) : undefined;
          const tail=prefix === undefined ? b.text : b.text.startsWith(prefix) ? b.text.slice(prefix.length) : '';
          if(tail)text(tail); if(k)this.partial.delete(k);
        }
        if (r.type === 'assistant' && b?.type === 'tool_use') {
          const id=name(b.id), tool=name(b.name)??'tool';
          if(id && this.tools.size<512)this.tools.set(id,tool);
          send({ type:'assistant', message:{content:[{type:'tool_use',name:tool,toolCallId:id,toolPhase:'tool_started'}]} });
        }
        if (b?.type === 'tool_result') {
          const id=name(b.tool_use_id), tool=id?this.tools.get(id):undefined;
          send({type:'status',phase:b.is_error?'tool_failed':'tool_finished',toolCallId:id,toolName:tool??'tool'});if(id)this.tools.delete(id);
        }
      }
    } else if (r.type === 'result') {
      const reported = codeBuddyTokens(r.usage);
      if (Object.keys(reported).length) this.onUsage?.({key:'final',source:'codebuddy',tokens:reported});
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
      send({ type: 'result', is_error, result: is_error ? message : typeof r.result === 'string' ? r.result : '', session_id, usage }, false);
    }
  }
}
