import { randomUUID } from 'node:crypto';
import { cliProcessStatusText, buildAgentArgv, createParser, type AgentEvent, type AgentProfile, type AgentRunRequest, type AgentRunner, type AgentUsageReport, type AgentUsageRow, type OrchestratorEvent, type RunFacts, type RunRole } from '@orchestrator/core';
import { cleanTokens, collectTokens } from './token-usage.js';
import { chooseReasoning, offerReasoning, raiseReasoning, reasoningRequest, withReasoning, type ReasoningReceipt, type ResolveReasoning } from './reasoning.js';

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
  title: string;
  description: string;
  startedAt: string;
  finishedAt?: string;
  status: 'running' | 'completed' | 'failed' | 'interrupted';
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
  if (run.frozenAt && nodeId) {
    return { role: 'amend', title: '调整任务图', description: '根据补充要求更新尚未开始的任务' };
  }
  return { role: 'plan', title: 'PM 任务分解', description: '读取规格并生成任务、执行角色和依赖' };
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

  get entries(): AgentInterval[] {
    return [...this.intervals.values()];
  }

  forget(runId: string): void {
    for (const [key, entry] of this.intervals) {
      if (entry.runId === runId) this.intervals.delete(key);
    }
  }

  observe(runner: AgentRunner, getAgent: (id: string) => AgentProfile | undefined, resolveReasoning: ResolveReasoning): AgentRunner {
    return {
      cancel: runner.cancel?.bind(runner),
      run: async (request, onChunk) => {
        const run = this.getRun(request.runId);
        if (!run) return runner.run(request, onChunk);
        const agent = getAgent(request.agentId);
        const details = describe(run, request.nodeId);
        const role = details.role === 'implement' ? 'implement' : ['review', 'check'].includes(details.role) ? 'review' : 'plan';
        const configuredId = role === 'implement' ? run.implementAgentId : role === 'review' ? run.reviewAgentId : run.plannerAgentId;
        const configured = request.agentId === configuredId ? run.roleReasoning?.[role] : undefined;
        const model = agent && await resolveReasoning(agent, request.model ?? agent.defaultModel, run.workspaceRoot);
        request.signal?.throwIfAborted();
        const depth = chooseReasoning(model, configured, details.role === 'dialogue' || details.role === 'check');
        if (!request.model && model?.id) request = { ...request, model: model.id };
        const interval: AgentInterval = {
          id: randomUUID(), runId: run.id, runTitle: run.title, agentId: request.agentId,
          model: request.model ?? agent?.defaultModel, reasoning: depth.receipt,
          transportNodeId: request.nodeId, ...details, startedAt: new Date().toISOString(), status: 'running',
        };
        this.intervals.set(interval.id, interval);
        const notify = () => this.notify(run.id, interval.roleScope);
        notify();
        let lastNotice = 0;
        try {
          if (interval.reasoning?.level) await this.persistReasoning?.(interval);
          let sessionId = request.sessionId;
          let usedTool = false;
          let text = '';
          let final = '';
          const consume = (events: AgentEvent[]) => {
            for (const event of events) {
              if (event.kind === 'session') interval.progress = '已建立会话，等待输出';
              if (event.kind === 'session' && event.sessionId) sessionId = event.sessionId;
              if (event.kind === 'tool') {
                usedTool = true;
                const name = event.toolName ?? '';
                interval.progress = /^[\p{L}\p{N}_./:-]{1,40}$/u.test(name) ? '正在调用 ' + name : '正在执行工具操作';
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
            }
            if (interval.progress && Date.now() - lastNotice >= 600) {
              lastNotice = Date.now();
              notify();
            }
          };
          const invoke = async (input: AgentRunRequest) => {
            const parser = agent ? createParser(agent.launch.parser) : undefined;
            const monitored: AgentRunRequest = { ...input, onProcessStatus: phase => {
              interval.progress = cliProcessStatusText[phase];
              notify();
              input.onProcessStatus?.(phase);
            }};
            const ledger = this.tokenLedger;
            const actualNode = Object.hasOwn(run.nodes, input.nodeId);
            const row: AgentUsageRow = {
              id: randomUUID(), agentId: interval.agentId, title: interval.title,
              nodeId: actualNode ? input.nodeId : undefined,
              attempt: actualNode && (details.role === 'implement' || details.role === 'review')
                ? ledger?.attempt(run.id, input.nodeId) : undefined,
              requestedModel: interval.model, startedAt: new Date().toISOString(), status: 'pending',
            };
            const parts = new Map<string, AgentUsageReport>();
            let status: AgentUsageRow['status'] = 'failed';
            let incomplete = false;
            await ledger?.write(run.id,row);
            try {
              const result = await runner.run({
                ...(agent ? withReasoning(agent, monitored, interval.reasoning?.level) : monitored),
                onUsage: report => {
                  if (ledger && (parts.has(report.key) || parts.size < 10_000)) parts.set(report.key,report);
                  else if (ledger) incomplete = true;
                  input.onUsage?.(report);
                },
              }, (chunk) => {
                onChunk(chunk);
                if (parser) consume(parser.push(chunk));
              });
              if (parser) consume(parser.finish());
              status = result.cancelled ? 'interrupted' : result.ok ? 'completed' : 'failed';
              return result;
            } finally {
              if (ledger) {
                const seen = [...parts.values()];
                const tokens = incomplete ? {} : collectTokens(seen.map(report => cleanTokens(report.tokens)));
                const models = new Set(seen.map(report => report.model).filter(Boolean));
                await ledger.write(run.id,{
                  ...row, status, finishedAt: new Date().toISOString(), source: seen[0]?.source,
                  ...(models.size === 1 ? { reportedModel: [...models][0] } : {}),
                  ...(Object.keys(tokens).length ? {tokens} : {}),
                });
              }
            }
          };
          const started = Date.now();
          const prompt = request.prompt;
          const upgrade = agent?.capabilities.resume && prompt && details.role !== 'check' ? depth.next : undefined;
          const offered = upgrade && prompt ? offerReasoning(prompt, upgrade) : undefined;
          let result = await invoke(offered ? {
            ...request, stdin: request.stdin !== undefined ? offered : undefined,
            argv: request.argv.map((argument) => argument === prompt ? offered : argument),
          } : request);
          const ask = upgrade && result.ok && reasoningRequest([final, text, result.output]);
          if (ask && upgrade && agent && prompt) {
            const timeoutMs = request.timeoutMs - (Date.now() - started);
            if (usedTool || !sessionId || timeoutMs < 1000 || request.signal?.aborted) {
              result = { ...result, ok: false, error: '收到升档申请，当前调用无法继续。' };
            } else {
              interval.reasoning = raiseReasoning(depth.receipt, upgrade, ask.reason);
              interval.progress = '已按申请提升思考深度';
              notify();
              await this.persistReasoning?.(interval);
              const resumed = prompt + '\n本次升档申请已通过。请完成原任务并按要求返回结果。';
              const argv = buildAgentArgv(agent, {
                prompt: resumed, model: request.model, workdir: request.cwd, policy: request.policy, session: sessionId, resume: true,
              });
              text = '';
              final = '';
              result = await invoke({ ...request, argv, sessionId, timeoutMs, prompt: resumed, stdin: agent.launch.stdin ? resumed : undefined });
              if (result.ok && reasoningRequest([final, text, result.output])) {
                result = { ...result, ok: false, error: '本次调用已提升一次思考深度，请核对任务条件。' };
              }
            }
          }
          interval.status = result.cancelled ? 'interrupted' : result.ok ? 'completed' : 'failed';
          if (result.timedOut) {
            interval.progress = result.diagnostic?.timeoutSource === 'inactivity'
              ? '等待公开进展超时' : '调用已达到时限';
          }
          return result;
        } catch (error) {
          interval.status = 'failed';
          throw error;
        } finally {
          interval.finishedAt = new Date().toISOString();
          this.prune();
          notify();
        }
      },
    };
  }

  /** Restore completed planning and node intervals from old and new journals. */
  restore(run: RunFacts, events: readonly OrchestratorEvent[]): void {
    if (run.id === 'run-collab-core' && !run.workspaceRoot) return;
    const open = new Map<string, AgentInterval>();
    const reconstructed: AgentInterval[] = [];
    function finish(key: string, at: string, status: AgentInterval['status']) {
      const current = open.get(key);
      if (!current) return;
      open.delete(key);
      reconstructed.push({ ...current, finishedAt: at, status });
    }
    function start(key: string, at: string, agentId: string, nodeId?: string) {
      finish(key, at, 'interrupted');
      const details = describe(run, nodeId);
      const model = details.role === 'check' || details.role === 'review'
        ? (run.reviewAgentId === agentId ? run.roleModels?.review : undefined)
        : details.role === 'implement'
          ? (run.implementAgentId === agentId ? run.roleModels?.implement : undefined)
          : run.roleModels?.plan;
      open.set(key, {
        id: randomUUID(), runId: run.id, runTitle: run.title, agentId,
        ...details, model, startedAt: at, status: 'running',
      });
    }
    for (const event of events) {
      switch (event.type) {
        case 'agent.output': {
          const interval = (event.nodeId ? open.get(event.nodeId) : undefined) ?? open.get('');
          if (interval?.agentId === event.agentId) {
            if (event.reasoning) {
              interval.reasoning = event.reasoning;
              interval.model = event.model ?? interval.model;
            }
            if (interval.role === 'check' && event.kind === 'error' && event.chunk) {
              interval.progress = event.chunk.slice(0, 150);
            }
          }
          break;
        }
        case 'agent.usage': {
          const entry = open.get('');
          const record = event.record;
          // Draft publication says nothing about whether the independent call returned.
          // Use the matching finished call from the journal (including old timeouts).
          if (entry?.role === 'check' && record.agentId === entry.agentId && record.title === entry.title &&
              Date.parse(record.startedAt) >= Date.parse(entry.startedAt) &&
              record.finishedAt && record.status !== 'pending') {
            entry.status = record.status;
            entry.finishedAt = record.finishedAt;
          }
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
          const node = run.nodes[event.nodeId];
          if (node?.agentId && (node.type === 'implement' || node.type === 'review')) {
            start(event.nodeId, event.at, node.agentId, event.nodeId);
          }
          break;
        }
        case 'node.completed': finish(event.nodeId, event.at, 'completed'); break;
        case 'node.failed': finish(event.nodeId, event.at, 'failed'); break;
        case 'node.interrupted':
        case 'node.reset': finish(event.nodeId, event.at, 'interrupted'); break;
        case 'review.verdict':
          finish(event.nodeId, event.at, 'completed');
          break;
      }
    }
    for (const entry of reconstructed.slice(-300)) this.intervals.set(entry.id, entry);
    this.prune();
  }

  private prune() {
    const ended = this.entries.filter((entry) => entry.finishedAt).sort(
      (a, b) => a.finishedAt!.localeCompare(b.finishedAt!),
    );
    for (const entry of ended.slice(0, Math.max(0, ended.length - 300))) {
      this.intervals.delete(entry.id);
    }
  }
}
