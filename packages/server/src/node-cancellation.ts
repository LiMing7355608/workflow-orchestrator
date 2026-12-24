import type { AgentRunner } from '@orchestrator/core';

/** Install before model discovery so cancellation also reaches queued and signal-only adapters. */
export function withNodeCancellation(inner: AgentRunner): AgentRunner {
  const pending = new Map<AbortController, { runId: string; nodeId: string }>();
  return {
    async run(request, onChunk) {
      const controller = new AbortController();
      pending.set(controller, { runId: request.runId, nodeId: request.nodeId });
      const signal = request.signal ? AbortSignal.any([request.signal, controller.signal]) : controller.signal;
      try {
        return await inner.run({ ...request, signal }, onChunk);
      } catch (error) {
        if (!signal.aborted) throw error;
        return { ok: false, output: '', exitCode: null, cancelled: true };
      } finally {
        pending.delete(controller);
      }
    },
    async cancel(target) {
      // Capture the transport's confirmation before abort listeners dispose its slot.
      let result: Promise<number> | undefined;
      try {
        result = inner.cancel?.(target);
      } finally {
        for (const [controller, key] of pending) {
          if (key.runId === target.runId && (!target.nodeId || target.nodeId === key.nodeId)) controller.abort();
        }
      }
      return result ?? 0;
    },
  };
}
