import { buildAgentArgv, createParser, longTurnLimitMs, type AgentEvent, type AgentProfile, type AgentRunner, type AgentRunRequest, type AgentRunResult } from '@orchestrator/core';
import { z } from 'zod';
import { withReasoning } from './reasoning.js';
import { planReviewHardLimitMs } from './review-progress-deadline.js';

export const modelIdSchema = z.string().trim().min(1).max(512).refine((id) => !/[\x00-\x1f\x7f]/.test(id), '模型选择含有无效字符。');

export function supportsModel(agent: AgentProfile): boolean {
  return agent.transport === 'acp' || agent.transport === 'pi-rpc' || agent.transport === 'codex-app-server' ||
    agent.transport === 'claude-sdk' || agent.transport === 'http-model' || (!agent.transport || agent.transport === 'cli') && Boolean(agent.launch.modelArgs);
}

interface TextTurn {
  dialogueNodeId?: string;
  reviewModelSlot?: string;
  runId: string;
  nodeId: string;
  cwd: string;
  prompt: string;
  model?: string;
  reasoningEffort?: string;
  sessionId?: string;
  sessionTitle?: string;
  signal?: AbortSignal;
  timeoutMs?: number;
  longTurn?: boolean;
  /** Host-only; plan verification has its own bounded deliberation budget. */
  reviewTurn?: boolean;
  /** Allow bounded progress grace only inside known streaming CLI adapters. */
  progressGraceMs?: number;
  progressDeadline?: AgentRunRequest['progressDeadline'];
  onProcessStatus?: AgentRunRequest['onProcessStatus'];
  onText?: (text: string) => void;
  capturePublicAnswer?: boolean;
  publicAnswersOnly?: boolean;
  /** Resume a native thread without falling back to starting a different one. */
  requireSameSession?: boolean;
  onNativeSession?: AgentRunRequest['onNativeSession'];
  onEvents?: (events: AgentEvent[]) => void;
}

export async function runTextTurn(runner: AgentRunner, agent: AgentProfile, turn: TextTurn): Promise<string[]> {
  if (turn.model && !supportsModel(agent)) throw new Error('该 Agent 使用客户端配置的模型。');
  const policy = 'default';
  const parser = createParser(agent.launch.parser, turn.capturePublicAnswer);
  const argv = buildAgentArgv(agent, {
    prompt: turn.prompt, workdir: turn.cwd, policy,
    model: agent.transport === 'acp' || agent.transport === 'pi-rpc' || agent.transport === 'http-model' ? undefined : turn.model,
    session: turn.sessionId, resume: Boolean(turn.sessionId),
  });
  if (agent.cliModelCatalog === 'opencode' && !turn.sessionId && turn.sessionTitle) argv.push('--title', turn.sessionTitle);
  let text = '';
  let final = '';
  function collect(events: AgentEvent[]) {
    turn.onEvents?.(events);
    for (const event of events) {
      if ((event.kind === 'result' || event.kind === 'text' && (!turn.publicAnswersOnly || event.publicText || agent.transport === 'http-model')) && event.text) {
        if (event.kind === 'result') final = event.text.slice(-48_000);
        else text = (text + event.text).slice(-48_000);
        const progress = (event.kind === 'result' ? final : text).trim();
        if (progress) turn.onText?.(progress);
      }
    }
  }
  const timeoutMs = turn.reviewTurn ? Math.min(planReviewHardLimitMs(agent), turn.timeoutMs ?? Infinity) :
    turn.longTurn ? Math.min(longTurnLimitMs(agent), turn.timeoutMs ?? Infinity) :
    Math.min(agent.timeoutMs, turn.timeoutMs ?? (agent.transport === 'http-model' ? agent.timeoutMs : 180_000));
  const result = await runner.run(withReasoning(agent, {
    runId: turn.runId, nodeId: turn.nodeId, agentId: agent.id, bin: agent.launch.bin,
    ...(turn.dialogueNodeId && { dialogueNodeId: turn.dialogueNodeId }),
    ...(turn.reviewModelSlot && { reviewModelSlot: turn.reviewModelSlot }),
    argv, cwd: turn.cwd, policy, model: turn.model, reasoningEffort: turn.reasoningEffort, sessionId: turn.sessionId, signal: turn.signal,
    stdin: agent.launch.stdin ? turn.prompt : undefined, prompt: turn.prompt,
    timeoutMs,
    ...(turn.requireSameSession && { requireSameSession: true }),
    ...(turn.onNativeSession && {onNativeSession:turn.onNativeSession}),
    progressGraceMs: turn.progressGraceMs, progressDeadline: turn.progressDeadline, onProcessStatus: turn.onProcessStatus,
    ...(turn.longTurn && { observeTurnActivity: true }),
  }, turn.reasoningEffort), (chunk) => collect(parser.push(chunk)));
  collect(parser.finish());
  turn.signal?.throwIfAborted();
  if (!result.ok) {
    if (turn.longTurn && result.timedOut && !result.cancelled && result.diagnostic?.timeoutSource !== 'provider') {
      const limitMs = result.diagnostic?.limitMs ?? timeoutMs;
      const limit = Math.ceil(limitMs / 1000);
      const timeoutSource = result.diagnostic?.timeoutSource ?? 'overall';
      const message = timeoutSource === 'first-response' ? `等待首次公开回复已达到 ${limit} 秒时限。` :
        timeoutSource === 'inactivity' ? `已连续 ${limit} 秒未收到可确认的进展。` : `本机调用已达到 ${limit} 秒时限。`;
      const suggestion = agent.transport === 'http-model' ? '可缩短议题，或在模型接口设置调整单次时限。'
        : '可缩短议题后重试此轮。';
      throw new TextTurnFailure({ ...result, error: message + suggestion,
        diagnostic: { ...result.diagnostic, kind: 'timeout', timeoutSource, limitMs } });
    }
    throw new TextTurnFailure(result);
  }
  return [...new Set([final, text, turn.publicAnswersOnly ? '' : result.output].filter(Boolean))];
}

