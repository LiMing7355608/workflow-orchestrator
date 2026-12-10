import type { AgentProfile, NodeFacts } from '@orchestrator/core';

export function isDialogueAgent(agent: AgentProfile | undefined): agent is AgentProfile {
  return !!agent?.enabled && agent.availability !== 'missing';
}

type ExecutionSessionFacts = Pick<NodeFacts, 'type' | 'nativeSessionId' | 'nativeSessionAgentId'>;
export function executionSessionResume(
  agent: AgentProfile | undefined,
  node: ExecutionSessionFacts | undefined,
): 'none' | 'attempt' | 'handshake' {
  if ((node?.type !== 'implement' && node?.type !== 'review') ||
      !isDialogueAgent(agent) || !agent.capabilities.resume || agent.session.derive !== 'hooked' ||
      !node.nativeSessionId || node.nativeSessionAgentId !== agent.id) return 'none';

  // ACP negotiates resume with the connected client on each run. A recorded id
  // is necessary but not evidence that the current installation will resume.
  if (agent.transport === 'acp') return 'handshake';
  if (agent.transport === 'codex-app-server' || agent.transport === 'claude-sdk' || agent.transport === 'dsh-sdk' ||
      agent.session.resumeArgs.some(arg => arg.includes('{session}'))) return 'attempt';
  return 'none';
}

/**
 * These flags describe this surface, not everything a vendor may support.
 * Dialogue opens a separate Q&A turn with bounded app history in a scratch workspace.
 * Stop aborts that turn only. Next-execution notes are not in-flight steering.
 */
export function sessionControls(options: {
  agent?: AgentProfile;
  active?: { id: string; controller: AbortController; agentId?: string };
  pending: boolean;
  surface: 'node' | 'role';
  simulated?: boolean;
  node?: ExecutionSessionFacts;
}) {
  const { agent, active, node, pending, surface } = options;
  const isWorkNode = node?.type === 'implement' || node?.type === 'review';
  const available = isDialogueAgent(agent);
  const adapterStreams = !options.simulated && available && agent.capabilities.streaming;
  const executionResume = options.simulated ? 'none' : executionSessionResume(agent, node);
  const canStop = !!active && !!active.agentId && active.agentId === agent?.id && !active.controller.signal.aborted;
  return {
    mode: available ? 'dialogue' : surface === 'node' ? 'notes-only' : 'unavailable',
    // Only role chat relays incremental activity today, not answer token deltas.
    progress: surface === 'role' && adapterStreams ? 'activity' : 'none',
    replyDelivery: 'final',
    executionStream: Boolean(isWorkNode && adapterStreams),
    executionResume,
    nextExecutionNote: isWorkNode,
    canStop,
    stopTurnId: canStop ? active.id : undefined,
    stopping: pending && !!active?.controller.signal.aborted,
    canSteer: false,
  } as const;
}
