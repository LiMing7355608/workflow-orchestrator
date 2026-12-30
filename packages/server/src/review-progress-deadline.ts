import { longTurnLimitMs, type AgentProfile, type AgentRunRequest } from '@orchestrator/core';

export const REVIEW_MAX_MS = 1_200_000;
/** Use the installed client's existing bounded long-turn contract (900 s for
 * built-in profiles, explicit limits honored). Only plan review may use up to 20 min. */
export function planReviewHardLimitMs(agent: AgentProfile): number {
  const configured = agent.longTurnTimeoutMs ?? longTurnLimitMs(agent);
  return Math.min(configured, REVIEW_MAX_MS);
}

export type ProgressTimeout = 'overall' | 'first-response' | 'inactivity';

/** Validate the host's optional structured review policy without widening its configured hard limit. */
export function structuredProgressPolicy(request: Pick<AgentRunRequest, 'timeoutMs' | 'progressDeadline'>) {
  const policy = request.progressDeadline;
  if (!policy || !Number.isFinite(request.timeoutMs) || request.timeoutMs <= 0 ||
      !Number.isFinite(policy.firstResponseMs) || policy.firstResponseMs <= 0 ||
      !Number.isFinite(policy.inactivityMs) || policy.inactivityMs <= 0) return undefined;
  return {
    hardLimitMs: request.timeoutMs,
    firstResponseMs: Math.min(request.timeoutMs, policy.firstResponseMs),
    inactivityMs: Math.min(request.timeoutMs, policy.inactivityMs),
  };
}

/** Timers are transport-lifecycle scoped. Only verified NEW public progress may invoke observe.
 * The hard limit is anchored once at invocation, and is never refreshed. */
export function startStructuredProgressDeadline(policy: NonNullable<ReturnType<typeof structuredProgressPolicy>>,
  expire: (source: ProgressTimeout, limitMs: number) => void) {
  let closed = false;
  let phase: ReturnType<typeof setTimeout>;
  let hard: ReturnType<typeof setTimeout>;
  function close() {
    closed = true;
    clearTimeout(hard);
    clearTimeout(phase);
  }
  function finish(source: ProgressTimeout, limitMs: number) {
    if (closed) return;
    close();
    expire(source, limitMs);
  }
  hard = setTimeout(() => finish('overall', policy.hardLimitMs), policy.hardLimitMs);
  phase = setTimeout(() => finish('first-response', policy.firstResponseMs), policy.firstResponseMs);
  return {
    observe() {
      if (closed) return;
      clearTimeout(phase);
      phase = setTimeout(() => finish('inactivity', policy.inactivityMs), policy.inactivityMs);
    },
    close,
  };
}
