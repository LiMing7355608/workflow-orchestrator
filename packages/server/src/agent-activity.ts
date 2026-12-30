import { randomUUID } from 'node:crypto';
import { publicTurnActivity } from './turn-activity.js';
import { safeToolName, cliProcessStatusText, buildAgentArgv, createParser, type AgentEvent, type AgentProfile, type AgentRunRequest, type AgentRunResult, type AgentRunner, type AgentUsageReport, type AgentUsageRow, type OrchestratorEvent, type RunFacts, type RunRole } from '@orchestrator/core';
import { ModelPool } from './model-pool.js';
import { grantedModel } from '@orchestrator/core';
import { grantError, resolveWorkerGrant } from './model-grants.js';
import { ProviderError } from './model-providers.js';
import { cleanTokens, collectTokens } from './token-usage.js';
import { chooseReasoning, offerReasoning, raiseReasoning, reasoningRequest, withReasoning, type ReasoningReceipt, type ResolveReasoning } from './reasoning.js';

const historyLimit = 300;
function byEnd(a: AgentInterval, b: AgentInterval) {
  return (a.finishedAt ?? a.startedAt).localeCompare(b.finishedAt ?? b.startedAt)
    || a.startedAt.localeCompare(b.startedAt);
}

export interface AgentInterval {
  id: string;
  runId: string;
  runTitle: string;
  nodeId?: string;
  transportNodeId?: string;
  agentId: string;
  role: 'spec' | 'plan' | 'check' | 'amend' | 'implement' | 'review' | 'dialogue';
  roleScope?: RunRole;
  lane?: string;
  model?: string;
  reasoning?: ReasoningReceipt;
  progress?: string;
  observedAt?: string;
  title: string;
  description: string;
  startedAt: string;
  finishedAt?: string;
  status: 'running' | 'completed' | 'failed' | 'interrupted';
}

type FailureCandidate = Required<Pick<AgentInterval, 'id' | 'runId' | 'nodeId' | 'agentId' | 'startedAt' | 'finishedAt' | 'role'>>;

type UsageWithActivity = AgentUsageRow & {
  activityRole?: AgentInterval['role'];
  roleScope?: RunRole;
  reasoning?: ReasoningReceipt;
};

/** Keep the latest worker admission of this attempt. A late settlement from an
 * older call or a parallel dialogue must not replace the node's model. */
export function executionModels(run: RunFacts, events: OrchestratorEvent[]) {
  const latest = new Map<string, UsageWithActivity>();
  for (const event of events) {
    if (event.type !== 'agent.usage' || event.runId !== run.id) continue;
    const row: UsageWithActivity = event.record;
    const id = row.nodeId;
    if (!id || (row.activityRole !== 'implement' && row.activityRole !== 'review')) continue;
    const node = run.nodes[id];
    if (!node?.startedAt || node.agentId !== row.agentId || node.type !== row.activityRole ||
        row.startedAt < node.startedAt || (node.finishedAt && row.startedAt > node.finishedAt)) continue;
    const previous = latest.get(id);
    if (!previous || previous.startedAt < row.startedAt || (previous.startedAt === row.startedAt &&
        (previous.id === row.id || row.status === 'pending'))) latest.set(id, row);
  }
  return new Map([...latest].map(([id, row]) => [id, {
    model: row.requestedModel ?? row.reportedModel, reportedModel:row.reportedModel, requestedModel:row.requestedModel, reasoning: row.reasoning,
  }]));
}

