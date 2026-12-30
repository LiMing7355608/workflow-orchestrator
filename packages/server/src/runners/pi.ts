import { cliChildEnv } from './child-env.js';
/**
 * Pi RPC (not ACP): configure a new ephemeral process before admitting the prompt.
 * Official protocol: github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/rpc.md
 * An allowlist is *not* a filesystem sandbox. No shell, extensions, MCP or implicit resume.
 */
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import type { AgentCancelRequest, AgentProfile, AgentRunRequest, AgentRunResult, AgentRunner } from '@orchestrator/core';
import { resolveExecutable } from '../probe.js';
import { silentLog, type LogSink } from '../log.js';
import { killProcessTree } from '../process-tree.js';
import type { ProcessRegistry } from '../registry.js';
import type { ModelDirectory } from '../model-providers.js';
import { reasoningOptions } from '../reasoning.js';
import { nativeDeadline, numericUsage } from './native-stream.js';

type Frame = Record<string, unknown>;
const obj = (value: unknown): Frame => value && typeof value === 'object' && !Array.isArray(value) ? value as Frame : {};
const MODEL = 'Pi 未确认指定的完整模型 ID；请在该客户端的模型目录中重新选择。';
const LEVEL = 'Pi 未确认该模型的指定档位；未发送任务，不会自动换档。';
const safeFlags = ['--mode', 'rpc', '--no-session', '--no-approve', '--no-extensions', '--no-mcp', '--no-skills', '--no-prompt-templates'];
const readTools = 'read,grep,find,ls';
const knownTools = new Set(['read','grep','find','ls','edit','write']);
const knownLevels = new Set(['off','minimal','low','medium','high','xhigh','max']);
const str = (value: unknown): string | undefined => typeof value === 'string' ? value : undefined;
// Only public text blocks and their deltas enter the transcript. Strip terminal controls.
const publicText = (value: unknown): string => typeof value === 'string' ? value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g,'') : '';
const MAX_LINE = 8 * 1024 * 1024;
const MAX_ANSWER = 1024 * 1024;
class PiError extends Error {}
const fault = (message: string) => new PiError(message);
const safeError = (err: unknown) => err instanceof PiError ? err.message : 'Pi RPC 连接失败；请检查安装、登录和客户端版本。';

function identity(value: unknown): string | undefined {
  const { provider, id } = obj(value);
  if (typeof provider !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(provider) ||
      typeof id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._/:@+~-]{0,255}$/.test(id)) return;
  return provider + '/' + id;
}
function stableModels(data: Frame): ModelDirectory['models'] {
  if (!Array.isArray(data.models)) throw fault('Pi 没有返回模型列表，请检查客户端版本。');
  const options = new Map<string,ModelDirectory['models'][number]>();
  for (const value of data.models) {
    const id = identity(value);
    if (!id || options.has(id)) continue;
    const model = obj(value), name = str(model.name)?.trim();
    options.set(id, { id, name: name && name.length <= 150 && !/[\x00-\x1f\x7f]/.test(name) ? name : id, group: String(model.provider) });
  }
  return [...options.values()];
}
function levelIds(data: Frame): string[] {
  return Array.isArray(data.levels) ? data.levels.filter((v): v is string => typeof v === 'string' && knownLevels.has(v)) : [];
}

