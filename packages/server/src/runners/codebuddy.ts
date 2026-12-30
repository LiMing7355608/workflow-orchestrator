import { cliChildEnv } from './child-env.js';
import { leadingCommand, safeToolCallId, safeToolName, toolEvidence,
  type AgentRunRequest, type ToolEvidence } from '@orchestrator/core';
import { codeBuddyTokens } from '../token-usage.js';
import { execFile } from 'node:child_process';
import { cliFailureReason, publicCliFailure, type CliFailure } from './cli-failure.js';
interface CodeBuddyCliFeatures { partials: boolean; tools: boolean; maxTurns: boolean; resume?: true }
// In-place CLI upgrades can keep the same npm shim. Re-probe without a model call or app restart.
const FEATURE_TTL_MS = 5 * 60_000;
const cliFeatures = new Map<string, { promise: Promise<CodeBuddyCliFeatures>; until: number }>();
// Probe the resolved CLI's self-documentation, never a project prompt or model call.
export function codeBuddyCliFeatures(command: string, prefixArgs: string[], cwd: string): Promise<CodeBuddyCliFeatures> {
  const key = JSON.stringify([command, prefixArgs]);
  const cached = cliFeatures.get(key), now = Date.now();
  if (cached && cached.until > now) return cached.promise;
  cliFeatures.delete(key);
  const promise = new Promise<CodeBuddyCliFeatures>(resolve => execFile(command, [...prefixArgs, '--help'],
    { cwd, env: cliChildEnv(), windowsHide: true, timeout: 4000, maxBuffer: 512 * 1024 }, (error, stdout) => {
      // A timeout, missing executable or removed cwd must not freeze an empty capability set.
      if (error && cliFeatures.get(key)?.promise === promise) cliFeatures.delete(key);
      const flags = new Set(error ? [] : stdout.split(/\r?\n/).map(line => /^\s*(?:-\w,\s*)?(--[\w-]+)(?:[\s=]|$)/.exec(line)?.[1]));
      resolve({ partials: flags.has('--include-partial-messages'), tools: flags.has('--tools'), maxTurns: flags.has('--max-turns'), ...(flags.has('--resume') && {resume: true as const}) });
    }));
  if (cliFeatures.size >= 64) cliFeatures.delete(cliFeatures.keys().next().value!);
  cliFeatures.set(key, { promise, until: now + FEATURE_TTL_MS });
  return promise;
}
// Convert CodeBuddy's JSONL to a public-only subset before logging or buffering it.
export class CodeBuddyPublicStream {
  // Exit code 0 only means the CLI closed normally, not that the model turn succeeded.
  terminal?: { ok: true } | { ok: false; message: string };
  private providerHint?: CliFailure;
  get failureHint(): string | undefined {
    return this.providerHint && publicCliFailure(this.providerHint, this.label);
  }
  private pending = '';
  private skipping = false;
  private partial = new Map<string, string>();
  // Keep only projected facts. Null marks a duplicate or consumed ID; never join by name or position.
  private tools = new Map<string, {
    tool: string; evidence?: ToolEvidence; session?: string; parent?: string;
  } | null>();
  constructor(private readonly emit: (line: string, progress: boolean) => void, private readonly label = 'CodeBuddy', private readonly onUsage?: AgentRunRequest['onUsage'],private readonly verifyReviewModel=false) {}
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
    if(this.verifyReviewModel){const model=r.type==='system'&&r.subtype==='init'?name(r.model):r.type==='assistant'?name(r.message?.model):undefined;
      if(model)this.onUsage?.({key:'review-model',source:'codebuddy',model,tokens:{}});
    }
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
    if (r.type === 'assistant' && (r.error || r.message?.error || r.is_error === true)) {
      // Some Claude-shaped clients send an assistant error before the final receipt. Its body is
      // provider diagnostics, not user-visible prose. A later explicitly successful turn still wins.
      this.providerHint = cliFailureReason(r.error, r.message?.error) ?? this.providerHint;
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
          const tool = safeToolName(b.name) ?? 'tool';
          const parent = safeToolCallId(r.parent_tool_use_id);
          const id = (r.session_id != null && !session_id) || (r.parent_tool_use_id != null && !parent)
            ? undefined : safeToolCallId(b.id);
          const duplicate = id && this.tools.has(id);
          const toolCallId = !duplicate && this.tools.size < 4096 ? id : undefined;
          const evidence = toolEvidence(this.label === 'Qoder' ? 'qoder' : 'codebuddy', tool, toolCallId,
            'tool_started', { command: leadingCommand(b.input?.command) });
          if (id && duplicate) this.tools.set(id, null);
          if (toolCallId) this.tools.set(toolCallId, { tool, evidence, session: session_id, parent });
          send({ type: 'assistant', message: { content: [{ type: 'tool_use', name: tool,
            toolCallId, toolPhase: 'tool_started', toolEvidence: evidence }] } });
        }
        if (r.type === 'user' && b?.type === 'tool_result') {
          const id = safeToolCallId(b.tool_use_id);
          const active = id && this.tools.get(id);
          const match = active && active.session === (r.session_id ?? undefined) &&
            active.parent === (r.parent_tool_use_id ?? undefined) ? active : undefined;
          if (id && match) this.tools.set(id, null);
          // is_error describes the tool, not a process exit code. Do not parse result content.
          send({ type: 'status', phase: b.is_error ? 'tool_failed' : 'tool_finished',
            toolCallId: match ? id : undefined, toolName: match?.tool ?? 'tool', toolEvidence: match?.evidence });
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
      const reason = is_error ? cliFailureReason(r.errors_info, r.error, r.errors, r._meta?.['codebuddy.ai/errorMessage'], r.result, r.subtype) ?? this.providerHint : undefined;
      const message = reason ? publicCliFailure(reason, this.label) : /empty[_ ]model[_ ]response|empty[_ ]stream|only placeholder chunks/i.test(signals)
        ? `${this.label}：模型未返回有效响应。`
        : /stream[_ ]timeout|stream timed out|流式响应超时/i.test(signals) ? `${this.label}：模型响应流超时。`
        : /error_max_turns/.test(r.subtype ?? '') ? `${this.label}：达到 CLI 轮次上限。`
        : `${this.label}：模型执行失败（CLI 返回了错误结果）。`;
      if (is_error) { this.providerHint = reason; this.terminal = { ok: false, message }; }
      else if (!this.terminal) this.terminal = { ok: true };
      send({ type: 'result', is_error, result: is_error ? message : typeof r.result === 'string' ? r.result : '', session_id, usage }, false);
    }
  }
}