function describe(run: RunFacts, nodeId?: string): Pick<AgentInterval, 'role' | 'roleScope' | 'lane' | 'title' | 'description' | 'nodeId'> {
  const node = nodeId ? run.nodes[nodeId] : undefined;
  if (node?.type === 'implement' || node?.type === 'review') {
    return { role: node.type, title: node.title, description: node.description, nodeId };
  }
  const scope = /^role-(product|engineering|review)-/.exec(nodeId ?? '')?.[1] as RunRole | undefined;
  if (scope) {
    const label = { product: '产品经理', engineering: '工程师', review: '审查员' }[scope];
    return { role: 'dialogue', roleScope: scope, lane: label, title: label + '对话', description: '根据规格和当前流程给出建议', nodeId };
  }
  if (nodeId?.startsWith('check-')) {
    return { role: 'check', title: '任务草案交叉核对', description: '核对需求覆盖、依赖关系和验收条件' };
  }
  if (nodeId==='supervisor:final-delivery') return {role:'amend',title:'条件交付最终核对',description:'仅核对已人工批准的原候选包和原宿主合并凭证；无图修改'};
  if (run.frozenAt && nodeId) {
    return { role: 'amend', title: '调整任务图', description: '根据补充要求更新尚未开始的任务' };
  }
  return { role: 'plan', title: 'PM 任务分解', description: '读取规格并生成任务、执行角色和依赖' };
}

/** Only bind a relay owned by one planning turn. Never pass a host callback to the CLI. */
export function bindPlanningRelay(runner: AgentRunner, relay: { beginCall(id: string): void; processStatus?: AgentRunRequest['onProcessStatus'] }): AgentRunner {
  return {
    cancel: runner.cancel?.bind(runner),
    run: (request, onChunk) => runner.run({ ...request, onCallStart: id => {
      relay.beginCall(id);
      request.onCallStart?.(id);
    }, onProcessStatus: phase => {
      relay.processStatus?.(phase);
      request.onProcessStatus?.(phase);
    } }, onChunk),
  };
}

export class AgentActivity {
  private readonly intervals = new Map<string, AgentInterval>();

  constructor(
    private readonly getRun: (id: string) => RunFacts | undefined,
    private readonly notify: (id: string, scope?: RunRole) => void,
    private readonly persistReasoning?: (interval: AgentInterval) => Promise<unknown>,
    private readonly tokenLedger?: {
      write: (runId: string, record: AgentUsageRow) => Promise<unknown>;
      attempt: (runId: string, nodeId: string) => number | undefined;
    },
  ) {}

  // Match a committed call to the exact dispatch, not its timestamp. A reset and
  // fresh start may share one millisecond. Never derive a transport failure from
  // a failed delivery, interrupted process or the content of an output chunk.
  private readonly lastFailed = new WeakMap<NonNullable<RunFacts['nodes'][string]['dispatch']>, FailureCandidate>();
  // Keep the reminder window separate from the chart. A burst of successful
  // calls in another run must not evict an actionable failure. One small row per
  // run/node, rebuilt during the existing journal replay; no output or titles.
  private readonly failureCandidates = new Map<string, FailureCandidate>();

  recordOutcome(run: RunFacts, row: UsageWithActivity) {
    const { nodeId, id, agentId, startedAt, finishedAt, status } = row;
    if (!nodeId || !Object.hasOwn(run.nodes, nodeId)) return;
    const node = run.nodes[nodeId]!;
    // Same legacy fallback as projectHistory for a node-bound receipt.
    const role = row.activityRole ?? describe(run, nodeId).role;
    if (!node.dispatch || !id || !finishedAt || agentId !== node.dispatch.agentId ||
        (node.type !== 'implement' && node.type !== 'review') || role !== node.type ||
        !['failed', 'completed', 'interrupted'].includes(status)) return;
    const key = JSON.stringify([run.id, nodeId]);
    this.lastFailed.delete(node.dispatch);
    this.failureCandidates.delete(key);
    if (status !== 'failed' || agentId === 'orchestrator' || !(Date.parse(startedAt) <= Date.parse(finishedAt))) return;
    const candidate = { id, runId: run.id, nodeId, agentId, startedAt, finishedAt, role };
    this.lastFailed.set(node.dispatch, candidate);
    this.failureCandidates.set(key, candidate);
    if (this.failureCandidates.size > historyLimit) {
      // Runs can be replayed in any order. Evict by receipt time, not insertion order.
      const oldest = [...this.failureCandidates].reduce((a, b) =>
        Date.parse(a[1].finishedAt) <= Date.parse(b[1].finishedAt) ? a : b);
      this.failureCandidates.delete(oldest[0]);
    }
  }