/** One NDJSON connection; stdout is protocol-only, stderr is drained but never published. */
class PiPeer {
  readonly life = new AbortController();
  readonly closed: Promise<void>;
  onEvent?: (event: Frame) => void;
  private pending = new Map<string, { type: string; resolve: (v: Frame) => void; reject: (e: Error) => void }>();
  private seq = 0;
  private buf = '';
  private stopping?: Promise<boolean>;
  constructor(readonly proc: ChildProcessWithoutNullStreams, readonly log: LogSink) {
    this.closed = new Promise(resolve => proc.once('close', () => { this.fail('Pi 进程已退出，未确认本次任务完成。'); resolve(); }));
    proc.on('error', () => this.fail('无法启动 Pi，请检查本机 CLI 安装和版本。'));
    proc.stdin.on('error', () => this.fail('Pi RPC 输入通道已断开。'));
    proc.stdout.on('error', () => this.fail('Pi RPC 输出通道已断开。'));
    proc.stderr.on('error', () => {}); proc.stderr.resume();
    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data', (chunk: string) => {
      if (this.life.signal.aborted) return;
      this.buf += chunk;
      for (;;) {
        const end = this.buf.indexOf('\n');
        if ((end < 0 ? this.buf.length : end) > MAX_LINE) { this.fail('Pi RPC 单条消息过大，已停止接收。'); return; }
        if (end < 0) return;
        const line = this.buf.slice(0,end); this.buf = this.buf.slice(end+1);
        if (!line.trim()) continue;
        let f: Frame;
        try { f = obj(JSON.parse(line)); } catch { this.fail('Pi 没有返回有效 RPC 消息，请检查版本与启动参数。'); return; }
        if (f.type === 'extension_ui_request') { this.fail('Pi 请求交互或额外授权，已停止；未自动批准。'); return; }
        if (f.type === 'response') {
          const id = str(f.id), p = id ? this.pending.get(id) : undefined;
          if (!p) continue;
          this.pending.delete(id!);
          if (f.command !== p.type || f.success !== true) {
            p.reject(fault(p.type === 'set_thinking_level' ? LEVEL : p.type === 'set_model' ? MODEL :
              'Pi RPC 未确认操作 ' + p.type + '，请检查登录及客户端版本。'));
          } else p.resolve(obj(f.data));
        } else {
          try { this.onEvent?.(f); } catch { this.fail('Pi 工作台事件处理失败。'); return; }
        }
        if (this.life.signal.aborted) return;
      }
    });
  }
  fail(message: string) {
    if (this.life.signal.aborted) return;
    const e = fault(message); this.life.abort(e); this.buf = '';
    for (const p of this.pending.values()) p.reject(e);
    this.pending.clear();
  }
  command(type: string, args: Frame = {}): Promise<Frame> {
    if (this.life.signal.aborted) return Promise.reject(this.life.signal.reason);
    const id = 'pi-' + (++this.seq);
    return new Promise((resolve, reject) => {
      this.pending.set(id, { type, resolve, reject });
      this.proc.stdin.write(JSON.stringify({ id, type, ...args }) + '\n');
    });
  }
  close(cancel = false): Promise<boolean> {
    return this.stopping ??= (async () => {
      if (cancel && this.proc.stdin.writable && !this.proc.stdin.destroyed)
        this.proc.stdin.write('{"type":"abort","id":"host-stop"}\n');
      this.fail('Pi RPC 连接已结束。');
      this.proc.stdin.end();
      if (await Promise.race([this.closed.then(() => true), sleep(350, false, {ref:false})])) return !!this.proc.pid;
      await killProcessTree(this.proc.pid, { force: true, log: this.log });
      return !!this.proc.pid && await Promise.race([this.closed.then(() => true), sleep(2_000,false,{ref:false})]);
    })();
  }
}
async function connect(bin: string, cwd: string, tools: string | undefined, log = silentLog, signal?: AbortSignal, offline = tools===undefined) {
  const exe = await resolveExecutable(bin);
  // 停止落在解析可执行文件的异步窗口里：不要再 spawn 子进程。
  if (signal?.aborted) throw fault('Pi 启动已取消。');
  if (!exe) throw fault('找不到 Pi 客户端。请先在本机安装并登录 Pi。');
  const args = [...safeFlags, ...(offline?['--offline']:[]), ...(tools?['--tools',tools]:['--no-tools'])];
  // Never append profile/request argv; only the resolved executable and constant flags reach the shell shim.
  const proc = spawn(exe.command, [...exe.prefixArgs, ...args], { env: cliChildEnv(),
    cwd, windowsHide: true, detached: process.platform !== 'win32', stdio:['pipe','pipe','pipe'],
  });
  return new PiPeer(proc, log);
}
async function choose(peer: PiPeer, wanted: string, options: ModelDirectory['models']) {
  if (!options.some(m => m.id === wanted)) throw fault(MODEL);
  const at = wanted.indexOf('/');
  await peer.command('set_model', {provider:wanted.slice(0,at), modelId:wanted.slice(at+1)});
  const state = await peer.command('get_state');
  if (identity(state.model) !== wanted) throw fault(MODEL);
  return state;
}

