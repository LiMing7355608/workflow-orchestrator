import { DEFAULT_AGENT_PROFILES, type AgentProfile } from './agents.js';

/** Long deliberation is a bounded request, not the worker "idle" mode. Only a
 * built-in, unmodified launch profile or a provider with an unset deadline opts in.
 * Unknown profiles and explicit limits keep their configured deadline. */
export function longTurnLimitMs(agent: AgentProfile): number {
  if (agent.longTurnTimeoutMs !== undefined) return Math.min(agent.longTurnTimeoutMs, 900_000);
  const builtIn = DEFAULT_AGENT_PROFILES.find(item => item.id === agent.id);
  if (builtIn && agent.transport !== 'http-model' && builtIn.transport === agent.transport &&
      builtIn.timeoutMs === agent.timeoutMs && builtIn.launch.bin === agent.launch.bin &&
      builtIn.launch.parser === agent.launch.parser) return 900_000;
  return agent.timeoutMs;
}