  recentFailures(held: (runId: string) => boolean, now = Date.now()) {
    const failures: Omit<FailureCandidate, 'startedAt' | 'role'>[] = [];
    for (const entry of this.failureCandidates.values()) {
      const { id, runId, nodeId, agentId, finishedAt, startedAt } = entry;
      const end = Date.parse(finishedAt);
      if (!(end <= now && end >= now - 86_400_000)) continue;
      const run = this.getRun(runId);
      if (!run || run.completedAt || held(runId) || !Object.hasOwn(run.nodes, nodeId)) continue;
      const node = run.nodes[nodeId]!;
      if ((node.type !== 'implement' && node.type !== 'review') || entry.role !== node.type || !node.failureReason || !node.dispatch ||
          this.lastFailed.get(node.dispatch) !== entry || node.dispatch.agentId !== agentId ||
          !(Date.parse(node.startedAt ?? '') <= Date.parse(startedAt) && end <= Date.parse(node.finishedAt ?? ''))) continue;
      failures.push({ id, runId, nodeId, agentId, finishedAt });
    }
    return failures.sort((a, b) => Date.parse(b.finishedAt) - Date.parse(a.finishedAt) || a.id.localeCompare(b.id)).slice(0, 5);
  }

  get entries(): AgentInterval[] {
    return [...this.intervals.values()];
  }

  forget(runId: string): void {
    for (const [key, row] of this.failureCandidates) {
      if (row.runId === runId) this.failureCandidates.delete(key);
    }
    for (const [key, entry] of this.intervals) {
      if (entry.runId === runId) this.intervals.delete(key);
    }
  }