/** Local directory read, no prompts, chat history, usage claim, credential output or paid generation. */
export async function listPiModels(profile: AgentProfile, cwd: string, selected?: string): Promise<ModelDirectory> {
  const peer = await connect(profile.launch.bin, cwd, undefined);
  const timeout = setTimeout(() => peer.fail('Pi 读取模型目录超时。'),15_000);
  try {
    const models = stableModels(await peer.command('get_available_models'));
    let state = await peer.command('get_state');
    const defaultModel = identity(state.model);
    const target = models.find(m => m.id === (selected ?? defaultModel));
    if (target) {
      if (target.id !== defaultModel) state = await choose(peer,target.id,models);
      const levels = levelIds(await peer.command('get_available_thinking_levels'));
      target.reasoning = reasoningOptions(levels, levels.includes(String(state.thinkingLevel)) ? String(state.thinkingLevel) : undefined);
    }
    return {models, defaultModel: models.some(m => m.id === defaultModel) ? defaultModel : undefined,
      selectedModel:target?.id, source:'Pi RPC 本机目录', checkedAt:new Date().toISOString(),
      message: !models.length ? 'Pi 当前没有可用模型，请先在客户端完成登录。' : undefined };
  } finally { clearTimeout(timeout); await peer.close(); }
}

type Active = { runId: string; nodeId: string; abort: () => Promise<boolean> };
export class PiRpcRunner implements AgentRunner {
  private active = new Set<Active>();
  constructor(private readonly log:LogSink = silentLog, private readonly registry?: ProcessRegistry) {}
  async cancel(r:AgentCancelRequest) {
    const slots = [...this.active].filter(s => s.runId === r.runId && (r.nodeId === undefined || s.nodeId === r.nodeId));
    return (await Promise.all(slots.map(s => s.abort()))).filter(Boolean).length;
  }
  async run(req:AgentRunRequest, emit:(s:string)=>void): Promise<AgentRunResult> {
    const failure = (error:string): AgentRunResult => ({ok:false, output:'', exitCode:null, error});
    if (req.signal?.aborted) return {...failure('已停止'),cancelled:true};
    if (req.sessionId) return failure('Pi 暂不恢复历史会话；请明确新开会话。');
    const prompt = req.stdin ?? req.prompt;
    if (!prompt?.trim()) return failure('Pi 本次没有收到任务。');
    let peer:PiPeer | undefined, registration:Promise<unknown> | undefined, cancelled=false, timedOut=false;
    const slot:Active = {runId:req.runId,nodeId:req.nodeId,abort:async () => {
      cancelled = true; return (await peer?.close(true)) ?? false;
    }};
    const cancel = () => { void slot.abort(); };
    this.active.add(slot);
    req.signal?.addEventListener('abort',cancel,{once:true});
    const deadline = nativeDeadline(req, () => { timedOut=true; void peer?.close(true); });
    try {
      peer = await connect(req.bin,req.cwd,req.supervisorControl?undefined:req.policy === 'default' ? readTools : readTools + ',edit,write',this.log,req.signal,false);
      const p=peer;
      if (cancelled || timedOut || req.signal?.aborted) throw fault('Pi 启动已取消。');
      if (p.proc.pid && this.registry) registration=this.registry.register({pid:p.proc.pid,runId:req.runId,nodeId:req.nodeId,
        agentId:req.agentId,bin:req.bin,startedAt:new Date().toISOString()}).catch(()=>this.log.warn('Pi 子进程登记失败'));
      const options=stableModels(await p.command('get_available_models'));
      const state=req.model ? await choose(p,req.model,options) : await p.command('get_state');
      const expected=identity(state.model);
      if (!expected || !options.some(m=>m.id===expected)) throw fault(MODEL);
      if (req.reasoningEffort) {
        const levels=levelIds(await p.command('get_available_thinking_levels'));
        if (!levels.includes(req.reasoningEffort)) throw fault(LEVEL);
        if (state.thinkingLevel !== req.reasoningEffort) await p.command('set_thinking_level',{level:req.reasoningEffort});
        const applied=await p.command('get_state');
        if (identity(applied.model)!==expected) throw fault(MODEL);
        if (applied.thinkingLevel!==req.reasoningEffort) throw fault(LEVEL);
      }
      const safeEmit = (f:Frame) => { try { emit(JSON.stringify(f)+'\n'); } catch { /* monitor detached */ } };
      let finish!:()=>void, output='', streamed='', clean=false, usage:ReturnType<typeof numericUsage>;
      const settled=new Promise<void>(resolve=>{finish=resolve;});
      const ended=()=>finish(); p.life.signal.addEventListener('abort',ended,{once:true});
      p.onEvent=f=>{
        if (f.type === 'message_update') {
          const update = obj(f.assistantMessageEvent);
          if (update.type !== 'text_delta') return;
          const delta = publicText(update.delta);
          if (!delta) return;
          if (streamed.length + delta.length > MAX_ANSWER) { p.fail('Pi 公开文本过大，未作为完整结果交付。'); return; }
          streamed += delta;
          deadline.observe();
          safeEmit({type:'text',text:delta});
          return;
        }
        if (f.type==='agent_start' || f.type==='turn_start') { output=''; clean=false; usage=undefined; }
        if (f.type==='tool_execution_start' || f.type==='tool_execution_end') {
          if(req.supervisorControl){p.fail('Pi 无工具会话报告了工具调用，未采用回复。');return;}
          const name=str(f.toolName), callId=str(f.toolCallId);
          if (!name || !knownTools.has(name)) return;
          deadline.observe();
          const phase=f.type==='tool_execution_start'?'tool_started':f.isError===true?'tool_failed':'tool_completed';
          safeEmit({type:'tool_call',name,toolPhase:phase,...(callId && /^[A-Za-z0-9_-]{1,128}$/.test(callId) &&
            !/^(?:sk-|gh[pousr]_|github_pat_|xox[baprs]-|AKIA|secret|token|bearer|password|api[_-]?key)/i.test(callId) ? {toolCallId:callId}:{})});
        }
        if (f.type==='message_end') {
          const m=obj(f.message); if (m.role!=='assistant') return;
          if(req.supervisorControl&&Array.isArray(m.content)&&m.content.some(b=>/tool|function_call/i.test(String(obj(b).type??'')))){
            p.fail('Pi 无工具会话返回工具块，未采用回复。');return;
          }
          // A private thinking block, tool inputs, tool output or provider errors must not become the public answer.
          output=Array.isArray(m.content)?m.content.filter(b=>obj(b).type==='text').map(b=>publicText(obj(b).text)).join(''):'';
          if (output.trim()) deadline.observe();
          if (output.length>MAX_ANSWER) { p.fail('Pi 最终答复过大，未作为完整结果交付。'); return; }
          clean=m.stopReason==='stop'; usage=numericUsage(m.usage);
        }
        if (f.type==='agent_settled') { if(f.aborted!==false) clean=false; finish(); }
      };
      try {
        deadline.ready();
        const ack = await p.command('prompt',{message:prompt});
        if (ack.disposition !== 'started') throw fault('Pi 没有立即启动本次任务；未把排队或扩展接管当作完成。');
        await settled;
        if (p.life.signal.aborted) throw p.life.signal.reason;
        if (!clean || !output.trim()) throw fault('Pi 未确认本轮正常完成，未将中断或截断的答复作为结果。');
        // runTextTurn already received these public deltas. Send a corrective final only if the authoritative
        // final answer differs (e.g. automatic retry); never append an identical answer a second time.
        if (streamed!==output || usage) safeEmit({type:'final',...(streamed===output?{}:{text:output}),...(usage?{usage}:{})});
        return {ok:true, output, exitCode:0};
      } finally {p.life.signal.removeEventListener('abort',ended);p.onEvent=undefined;}
    } catch(e) {
      return {...failure(cancelled?'已停止':timedOut?'Pi RPC 请求超时。':safeError(e)),...(cancelled?{cancelled:true}:timedOut?{timedOut:true}:{})};
    } finally {
      deadline.close(); req.signal?.removeEventListener('abort',cancel);
      const confirmed=await peer?.close(cancelled||timedOut);
      if(confirmed && registration && peer?.proc.pid) {
        await registration;
        await this.registry?.unregister(peer.proc.pid).catch(()=>this.log.warn('Pi 子进程注销失败'));
      }
      this.active.delete(slot);
    }
  }
}
