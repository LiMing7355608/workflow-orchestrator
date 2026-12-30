import { createHash } from 'node:crypto';
import { leadingCommand, safeToolCallId, safeToolName, toolEvidence, type AgentRunRequest } from '@orchestrator/core';
import { cliFailureReason, publicCliFailure } from './cli-failure.js';
import { openCodeTokens } from '../token-usage.js';

// CLI formats are not interchangeable: emit only fields from that CLI's public contract.
// Never pass raw diagnostic text, rejected JSON, tool input/output, or terminal escape sequences to the diary.
type Emit = (line: string, progress: boolean) => void;
type Receipt = { ok: true } | { ok: false; message: string };
type Row = Record<string, unknown>;
const obj = (x: unknown): Row => x && typeof x === 'object' && !Array.isArray(x) ? x as Row : {};
const token = (v: unknown) => typeof v === 'string' && /^[a-zA-Z0-9_.:/-]{1,128}$/.test(v) ? v : undefined;
const BOUND = 8 * 1024 * 1024;
class Lines {
  private part = ''; private skip = false;
  constructor(private readonly read: (line: string) => void) {}
  push(s: string) {
    const lines = s.split('\n');
    for (let i=0;i<lines.length;i++) {
      if (!this.skip && this.part.length + lines[i]!.length <= BOUND) this.part += lines[i];
      else { this.skip = true; this.part = ''; }
      if (i < lines.length - 1) this.finish();
    }
  }
  finish() { const line=this.part, skip=this.skip; this.part=''; this.skip=false; if (!skip && line.trim()) this.read(line); }
}
export class OpenCodePublicStream {
  terminal?: Receipt;
  /** Object identity changes on a new step. Never use another session's final to close this process. */
  completedTurn?: {sessionId: string};
  private owner?: string;
  get sessionOwner() { return this.owner; }
  private lines: Lines;
  // Replaying an unchanged public frame or tool phase is not new progress. Keep only
  // bounded fingerprints, never private message bodies or tool arguments.
  private readonly observed = new Set<string>();
  private newProgress(key: string): boolean {
    if (this.observed.has(key) || this.observed.size >= 10_000) return false;
    this.observed.add(key);
    return true;
  }
  constructor(emit: Emit, onUsage?: AgentRunRequest['onUsage'], strictProgress = false, expectedSession?: string, ownedImplementation = false) {
    const send = (r: Row, progress=true) => emit(JSON.stringify(r)+'\n',progress);
    this.lines = new Lines(line => {
      let r: Row; try { r=obj(JSON.parse(line)); } catch { return; }
      const p=obj(r.part);
      const sessionID = token(r.sessionID ?? r.session_id ?? p.sessionID ?? p.session_id);
      if (r.type === 'step_start' && sessionID && !this.owner && (!expectedSession || expectedSession === sessionID)) this.owner = sessionID;
      if (ownedImplementation && sessionID && (this.owner ?? expectedSession) && sessionID !== (this.owner ?? expectedSession)) {
        // An initial mismatch must still reach strict-resume validation, but foreign text/tools/results never count.
        if (r.type === 'step_start' && !this.owner) send({type:'step_start',sessionID},false);
        return;
      }
      if (r.type==='step_start') {
        this.completedTurn = undefined;
        if (ownedImplementation && this.terminal?.ok) this.terminal = undefined;
        if (sessionID) send({type:'step_start',sessionID},false);
      }
      if (r.type==='text' && (p.type === 'text' || !p.type) && r.subtype!=='reasoning') {
        const text=p.text ?? r.text;
        if(typeof text==='string' && text.trim()) {
          const part = token(p.id) ?? 'anonymous';
          const progress = !strictProgress || this.newProgress('text:'+part+':'+createHash('sha256').update(text).digest('hex'));
          send({type:'text',part:{type:'text',text}}, progress);
        }
      }
      if (r.type==='tool_use') {
        // OpenCode ToolPart.state is a tagged union. Some CLI versions only deliver the completed state.
        const state = obj(p.state), status = state.status;
        const toolPhase = status === 'running' ? 'tool_started' : status === 'completed' ? 'tool_completed' :
          status === 'error' ? 'tool_failed' : undefined;
        // New OpenCode parts carry the call in id and the clock on the part.
        // Older id values can be message-part IDs, never promote those to calls.
        const tool = safeToolName(p.tool ?? p.name ?? r.tool) ?? 'tool';
        const nativeId = typeof p.id==='string' && /^(call_|toolu_)/.test(p.id) ? p.id : undefined;
        const toolCallId = safeToolCallId(p.callID ?? p.callId ?? p.call_id ?? nativeId);
        const clock = obj(p.time);
        const { start = clock.ran, end = clock.completed } = obj(state.time);
        const durationMs = typeof start === 'number' && Number.isSafeInteger(start) && start >= 0 &&
          typeof end === 'number' && Number.isSafeInteger(end) && end >= start ? end - start : undefined;
        const evidence = toolEvidence('opencode', tool, toolCallId, toolPhase, {
          command: leadingCommand(obj(state.input).command), exitCode: obj(state.metadata).exit, durationMs,
        });
        send({ type: 'tool_use', part: { tool, toolPhase, toolCallId, toolEvidence: evidence } },
          strictProgress ? Boolean(toolPhase && toolCallId && this.newProgress('tool:'+toolCallId+':'+toolPhase)) : toolPhase !== undefined);
      }
      if (r.type==='step_finish') {
        const id = token(p.id);
        onUsage?.({ key:id ?? 'unknown-step', source:'opencode', tokens:id ? openCodeTokens(p.tokens) : {} });
        const tokens: Row = {};
        for (const k of ['input','output','total']) {const v = obj(p.tokens)[k]; if(typeof v==='number' && Number.isSafeInteger(v) && v>=0) tokens[k]=v;}
        if(Object.keys(tokens).length) send({type:'step_finish',part:{tokens}},false);
        if (p.reason === 'length' && this.terminal?.ok !== false) { this.terminal = {ok:false,message:'OpenCode：达到模型输出上限。'}; this.completedTurn = undefined; }
        if ((p.reason === 'stop' || p.reason === 'end_turn') && this.terminal?.ok !== false) {
          this.terminal = {ok:true};
          if (this.owner && sessionID === this.owner) this.completedTurn ??= {sessionId: this.owner};
        }
      }
      if(r.type==='error' || r.type==='step_finish' && p.reason==='error') {
        const reason = cliFailureReason(r.error, p.error, r.message);
        const prior = this.terminal?.ok === false ? this.terminal.message : undefined;
        this.terminal={ok:false,message:reason ? publicCliFailure(reason,'OpenCode') : prior ?? 'OpenCode：CLI 返回了错误结果。'};
        send({type:'error',message:this.terminal.message},false);
      }
    });
  }
  push(s: string) { this.lines.push(s); } finish() { this.lines.finish(); }
}
export class ZCodeDocument {
  terminal?: Receipt;
  private document=''; private overflow=false;
  constructor(private readonly emit: Emit, private readonly supervisorControl=false) {}
  push(s:string) { if(this.document.length+s.length>BOUND) this.overflow=true; if(this.overflow){this.document='';return;} this.document+=s; }
  finish() {
    let raw: unknown;
    try { raw=JSON.parse(this.document); } catch { /* Never print unparseable buffers. */ }
    this.document='';
    if(this.supervisorControl) {
      const queue: unknown[] = [raw];
      while(queue.length) {
        const v = queue.pop();
        if(Array.isArray(v)) { for (const x of v) queue.push(x); continue; }
        const item=obj(v);
        if(['tool_use','tool_call','tool_result','tool_started','tool_completed','tool_failed'].includes(String(item.type)) || Array.isArray(item.tool_calls) && item.tool_calls.length > 0) {
          this.terminal={ok:false,message:'Z Code: supervisory turn reported a tool action.'};return;
        }
        for(const x of Object.values(item)) if(x && typeof x==='object') queue.push(x);
      }
    }
    const r = obj(Array.isArray(raw) ? raw.filter(x=>obj(x).type==='result').at(-1) : raw);
    const nested=obj(r.result ?? r.data);
    const value = [r.result,r.text,r.content,r.message,r.output,r.response,nested.text,nested.content,nested.output].find(x=>typeof x==='string' && x.trim()) as string | undefined;
    const failed = r.is_error===true || r.type==='error' || !!r.error;
    if(!value || failed) {
      const reason = failed ? cliFailureReason(r.error, r.message, r.errors, r.result) : undefined;
      this.terminal={ok:false,message:reason ? publicCliFailure(reason,'Z Code') : 'Z Code：未收到有效的最终结果。'};return;
    }
    this.terminal={ok:true};this.emit(JSON.stringify({type:'result',result:value})+'\n',true);
  }
}
export class TraeSimpleConsole {
  terminal?: Receipt; private summary=false; private panel=false; private lines:Lines;
  constructor(emit:Emit) {
    this.lines=new Lines(line=>{
      const s=line.replace(/\x1b\[[0-9;]*[a-zA-Z]/g,'').trim();
      if(s==='Execution Summary') {this.summary=true;return;}
      if(!this.summary)return;
      if(/^[│┃]\s*Success\s*[│┃]\s*✅\s*Yes\s*[│┃]$/u.test(s)) this.terminal={ok:true};
      if(/^[│┃]\s*Success\s*[│┃]\s*❌\s*No\s*[│┃]$/u.test(s)) this.terminal={ok:false,message:'Trae：执行摘要报告任务失败。'};
      if(this.terminal?.ok && /^╭[─ ]*Final Result[─ ]*╮$/u.test(s)) {this.panel=true;return;}
      if(this.panel && /^╰─+╯$/u.test(s)) {this.panel=false;return;}
      if(this.panel && /^│.*│$/u.test(s)) {const text=s.slice(1,-1).trim(); if(text)emit(text+'\n',true);}
    });
  }
  push(s:string){this.lines.push(s);} finish(){this.lines.finish();}
}