  observe(runner: AgentRunner, getAgent: (id: string) => AgentProfile | undefined, resolveReasoning: ResolveReasoning, liveDirectory = false): AgentRunner {
    return {
      cancel: runner.cancel?.bind(runner),
      run: async (request, onChunk) => {
        const run = this.getRun(request.runId);
        if (!run) return runner.run(request, onChunk);
        const agent = getAgent(request.agentId);
        const details = describe(run, request.nodeId);
        // The reducer preserves this dispatch object until a stop, reset or
        // new start. A node stop need not abort the whole run's signal, and
        // cancel() cannot find a transport that has not been launched yet.
        const dispatch = run.nodes[request.nodeId]?.dispatch;
        const superseded = () => dispatch !== undefined &&
          this.getRun(run.id)?.nodes[request.nodeId]?.dispatch !== dispatch;
        const cancelled: AgentRunResult = { ok:false, output:'', exitCode:null, cancelled:true };
        const role = details.role === 'implement' ? 'implement' : ['review', 'check'].includes(details.role) ? 'review' : 'plan';
        const configuredId = role === 'implement' ? run.implementAgentId : role === 'review' ? run.reviewAgentId : run.plannerAgentId;
        const original = resolveWorkerGrant(run, request, details.role, details.roleScope);
        const delegated=!!run.supervisor && process.env.ORCHESTRATOR_DELEGATE_RUN===run.id &&
          process.env.ORCHESTRATOR_DELEGATE_MODEL==='gpt-6-luna' && request.agentId==='codex' && request.model==='gpt-6-luna' &&
          run.nodes[request.nodeId]?.agentId==='opencode' && dispatch?.agentId==='codex' && dispatch.requestedModel===request.model;
        const delegatedPlanner=!!run.supervisor && process.env.ORCHESTRATOR_DELEGATE_RUN===run.id &&
          process.env.ORCHESTRATOR_DELEGATE_MODEL==='gpt-6-luna' && request.agentId==='codex' && request.model==='gpt-6-luna' &&
          run.plannerAgentId==='codex' && request.nodeId==='supervisor:read-only' && role==='plan';
        const grant=delegated && original ? {...original,agentId:request.agentId,model:'gpt-6-luna',reasoning:'low'}:original;
        const denied = (error: string): AgentRunResult => ({ ok: false, output: '', exitCode: null, error });
        if (run.modelGrants) {
          const worker = role !== 'plan' || request.dialogueNodeId || details.roleScope === 'engineering' || details.roleScope === 'review';
          if (!agent?.enabled || agent.availability === 'missing' || (worker
            ? !grant || grant.agentId !== request.agentId || grant.model !== request.model
            : request.agentId !== run.plannerAgentId || (!delegatedPlanner && request.model !== run.roleModels?.plan))) {
            return denied('调用不在本次运行的模型许可内，未启动客户端。');
          }
        }
        const configured = delegated || delegatedPlanner ? 'low' : grant ? grant.reasoning : request.agentId === configuredId ? run.roleReasoning?.[role] : undefined;
        // A second, freshly-created ACP catalog session cannot attest a resumed DSH or MiniMax session.
        // Dispatch only the frozen request; the transport must confirm both fields on that
        // exact session before sending any prompt. This is not a model-availability receipt.
        const sessionAttestation = liveDirectory && agent && ['dsh-acp', 'mcode'].includes(agent.id) && agent.transport === 'acp' &&
          Boolean(run.modelGrants && request.model);
        const localOpenCode = agent?.cliModelCatalog === 'opencode';
        let model: Awaited<ReturnType<ResolveReasoning>>;
        try {
          model = agent && !sessionAttestation ? await resolveReasoning(agent, request.model ?? agent.defaultModel,
            localOpenCode ? request.cwd : run.workspaceRoot, localOpenCode && Boolean(run.modelGrants && (grant || request.sessionId))) : undefined;
        } catch (error) {
          if (request.signal?.aborted || superseded()) return cancelled;
          return denied(error instanceof ProviderError ? error.message : '未能读取当前客户端的模型目录，未发送任务。');
        }
        request.signal?.throwIfAborted();
        if (superseded()) return cancelled;
        if (grant) {
          const mismatch = sessionAttestation
            ? grantError(agent, { ...grant, reasoning: undefined }, undefined, false)
            : grantError(agent, grant, model, liveDirectory);
          if (mismatch) return denied(mismatch);
        }
        // A named PM model is pinned too. In particular ACP must not replace its ID
        // with a same-name model from the current provider.
        if (run.modelGrants && request.model) request = { ...request, exactModel: true };
        // An unspecified grant means the client's own setting, never an implicit upgrade or retry.
        const depth = sessionAttestation && configured
          ? { receipt: { level: configured, label: configured, mode: 'fixed' as const, reason: '冻结档位；执行前由原生会话核验。' }, next: undefined }
          : chooseReasoning(run.modelGrants && !configured ? undefined : model, configured, details.role === 'dialogue' || details.role === 'check');
        if (run.modelGrants && configured && depth.receipt.level !== configured)
          return denied('无法确认指定的模型档位，已停止调用。');
        if (!request.model && model?.id) request = { ...request, model: model.id };
        let reasoning = depth.receipt;
        let started = 0;
        const notify = () => this.notify(run.id, details.roleScope);
        let lastNotice = 0;
        let sessionId = request.sessionId;
        let usedTool = false;
        let text = '';
        let final = '';
        const consume = (interval: AgentInterval, events: AgentEvent[]) => {
          for (const event of events) {
            const priorProgress = interval.progress;
            if (event.kind === 'session') interval.progress = '已建立会话，等待输出';
            if (event.kind === 'session' && event.sessionId) sessionId = event.sessionId;
            if (event.kind === 'tool') {
              usedTool = true;
              const name = safeToolName(event.toolName);
              interval.progress = name ? '正在调用 ' + name : '正在执行工具操作';
            }
            if (event.kind === 'error' && event.text?.trim()) interval.progress = event.text.trim().slice(0, 150);
            if (event.kind === 'text' && event.text?.trim()) {
              text = (text + event.text).slice(-4000);
              const output = event.text.trim().replace(/\s+/g, ' ');
              if (interval.role === 'plan' || interval.role === 'check' || interval.role === 'amend') {
                interval.progress = '正在返回任务与核对结果';
              } else if (/\p{L}/u.test(output)) {
                interval.progress = output.slice(-180);
              }
            }
            if (event.kind === 'result') {
              final = event.text ?? '';
              interval.progress = '已收到回复，正在校验输出';
            }
            if (interval.role === 'plan') {
              const label = publicTurnActivity(event, agent?.transport === 'http-model');
              interval.progress = label ?? priorProgress;
              if (label) interval.observedAt = new Date().toISOString();
            }
          }
          if (interval.progress && Date.now() - lastNotice >= 600) {
            lastNotice = Date.now();
            notify();
          }
        };
        const invoke = (input: AgentRunRequest) => {
          const admitted = async (transport: AgentRunner): Promise<AgentRunResult> => {
            if (input.signal?.aborted || superseded()) return cancelled;
            if (run.modelGrants) {
              const current = getAgent(input.agentId);
              if (!current?.enabled || current.availability === 'missing' || current.version !== agent?.version ||
                  current.transport !== agent?.transport || current.launch.bin !== agent?.launch.bin)
                return denied('排队期间客户端配置发生变化，请核对后重试。');
            }
            const interval: AgentInterval = {
              id: randomUUID(), runId: run.id, runTitle: run.title, agentId: request.agentId,
              model: input.model ?? agent?.defaultModel, reasoning,
              transportNodeId: input.nodeId, ...details, startedAt: new Date().toISOString(), status: 'running',
            };
            if (reasoning?.level) await this.persistReasoning?.(interval);
            if (input.signal?.aborted || superseded()) return cancelled;
            started = Date.now();
            interval.startedAt = new Date(started).toISOString();
            const parser = agent ? createParser(agent.launch.parser, details.role === 'plan') : undefined;
            const { onCallStart, ...transportInput } = input;
            let accepting = true;
            const expected=input.requireSameSession?input.sessionId:undefined;
            let attested=false,wrong=false,held='';
            const attest=(id:string)=>{if(!expected)return;if(id===expected)attested=true;else wrong=true;};
            const monitored: AgentRunRequest = { ...transportInput,
              ...(input.onNativeSession&&{onNativeSession:(id:string)=>{attest(id);if(!wrong)input.onNativeSession!(id);}}),onProcessStatus: phase => {
              if (!accepting) return;
              interval.progress = cliProcessStatusText[phase];
              interval.observedAt = new Date().toISOString();
              notify();
              input.onProcessStatus?.(phase);
            }};
            const ledger = this.tokenLedger;
            const actualNode = Object.hasOwn(run.nodes, input.nodeId);
            const row: UsageWithActivity = {
              id: interval.id, agentId: interval.agentId, title: interval.title,
              ...(onCallStart && (actualNode || interval.role === 'plan' || interval.role === 'check' || interval.role === 'amend') ? { outputBinding: 'admission-v1' as const } : {}),
              activityRole: interval.role, roleScope: interval.roleScope, reasoning: interval.reasoning,
              nodeId: actualNode ? input.nodeId : undefined,
              attempt: actualNode && (details.role === 'implement' || details.role === 'review')
                ? ledger?.attempt(run.id, input.nodeId) : undefined,
              requestedModel: interval.model, startedAt: interval.startedAt, status: 'pending',
            };
            const parts = new Map<string, AgentUsageReport>();
            let status: Exclude<AgentInterval['status'], 'running'> = 'failed';
            let incomplete = false;
            this.intervals.set(interval.id, interval);
            notify();
            // Observe a failed journal write immediately, but never let it race a live
            // transport for the slot. The final row is a complete replacement.
            const opening = ledger?.write(run.id, row).then(() => true, () => false);
            try {
              onCallStart?.(interval.id);
              let result = await transport.run({
                ...(agent ? withReasoning(agent, monitored, interval.reasoning?.level) : monitored),
                ...(actualNode && onCallStart && !input.dialogueNodeId &&
                  (details.role === 'implement' || details.role === 'review')
                  ? {instructionAttemptId: interval.id} : {}),
                onUsage: report => {
                  if (!accepting) return;
                  if (ledger && (parts.has(report.key) || parts.size < 10_000)) parts.set(report.key,report);
                  else if (ledger) incomplete = true;
                  input.onUsage?.(report);
                },
              }, (chunk) => {
                if (!accepting) return;
                const rows=parser?.push(chunk)??[];
                for(const e of rows)if(e.kind==='session'&&e.sessionId)attest(e.sessionId);
                if(wrong)return;
                if(expected&&!attested){if(held.length+chunk.length<=65_536)held+=chunk;else wrong=true;return;}
                onChunk(held+chunk);held='';
                consume(interval,rows);
              });
              const rest=parser?.finish()??[];
              for(const e of rest)if(e.kind==='session'&&e.sessionId)attest(e.sessionId);
              if(expected && !result.cancelled && (wrong || (result.ok && !attested)))
                result={ok:false,exitCode:result.exitCode,output:'',error:'没有收到与原 CLI 会话一致的回执，已拒绝本轮结果；不会另开对话。'};
              else if(!wrong&&(!expected||attested)){if(held)onChunk(held);consume(interval,rest);}
              status = result.cancelled ? 'interrupted' : result.ok ? 'completed' : 'failed';
              if (result.timedOut || result.diagnostic?.timeoutSource === 'provider') {
                interval.progress = result.diagnostic?.timeoutSource === 'provider' ? '模型服务或网关提前超时' :
                  result.diagnostic?.timeoutSource === 'first-response' ? '等待首次公开回复超时' :
                    result.diagnostic?.timeoutSource === 'inactivity' ? '等待公开进展超时' : '调用已达到本机时限';
              }
              return result;
            } finally {
              accepting = false;
              interval.status = status;
              interval.finishedAt = new Date().toISOString();
              this.prune();
              try {
                if (ledger) {
                  if (!await opening) interval.progress ??= '未能写入调用开始回执';
                  const seen = [...parts.values()];
                  const tokens = incomplete ? {} : collectTokens(seen.map(report => cleanTokens(report.tokens)));
                  const models = new Set(seen.map(report => report.model).filter(Boolean));
                  await ledger.write(run.id,{
                    ...row, status, finishedAt: interval.finishedAt, source: seen[0]?.source,
                    ...(models.size === 1 ? { reportedModel: [...models][0] } : {}),
                    ...(Object.keys(tokens).length ? {tokens} : {}),
                  });
                }
              } finally { notify(); }
            }
          };
          return runner instanceof ModelPool ? runner.withSlot(input, admitted) : admitted(runner);
        };
        const prompt = request.prompt;
        const upgrade = agent?.capabilities.resume && prompt && details.role !== 'check' ? depth.next : undefined;
        const offered = upgrade && prompt ? offerReasoning(prompt, upgrade) : undefined;
        let result = await invoke(offered ? {
          ...request, stdin: request.stdin !== undefined ? offered : undefined,
          argv: request.argv.map((argument) => argument === prompt ? offered : argument),
        } : request);
        const ask = upgrade && result.ok && reasoningRequest([final, text, result.output]);
        if (ask && upgrade && agent && prompt) {
          if (superseded()) return cancelled;
          const timeoutMs = request.timeoutMs - (Date.now() - started);
          if (usedTool || !sessionId || timeoutMs < 1000 || request.signal?.aborted) {
            result = { ...result, ok: false, error: '收到升档申请，当前调用无法继续。' };
          } else {
            reasoning = raiseReasoning(depth.receipt, upgrade, ask.reason);
            const resumed = prompt + '\n本次升档申请已通过。请完成原任务并按要求返回结果。';
            const argv = buildAgentArgv(agent, {
              prompt: resumed, model: request.model, workdir: request.cwd, policy: request.policy, session: sessionId, resume: true,
            });
            text = '';
            final = '';
            result = await invoke({ ...request, argv, sessionId, requireSameSession: true, timeoutMs, prompt: resumed, stdin: agent.launch.stdin ? resumed : undefined });
            if (result.ok && reasoningRequest([final, text, result.output])) {
              result = { ...result, ok: false, error: '本次调用已提升一次思考深度，请核对任务条件。' };
            }
          }
        }
        return result;
      },
    };
  }