export class TextTurnFailure extends Error {
  readonly diagnostic?: AgentRunResult['diagnostic'];
  constructor(result: AgentRunResult) {
    super(result.error || 'Agent 调用未完成，请检查客户端并重试。');
    this.diagnostic = result.diagnostic ?? (result.timedOut ? { kind: 'timeout' } : undefined);
  }
}

export class InvalidTurnOutput extends Error {}

function* jsonObjects(text: string): Generator<string> {
  let start = -1;
  let depth = 0;
  let inString = false;
  let escape = false;
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (depth === 0) {
      if (char === '{') { start = i; depth = 1; }
      continue;
    }
    if (inString) {
      if (escape) escape = false;
      else if (char === '\\') escape = true;
      else if (char === '"') inString = false;
    } else if (char === '"') inString = true;
    else if (char === '{') depth += 1;
    else if (char === '}' && --depth === 0) yield text.slice(start, i + 1);
  }
}

export function readTurnJson<T>(texts: string[], schema: z.ZodType<T, z.ZodTypeDef, unknown>, error: string): T {
  let issue: z.ZodIssue | undefined;
  const checked = new Set<string>();
  for (const value of texts) {
    // A native response can include more than one complete JSON object and arbitrary prose around it.
    for (const json of jsonObjects(value.slice(-160_000))) {
      if (checked.has(json)) continue;
      checked.add(json);
      try {
        const parsed = schema.safeParse(JSON.parse(json));
        if (parsed.success) return parsed.data;
        issue ??= parsed.error.issues[0];
      } catch {
        // A plain JSON answer can contain fenced Markdown of its own.
      }
    }
  }
  const field = issue?.path.join('.') || '回复';
  const detail = issue?.code === 'too_big' ? `字段 ${field} 超出允许长度（${issue.maximum}）。` :
    issue?.code === 'invalid_type' ? `字段 ${field} 缺失或类型不符。` : issue ? `字段 ${field} 未通过校验。` : '';
  throw new InvalidTurnOutput(error + (detail ? ' ' + detail : ''));
}
