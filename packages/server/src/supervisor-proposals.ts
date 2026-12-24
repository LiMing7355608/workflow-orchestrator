import { randomUUID } from 'node:crypto';
import { isWorkspaceFilePath, type RunFacts } from '@orchestrator/core';
import type { z } from 'zod';
import type { supervisorCommandSchema } from './supervisor-commands.js';

type Amend = Extract<z.infer<typeof supervisorCommandSchema>,{kind:'amend'}>;
export type PendingAmendment = {proposalId:string;expectedGraphVersion:number;deliveryVersion?:string;command:Amend};
/** Only displayed, versioned proposals are confirmable. Never recover a discarded
 * proposal from model text, reused request IDs, or a generic "yes" in chat. */
export class PendingSupervisorAmendments {
  private entries = new Map<string,{expires:number;value:PendingAmendment}>();
  clear(runId:string,expectedId?:string) {
    if(expectedId===undefined||this.entries.get(runId)?.value.proposalId===expectedId)this.entries.delete(runId);
  }
  offer(run:RunFacts,command:Amend,deliveryVersion?:string) {
    const expectedGraphVersion=run.supervisor?.graphVersion;
    if (!expectedGraphVersion || run.pausedAt || run.completedAt ||
       Boolean(deliveryVersion)!==Boolean(run.supervisor?.awaitingConfirmation) ||
       (deliveryVersion!==undefined && (deliveryVersion!==String(run.supervisor?.deliveryVersion) ||
         command.operations.some(op=>op.kind!=='add'||op.node.type!=='implement')))) return;
    // Model-authored file grants must be visibly bounded repository-relative
    // file paths; a generic "accept" cannot grant unrestricted/absolute globs.
    for (const op of command.operations) {
      if(op.kind==='remove')return;
      const target=op.kind==='add'?op.node:op.patch;
      if (target.files?.some(path=>(!isWorkspaceFilePath(path)||/[!~{}()\[\]]/.test(path)))) return;
      if (op.kind==='add' && op.node.type==='implement' && !op.node.files.length) return;
      if (op.kind==='update' && target.files?.length===0) return;
    }
    const value={proposalId:randomUUID(),expectedGraphVersion,command,...(deliveryVersion&&{deliveryVersion})};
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
      Boolean(e.value.deliveryVersion)===Boolean(run.supervisor?.awaitingConfirmation) &&
      (!e.value.deliveryVersion || e.value.deliveryVersion===String(run.supervisor?.deliveryVersion)) &&
      e.value.expectedGraphVersion===run.supervisor?.graphVersion)return e.value;
    this.clear(run.id);
  }
}

/** Derived ONLY from the exact displayed, vetted PM proposal. Never accept a replacement payload. */
export function extensionFromProposal(amend:Amend,deliveryVersion:string):Extract<z.infer<typeof supervisorCommandSchema>,{kind:'extend'}>|undefined {
  if(!amend.operations.length || amend.operations.some(op=>op.kind!=='add'||op.node.type!=='implement'))return;
  return {kind:'extend',deliveryVersion,reason:amend.reason,nodes:amend.operations.flatMap(op=>op.kind==='add'?[op.node]:[])};
}