  /** Real calls are journaled by admission ID. Node lifecycle includes queueing,
   * delivery and recovery and must not be used to infer a transport outcome. */
  restore(run: RunFacts, events: readonly OrchestratorEvent[]): void {
    if (run.id === 'run-collab-core' && !run.workspaceRoot) return;
    this.forget(run.id);
    for (const entry of this.projectHistory(run, events, !this.tokenLedger, true).sort(byEnd).slice(-historyLimit)) this.intervals.set(entry.id, entry);
    this.prune();
  }

  /** Fill gaps left by the global cap without retaining a timeline per run.
   * Live intervals take precedence over their still-pending ledger records. */
  entriesForRun(run: RunFacts, events: readonly OrchestratorEvent[], rows: readonly Pick<AgentUsageRow, "id">[]): AgentInterval[] {
    const current = this.entries.filter(entry => entry.runId === run.id);
    if (!rows.length || (run.id === 'run-collab-core' && !run.workspaceRoot)) return current;
    const running = current.filter(entry => entry.status === 'running');
    if (current.length - running.length >= historyLimit) return current;
    const present = new Set(current.map(entry => entry.id));
    if (rows.every(row => present.has(row.id))) return current;
    const combined = new Map(this.projectHistory(run, events, false).map(entry => [entry.id, entry]));
    for (const entry of current) combined.set(entry.id, entry);
    const ended = [...combined.values()].filter(entry => entry.status !== 'running')
      .sort(byEnd).slice(-historyLimit);
    return [...ended, ...running];
  }

