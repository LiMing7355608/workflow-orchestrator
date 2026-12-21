import { randomUUID } from 'node:crypto';
import { isWorkspaceFilePath, type RunFacts } from '@orchestrator/core';
import type { z } from 'zod';
import type { supervisorCommandSchema } from './supervisor-commands.js';

type Amend = Extract<z.infer<typeof supervisorCommandSchema>,{kind:'amend'}>;
export type PendingAmendment = {proposalId:string;expectedGraphVersion:number;command:Amend};
/** Only displayed, versioned proposals are confirmable. Never recover a discarded
 * proposal from model text, reused request IDs, or a generic "yes" in chat. */
export class PendingSupervisorAmendments {
  private entries = new Map<string,{expires:number;value:PendingAmendment}>();
  clear(runId:string) { this.entries.delete(runId); }
  offer(run:RunFacts,command:Amend) {
    const expectedGraphVersion=run.supervisor?.graphVersion;
    if (!expectedGraphVersion || run.pausedAt || run.completedAt || run.supervisor?.awaitingConfirmation) return;
    // Model-authored file grants must be visibly bounded repository-relative
    // file paths; a generic "accept" cannot grant unrestricted/absolute globs.
    for (const op of command.operations) {
      if(op.kind==='remove')return;
      const target=op.kind==='add'?op.node:op.patch;
      if (target.files?.some(path=>(!isWorkspaceFilePath(path)||/[!~{}()\[\]]/.test(path)))) return;
      if (op.kind==='add' && op.node.type==='implement' && !op.node.files.length) return;
      if (op.kind==='update' && target.files?.length===0) return;
    }
    const value={proposalId:randomUUID(),expectedGraphVersion,command};
    const now=Date.now();
    for(const [id,e] of this.entries)if(e.expires<=now)this.clear(id);
    if(this.entries.size>=256)this.clear(this.entries.keys().next().value!);
    this.entries.set(run.id,{value,expires:now+15*60_000});
    return value;
  }
  current(run:RunFacts|undefined) {
    if (!run) return;
    const e=this.entries.get(run.id);
    if(e && e.expires>Date.now() && run.frozenAt && !run.pausedAt && !run.completedAt &&
      !run.supervisor?.awaitingConfirmation && e.value.expectedGraphVersion===run.supervisor?.graphVersion)return e.value;
    this.clear(run.id);
  }
}
