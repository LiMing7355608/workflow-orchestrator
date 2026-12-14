import { reviveLegacyAgentText, type OrchestratorEvent } from '@orchestrator/core';

type Output = Extract<OrchestratorEvent, { type: 'agent.output' }>;

// Only the display projection changes. The journal and executor still use the
// original immutable fact. Both GET and SSE must identify the same object.
export function createPublicRunProjection() {
  const cache = new WeakMap<Output, Output | null>();

  function project(event: OrchestratorEvent): OrchestratorEvent | null {
    if (event.type !== 'agent.output') return event;
    const cached = cache.get(event);
    if (cached !== undefined) return cached;
    const visible = projectOutput(event);
    cache.set(event, visible);
    return visible;
  }

  function history(events: readonly OrchestratorEvent[]) {
    const rows: OrchestratorEvent[] = [];
    for (const event of events) {
      const visible = project(event);
      if (visible) rows.push(visible);
    }
    return rows;
  }

  return { project, history };
}

function projectOutput(event: Output): Output | null {
  if (event.kind === 'thinking' || event.kind === 'session') return null;
  if (event.kind === 'tool') {
    // Older transports stored arbitrary arguments in chunk and occasionally
    // a full shell command in toolName. Forward just the tool lifecycle.
    const { type, at, runId, agentId, nodeId, callId, toolPhase, toolCallId } = event;
    const toolName = event.toolName && /^[\p{L}\p{N}_./:-]{1,120}$/u.test(event.toolName)
      ? event.toolName : undefined;
    return { type, at, runId, agentId, nodeId, callId, kind: 'tool',
      chunk: toolName ?? '工具调用', toolName, toolPhase, toolCallId };
  }
  // Also catch a recognized legacy JSON line recorded as plain text,
  // including truncated reasoning. Do not classify ordinary model prose.
  const legacy = reviveLegacyAgentText(event.chunk);
  if (legacy === null || legacy?.kind === 'thinking') return null;
  return event;
}