  private projectHistory(run: RunFacts, events: readonly OrchestratorEvent[], inferLegacy = !this.tokenLedger, indexFailures = false): AgentInterval[] {
    // A queued output can arrive before its receipt or after a reset. Index only
    // the small metadata we display, never output text or an entire event per chunk.
    const bound = new Map<string, Pick<AgentInterval, 'reasoning' | 'model'>>();
    const diagnostics = new Map<string, string>();
    const key = (id: string, nodeId: string | undefined, agentId: string) => JSON.stringify([id, nodeId, agentId]);
    for (const event of events) {
      if (event.type !== 'agent.output' || event.runId !== run.id || !event.callId) continue;
      if (event.reasoning) bound.set(key(event.callId, event.nodeId, event.agentId), { reasoning: event.reasoning, model: event.model });
      if (event.nodeId === undefined && event.kind === 'error' && event.chunk)
        diagnostics.set(key(event.callId, undefined, event.agentId), event.chunk.slice(0, 150));
    }
    const currentDispatch = new Set<string>();
    const calls = new Map<string, AgentInterval>();
    const open = new Map<string, AgentInterval>();
    const matched = new Map<AgentInterval, AgentInterval>();
    const strict = new Set<string>();
    const reconstructed: AgentInterval[] = [];
    function finish(key: string, at: string, status: AgentInterval['status']) {
      const current = open.get(key);
      if (!current) return;
      open.delete(key);
      if (inferLegacy && !matched.has(current)) reconstructed.push({ ...current, finishedAt: at, status });
      matched.delete(current);
    }
    function start(key: string, at: string, agentId: string, nodeId?: string) {
      finish(key, at, 'interrupted');
      const details = describe(run, nodeId);
      const pinned = nodeId && run.nodes[nodeId] ? grantedModel(run.modelGrants, run.nodes[nodeId]!) : undefined;
      const model = pinned?.model ?? (details.role === 'check' || details.role === 'review'
        ? (run.reviewAgentId === agentId ? run.roleModels?.review : undefined)
        : details.role === 'implement'
          ? (run.implementAgentId === agentId ? run.roleModels?.implement : undefined)
          : run.roleModels?.plan);
      open.set(key, {
        id: randomUUID(), runId: run.id, runTitle: run.title, agentId,
        ...details, model, startedAt: at, status: 'running',
      });
    }
    for (const event of events) {
      if (event.runId !== run.id) continue;
      switch (event.type) {
        case 'agent.output': {
          // Identified outputs must never fall back to the currently open call.
          // A closed node is not a planning/checking channel, even for the same agent.
          if (event.callId !== undefined) break;
          const interval = open.get(event.nodeId ?? '');
          if (interval?.agentId === event.agentId) {
            if (event.reasoning) {
              interval.reasoning = event.reasoning;
              interval.model = event.model ?? interval.model;
            }
            if (interval.role === 'check' && event.kind === 'error' && event.chunk) {
              interval.progress = event.chunk.slice(0, 150);
              const call = matched.get(interval);
              if (call && !strict.has(call.id)) call.progress = interval.progress;
            }
          }
          break;
        }
        case 'agent.usage': {
          const record: UsageWithActivity = event.record;
          if (!record?.id || !record.startedAt) break;
          const prior = calls.get(record.id);
          if (prior && record.status === 'pending') break;
          if (record.nodeId && currentDispatch.has(record.nodeId)) this.recordOutcome(run,record);
          const details = describe(run, record.nodeId);
          const role = record.activityRole ?? (record.nodeId ? details.role
            : record.title === '任务草案交叉核对' ? 'check'
            : record.title === '调整任务图' ? 'amend'
            : record.title?.endsWith('对话') ? 'dialogue' : 'plan');
          const context = open.get(record.nodeId ?? '');
          const matches = context?.agentId === record.agentId && context.role === role;
          const identified = record.outputBinding === 'admission-v1';
          if (identified) strict.add(record.id);
          const identity = key(record.id, record.nodeId, record.agentId);
          const metadata = identified
            ? bound.get(identity)
            : matches ? context : undefined;
          const entry: AgentInterval = {
            ...details, role, roleScope: record.roleScope, title: record.title, id: record.id,
            description: matches ? context.description : record.nodeId ? details.description : record.title,
            runId: run.id, runTitle: run.title, agentId: record.agentId,
            reasoning: record.reasoning ?? metadata?.reasoning,
            model: record.requestedModel ?? record.reportedModel ?? metadata?.model,
            startedAt: record.startedAt, finishedAt: record.finishedAt,
            status: record.status === 'pending' ? 'interrupted' : record.status,
            progress: record.status === 'pending' ? '缺少调用结束回执' :
              identified ? (role === 'check' ? diagnostics.get(identity) : undefined) : matches ? context.progress : undefined,
          };
          calls.set(record.id, entry);
          // Keep any later diagnostic output linked to this check, never to the next attempt.
          if (matches) matched.set(context, entry);
          break;
        }
        case 'plan.started': start('', event.at, event.agentId); break;
        case 'plan.checking':
          finish('', event.at, 'completed');
          start('', event.at, event.agentId, 'check-restored');
          break;
        case 'plan.drafted':
        case 'run.frozen': {
          const entry = open.get('');
          finish('', entry?.finishedAt ?? event.at,
            entry?.role === 'check' && entry.status !== 'running' ? entry.status : 'completed');
          break;
        }
        case 'plan.failed': finish('', event.at, 'failed'); break;
        case 'run.paused': finish('', event.at, 'interrupted'); break;
        case 'node.started': {
          // The reducer retains the journal dispatch by reference. Only index the current attempt on boot.
          if (indexFailures && event.dispatch && event.dispatch === run.nodes[event.nodeId]?.dispatch) currentDispatch.add(event.nodeId);
          if (event.restoring) break;
          const node = run.nodes[event.nodeId];
          if (node?.agentId && (node.type === 'implement' || node.type === 'review')) {
            start(event.nodeId, event.at, node.agentId, event.nodeId);
          }
          break;
        }
        case 'node.completed': finish(event.nodeId, event.at, 'completed'); break;
        case 'node.failed':
          currentDispatch.delete(event.nodeId);
          finish(event.nodeId, event.at, 'failed'); break;
        case 'node.interrupted':
        case 'node.reset': finish(event.nodeId, event.at, 'interrupted'); break;
        case 'review.verdict':
          finish(event.nodeId, event.at, 'completed');
          break;
      }
    }
    // Only simulator/legacy traces without a ledger may use inferred intervals.
    return [...reconstructed, ...calls.values()];
  }

  private prune() {
    const ended = this.entries.filter((entry) => entry.status !== 'running').sort(byEnd);
    for (const entry of ended.slice(0, Math.max(0, ended.length - historyLimit))) {
      this.intervals.delete(entry.id);
    }
  }
}
