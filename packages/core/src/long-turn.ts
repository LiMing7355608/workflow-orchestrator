import { DEFAULT_AGENT_PROFILES, type AgentProfile } from './agents.js';

/** Long deliberation is a bounded request, not the worker "idle" mode. Only a
 * built-in, unmodified launch profile or a provider with an unset deadline opts in.
 * Unknown profiles and explicit limits keep their configured deadline. */
export function longTurnLimitMs(agent: AgentProfile): number {
  if (agent.longTurnTimeoutMs !== undefined) return Math.min(agent.longTurnTimeoutMs, 900_000);
  if (usesDefaultCliLimit(agent)) return 900_000;
  return agent.timeoutMs;
}

function usesDefaultCliLimit(agent: AgentProfile): boolean {
  const builtin = DEFAULT_AGENT_PROFILES.find(item => item.id === agent.id);
  return !!builtin && agent.transport !== 'http-model' && builtin.transport === agent.transport &&
    builtin.timeoutMs === agent.timeoutMs && builtin.launch.bin === agent.launch.bin &&
    builtin.launch.parser === agent.launch.parser;
}

/** Runtime artifact reviews can include full-package verification. Unlike implementation idle mode,
 * a review always has a finite total budget. An explicit short client/endpoint budget wins. */
export function executionReviewBudget(agent: AgentProfile) {
  const max = 20 * 60_000;
  const configured = agent.longTurnTimeoutMs ?? (usesDefaultCliLimit(agent) ? max : agent.timeoutMs);
  const timeoutMs = Number.isFinite(configured) && configured > 0 ? Math.min(max, configured) : 1;
  const structured = (!agent.transport || agent.transport === 'cli') &&
    ['opencode-stream','headless-stream','claude-stream'].includes(agent.launch.streamAdapter ?? '');
  return {
    timeoutMs,
    ...(structured && {progressDeadline: {
      firstResponseMs: Math.min(timeoutMs,8 * 60_000),
      inactivityMs: Math.min(timeoutMs,5 * 60_000),
    }}),
  };
}
