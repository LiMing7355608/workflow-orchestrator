import { publicMeetingTeam, publicToolFields, reviveLegacyAgentText, type OrchestratorEvent } from '@orchestrator/core';

type Output = Extract<OrchestratorEvent, { type: 'agent.output' }>;

// Only the display projection changes. The journal and executor still use the
// original immutable fact. Both GET and SSE must identify the same object.
export function createPublicRunProjection() {
  const cache = new WeakMap<OrchestratorEvent, OrchestratorEvent | null>();

  function project(event: OrchestratorEvent): OrchestratorEvent | null {
    if(event.type==='review.external'){const {body: _privateEvidence,...summary}=event;return summary;}
    if (event.type !== 'agent.output' && event.type !== 'node.controlled' && event.type !== 'attempt.instruction' && event.type !== 'supervisor.command' &&
        !(event.type === 'run.created' && (event.run.meetingTeam || event.run.supervisor || event.run.controlReceipts))) return event;
    const cached = cache.get(event);
    if (cached !== undefined) return cached;
    let visible:OrchestratorEvent|null;
    if(event.type==='run.created'){
      const run={...event.run};
      if(run.controlReceipts)run.controlReceipts=run.controlReceipts.map(r=>({...r,fingerprint:''}));
      if(run.meetingTeam)run.meetingTeam=publicMeetingTeam(run.meetingTeam);
      if(run.supervisor){
        const {pmService:_pm,reviewService:_review,...publicFacts}=run.supervisor;
        run.supervisor={...publicFacts,receipts:publicFacts.receipts.map(r=>({...r,fingerprint:''}))};
      }
      visible={...event,run};
    }else if(event.type==='attempt.instruction' || event.type==='node.controlled') visible={...event,fingerprint:''};
    else if(event.type==='supervisor.command') visible={...event,receipt:{...event.receipt,fingerprint:''}};
    else visible=projectOutput(event);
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

  return { project, history, notice: streamNotice };
}

/** /events is shared by all views. "raw" is a routing notice, not a copy of
 * the journal. Projected content belongs to the event view or a scoped GET. */
function streamNotice(event: OrchestratorEvent) {
  const base = {
    type: event.type, runId: event.runId, at: event.at,
    ...('nodeId' in event ? { nodeId: event.nodeId } : {}),
    ...('agentId' in event ? { agentId: event.agentId } : {}),
    ...('callId' in event ? { callId: event.callId } : {}),
  };
  switch (event.type) {
    case 'agent.output': {
      // Only tool events pass through the validated evidence projection.
      if (event.kind === 'tool') {
        const { kind, toolName, toolCallId, toolPhase, toolEvidence } = event;
        return { ...base, kind, toolName, toolCallId, toolPhase, toolEvidence };
      }
      return { ...base, kind: event.kind, processPhase: event.processPhase };
    }
    case 'agent.usage':
      return { ...base, nodeId: event.record.nodeId, agentId: event.record.agentId, callId: event.record.id };
    case 'agent.activity':
      return { ...base, scope: event.scope, roleControl: event.roleControl };
    case 'role.message':
      return { ...base, scope: event.scope, turnId: event.turnId };
    case 'node.controlled': return {...base,nodeId:event.command.nodeId};
    case 'approval.requested':
      return { ...base, nodeId: event.record.nodeId };
    default:
      return base;
  }
}

function projectOutput(event: Output): Output | null {
  if (event.kind === 'thinking' || event.kind === 'session') return null;
  if (event.kind === 'tool') {
    // Older transports stored arbitrary arguments in chunk and occasionally
    // a full shell command in toolName. Re-project even new evidence on replay.
    const { type, at, runId, agentId, nodeId, callId } = event;
    const fields = publicToolFields(event, agentId, callId);
    return { type, at, runId, agentId, nodeId, callId, kind: 'tool',
      chunk: fields.toolName ?? '工具调用', ...fields };
  }
  // Also catch a recognized legacy JSON line recorded as plain text,
  // including truncated reasoning. Do not classify ordinary model prose.
  const legacy = reviveLegacyAgentText(event.chunk);
  if (legacy === null || legacy?.kind === 'thinking') return null;
  return event;
}
