import type { AgentRunner, AgentRunRequest, AgentRunResult, AgentCancelRequest } from '@orchestrator/core';
import { z } from 'zod';

export const poolLimits = z.object({
  total: z.number().int().min(1).max(64),
  perModel: z.number().int().min(1).max(64),
}).strict().refine(v => v.perModel <= v.total);
type Limits = z.infer<typeof poolLimits>;
type Ticket = {
  request: AgentRunRequest;
  key: string;
  model: string;
  queuedAt: string;
  start(): void;
  drop(): void;
};

/** Process-wide admission at the transport boundary. Keep the run scheduler independent. */
export class ModelPool implements AgentRunner {
  private readonly waiting = new Map<string, Ticket[]>();
  private readonly running = new Set<Ticket>();
  private lastRun?: string;
  private draining = false;
  constructor(private readonly transport: AgentRunner, private limits: Limits,
    private readonly defaultModel: (id: string) => string | undefined,
    private readonly notify: (id: string) => void) {}

  configure(limits: Limits) {
    this.limits = poolLimits.parse(limits);
    this.drain();
  }

  snapshot(runId?: string) {
    const queue = [...this.waiting.values()].flat();
    return { ...this.limits, busy: this.running.size, queued: queue.length,
      waiting: queue.filter(t => !runId || t.request.runId === runId).map(t => ({
        runId: t.request.runId, nodeId: t.request.nodeId, agentId: t.request.agentId,
        model: t.model, queuedAt: t.queuedAt,
        reason: this.busy(t.key) ? 'model' as const : 'total' as const,
      })) };
  }

  private busy(key: string) {
    let used = 0;
    for (const active of this.running) if (active.key === key) used++;
    return used >= this.limits.perModel;
  }

  private drain() {
    if (this.draining) return;
    this.draining = true;
    try {
      while (this.running.size < this.limits.total && this.waiting.size) {
        const runs = [...this.waiting.keys()];
        if (runs[0] === this.lastRun && runs.length > 1) runs.push(runs.shift()!);
        let next: Ticket | undefined;
        for (const id of runs) {
          const queue = this.waiting.get(id)!;
          const index = queue.findIndex(t => !this.busy(t.key));
          if (index < 0) continue;
          next = queue.splice(index, 1)[0]!;
          this.waiting.delete(id);
          if (queue.length) this.waiting.set(id, queue);
          this.lastRun = id;
          break;
        }
        if (!next) break;
        this.running.add(next);
        next.start();
      }
    } finally { this.draining = false; }
  }

  run(request: AgentRunRequest, chunk: (value: string) => void): Promise<AgentRunResult> {
    return this.withSlot(request, transport => transport.run(request, chunk));
  }

  /** An observer below admission must never run for a dropped queue ticket. */
  withSlot(request: AgentRunRequest, dispatch: (transport: AgentRunner) => Promise<AgentRunResult>): Promise<AgentRunResult> {
    const { signal, runId, agentId } = request;
    const model = request.model || this.defaultModel(agentId) || '';
    return new Promise((resolve, reject) => {
      const ticket: Ticket = {
        request, model, key: JSON.stringify([agentId,model]), queuedAt: new Date().toISOString(),
        drop: () => {
          if (this.running.has(ticket)) return;
          signal?.removeEventListener('abort', ticket.drop);
          const queue = this.waiting.get(runId);
          const index = queue?.indexOf(ticket) ?? -1;
          if (queue && index >= 0) {
            queue.splice(index, 1);
            if (!queue.length) this.waiting.delete(runId);
          }
          resolve({ok:false, output:'', exitCode:null, cancelled:true, error:'等待模型名额时已取消。'});
          this.notify(runId);
        },
        start: () => {
          signal?.removeEventListener('abort', ticket.drop);
          const invoke = async () => {
            try { return await dispatch(this.transport); }
            finally {
              this.running.delete(ticket);
              this.drain();
              this.notify(runId);
            }
          };
          void invoke().then(resolve, reject);
          this.notify(runId);
        },
      };
      if (signal?.aborted) return ticket.drop();
      signal?.addEventListener('abort', ticket.drop, {once:true});
      const queue = this.waiting.get(runId) ?? [];
      queue.push(ticket);
      this.waiting.set(runId, queue);
      this.drain();
      if (queue.includes(ticket)) this.notify(runId);
    });
  }

  async cancel(request: AgentCancelRequest) {
    for (const t of [...(this.waiting.get(request.runId) ?? [])]) {
      if (!request.nodeId || request.nodeId === t.request.nodeId) t.drop();
    }
    // A queued request never launched a child process.
    return await this.transport.cancel?.(request) ?? 0;
  }
}
